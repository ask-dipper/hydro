#!/bin/sh
# Ask an agent with a real OpenAI model to do the first job in an invented store,
# or in a development store through scripts/shopify.sh.
# This costs money, up to max_run_usd in agent/agents.json for each run. With
# --watch, that is each time the trigger wakes the agent.
set -eu
[ $# = 2 ] || { echo "usage: scripts/ask-openai.sh RUN REQUEST, or --watch TRIGGER" >&2; exit 2; }
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
if [ -z "${DIPPER_OPENAI_KEY:-}" ] && command -v security >/dev/null; then
    DIPPER_OPENAI_KEY=$(security find-generic-password -s dipper-openai -w 2>/dev/null) || :
fi
if [ -z "${DIPPER_OPENAI_KEY:-}" ]; then
    cat >&2 <<'HELP'
No OpenAI key found. On a Mac, save one in your keychain with: just save-openai-key
Elsewhere, set DIPPER_OPENAI_KEY.
HELP
    exit 1
fi
export DIPPER_OPENAI_KEY
# scripts/shopify.sh uses these to choose another store.
project=${DIPPER_AGENT_PROJECT:-dipper-agent}
store=${DIPPER_AGENT_COMPOSE:-$root/agent/compose.yaml}
compose() { docker compose -p "$project" -f "$root/agent/compose.yaml" -f "$store" -f "$root/agent/compose.openai.yaml" "$@"; }
# Leave nothing running afterwards, above all the container that has the key.
# Docker runs in the background because a shell acts on a closed terminal or
# Ctrl-C only once its foreground command has finished.
agent=$project-agent-$$
running=
finish() {
    trap '' HUP INT TERM
    if [ -n "$running" ]; then
        docker stop -t 10 "$agent" >/dev/null 2>&1 || :
        kill "$running" 2>/dev/null || :
        wait "$running" 2>/dev/null || :
        docker rm -f "$agent" >/dev/null 2>&1 || :
    fi
    compose rm -sf gateway >/dev/null 2>&1 || :
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$1" = --watch ]; then
    trap 'exit 0' INT # Ctrl-C is how to end a watch.
    # Dipper checks the store from inside the agent's container, and starts the agent there.
    set -- --entrypoint dipper stock-bot watch "$2" --state "/state/watch-$2.json" -- node /agent/main.mjs
else
    set -- stock-bot "$1" "$2"
fi
compose run -T --name "$agent" --build --rm --quiet-build "$@" </dev/null &
running=$!
wait "$running" && code=0 || code=$?
running=
exit "$code"
