#!/bin/sh
# Serve an invented store. Its token is as made up as its stock.
set -eu
umask 007 # Lets an agent's group use its connection.
# compose.trial.yaml sets these, to serve another invented store and job.
[ -z "${AGENTS:-}" ] || echo "$AGENTS" >/records/agents.json
# The same port each time: a proposal names its store's address, and the records
# outlive this container.
# shellcheck disable=SC2086 # Several options.
practice-store --port 8181 ${STORE_OPTIONS:---writable} >/tmp/url &
until [ -s /tmp/url ]; do sleep 0.1; done
echo practice-token >/tmp/token
# shellcheck disable=SC2086
exec hydro serve --shop "$(cat /tmp/url)" --collection gid://shopify/Collection/1001 \
    --records /records --agents /agents ${SERVE_OPTIONS:---allow-removals} </tmp/token
