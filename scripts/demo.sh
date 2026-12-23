#!/bin/sh
# Preview the hide job against an invented store. Uses no real shop or token.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
workspace=$root/playground/demo
logs=$(mktemp -d)
store='' owner=''
cleanup() {
    status=$?
    trap - EXIT
    [ -z "$owner" ] || kill "$owner" 2>/dev/null || :
    [ -z "$store" ] || kill "$store" 2>/dev/null || :
    wait
    rm -rf "$logs"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Wait for a background program's first line, or show why it stopped.
first_line() {
    while ! [ -s "$logs/$1" ]; do
        if ! kill -0 "$2" 2>/dev/null; then cat "$logs/$1.err" >&2; exit 1; fi
        sleep 0.1
    done
}
show() {
    printf '\n$ dipper %s\n' "$*"
    "$root/bin/dipper" "$@"
}

go build -C "$root" -o bin/ ./cmd/dipper ./cmd/practice-store
mkdir -p "$workspace/jobs"
cd "$workspace"
# Keep any edits from an earlier demo.
[ -e jobs/hide.json ] || cp "$root/examples/hide-sold-out/jobs/hide.json" jobs/

# The workspace connects as one agent, which the owner lists in the records folder.
mkdir -p ../demo-records
chmod 700 ../demo-records
[ -e ../demo-records/agents.json ] || cp "$root/agent/agents.json" ../demo-records/
"$root/bin/practice-store" --writable >"$logs/store" 2>"$logs/store.err" &
store=$!
first_line store "$store"
printf 'practice-token' >"$logs/token"
"$root/bin/dipper" serve --shop "$(cat "$logs/store")" --collection gid://shopify/Collection/1001 \
    --records ../demo-records --agents ../demo-agents --allow-removals <"$logs/token" >"$logs/owner" 2>"$logs/owner.err" &
owner=$!
first_line owner "$owner"
echo '{"version": 1, "store": {"socket": "../demo-agents/stock-bot/dipper.sock"}}' >dipper.json

show validate
show inspect store
show inspect agent
show read stock
show run hide --preview
show run hide | tee "$logs/run"
id=$(awk '$2 == "remove" { print $1; exit }' "$logs/run")
if [ -n "$id" ]; then
    show show "$id"
    # Refused on purpose: only the owner can say yes.
    show approve "$id" || :
fi

if [ -t 0 ]; then
    printf '\nThe practice store is still running. In another terminal:\n'
    printf '  cd %s\n' "$workspace"
    [ -z "$id" ] || printf '  dipper approve %s --records ../demo-records\n  dipper apply %s --records ../demo-records\n' "$id" "$id"
    printf '  (edit jobs/hide.json, then) dipper run hide --preview\n'
    printf 'Press Enter here to stop it. '
    read -r _ || :
fi
