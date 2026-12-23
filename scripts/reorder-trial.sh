#!/usr/bin/env bash
# Does an agent choose better reorder quantities than arithmetic alone? Ask it
# about invented stores whose future is known, several times each, and compare.
# This costs money: up to max_run_usd in agent/compose.trial.yaml for each run.
set -euo pipefail
[ $# -ge 2 ] && [[ $2 =~ ^[1-9]$ ]] || { echo "usage: scripts/reorder-trial.sh FOLDER RUNS SEED..., such as: scripts/reorder-trial.sh playground/trial 3 1 2 3 4" >&2; exit 2; }
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
runs=$2
shift 2
request="Work out this week's reorder, and propose it."
go build -C "$root" -o "$out/reorder-trial" ./cmd/reorder-trial
export DIPPER_AGENT_PROJECT=dipper-trial DIPPER_AGENT_COMPOSE=$root/agent/compose.trial.yaml
compose() { docker compose -p "$DIPPER_AGENT_PROJECT" -f "$root/agent/compose.yaml" -f "$DIPPER_AGENT_COMPOSE" -f "$root/agent/compose.openai.yaml" "$@"; }
trap 'DIPPER_OPENAI_KEY=unused compose --profile agent down -v >/dev/null 2>&1' EXIT
for seed in "$@"; do
    export TRIAL_SEED=$seed DIPPER_WORKSPACE=$out/$seed
    mkdir -p "$DIPPER_WORKSPACE/jobs"
    "$out/reorder-trial" job "$seed" >"$DIPPER_WORKSPACE/jobs/reorder.json"
    for run in $(seq "$runs"); do
        file=$out/$seed/$run
        [ ! -s "$file.json" ] || continue # Done before.
        if ! "$root/scripts/ask-openai.sh" "trial-$seed-$run" "$request" >"$file.answer" 2>"$file.log"; then
            echo "seed $seed run $run: no answer; see $file.log" >&2
            continue
        fi
        # Read what Dipper answered this run, whatever the agent says about it. It
        # can be an earlier run's proposal, when both chose the same order.
        DIPPER_OPENAI_KEY=unused compose exec -T dipper sh -c 'grep -l "\"id\": \"$1\"" /records/*.request.json | xargs cat' - "trial-$seed-$run" |
            jq '.proposals[0] // empty' >"$file.json" || :
        [ -s "$file.json" ] || echo "seed $seed run $run: no proposal; see $file.answer" >&2
        grep -h 'spent at most' "$file.log" || :
    done
    DIPPER_OPENAI_KEY=unused compose --profile agent down -v >/dev/null 2>&1
    proposals=()
    for file in "$out/$seed"/[0-9].json; do [ ! -s "$file" ] || proposals+=("$file"); done
    "$out/reorder-trial" score "$seed" "${proposals[@]}" >"$out/$seed/scores.jsonl"
done
echo
echo "Loss is missed profit plus the cost of extra stock, against an order that knew the future."
cat "$out"/*/scores.jsonl | jq -rs '
    def mean: if length == 0 then 0 else add / length end;
    def close: (.buy - .ideal | fabs) <= ([5, .ideal / 4] | max);
    def row($name; $rows): [$name] + [("maths", "rules", "agent") as $w | [$rows[] | select(.who == $w)] | "\(map(.loss) | mean | round) (\((map(select(close)) | length) * 100 / ([length, 1] | max) | round)%)"];
    . as $all
    | (["Average loss (close to ideal)", "maths", "rules", "agent"]),
      row("every product"; $all),
      row("without notes"; [$all[] | select(.kind | startswith("note:") | not)]),
      (group_by(.kind)[] | row("  " + .[0].kind; .))
    | @tsv' | column -t -s "$(printf '\t')"
