#!/bin/sh
# Ask an agent with a real OpenAI model to do the first job in an invented store,
# or in a development store through scripts/shopify.sh.
# This costs money, up to max_run_usd in agent/agents.json for each run.
set -eu
[ $# = 2 ] || { echo "usage: scripts/ask-openai.sh RUN REQUEST" >&2; exit 2; }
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
# Don't leave the key in a container after the run.
trap 'compose rm -sf gateway >/dev/null 2>&1' EXIT
compose run --build --rm --quiet-build stock-bot "$1" "$2"
