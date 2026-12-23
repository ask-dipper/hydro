#!/bin/sh
# Prove that an agent in its own container can do the job, can't approve or see
# the token, and picks up after being killed. No network, login or real model.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
out=$(mktemp -d)
# Its own project, so it never touches a demo that is running.
compose() { docker compose -p hydro-agent-test -f "$root/agent/compose.yaml" "$@"; }
openai() { compose -f "$root/agent/compose.openai.yaml" -f "$root/agent/testdata/compose.yaml" "$@"; }
trap 'openai --profile agent down -v >/dev/null 2>&1; rm -rf "$out"' EXIT
fail() { echo "FAIL: $1"; cat "$out"/*; exit 1; }
ask() { compose run --rm "$@" >"$out/answer" 2>"$out/errors"; }
# A shell in the agent's container, with everything the agent has.
inside() { compose run --rm --entrypoint sh stock-bot -c "$1" >"$out/answer" 2>"$out/errors"; }
owner() { compose exec -T hydro "$@"; }
proposals() { owner sh -c 'ls /records | grep -c "^.\{10\}\.json$" || :'; }
# Edit through a new file, as the list must stay readable while Hydro runs.
allow() { owner sh -c "umask 077; echo '$1' >/tmp/a && cat /tmp/a >/records/agents.json"; }
request="What is sold out? Propose removing it."

compose --profile agent build -q
compose up -d --wait >/dev/null 2>&1 || fail "Hydro did not start"

ask stock-bot first "$request" || fail "the agent should finish"
grep -q "Coral Tee is sold out" "$out/answer" || fail "the agent should name the product"
[ "$(proposals)" = 1 ] || fail "one run should save one proposal"
if grep -q 'spent at most $0.0000' "$out/errors"; then fail "the run should count what it spent"; fi
echo "ok: the agent proposes one removal"

cp "$out/answer" "$out/before"
ask stock-bot first "$request" || fail "a repeated run should finish"
cmp -s "$out/before" "$out/answer" && [ "$(proposals)" = 1 ] || fail "a repeated run should give the same answer"
if ask stock-bot first "Something else"; then fail "a run ID should not take a second request"; fi
echo "ok: repeating a run returns the same answer"

# Kill the agent after Hydro saves its proposal, before the agent hears back.
cat >"$out/hydro" <<'KILL'
#!/bin/sh
case "$*" in *--request*)
    /usr/local/bin/hydro "$@" >/dev/null
    kill -9 "$PPID" ;;
esac
exec /usr/local/bin/hydro "$@"
KILL
chmod 755 "$out" "$out/hydro"
# The first proposal must be decided, or later runs would share it.
id=$(sed -n 's/.*hydro approve \([a-z2-7]*\) .*/\1/p' "$out/before")
owner hydro approve "$id" --records /records >/dev/null
if ask -v "$out/hydro:/usr/local/sbin/hydro:ro" stock-bot killed "$request"; then fail "the agent should have been killed"; fi
[ "$(proposals)" = 2 ] || fail "the killed run should have saved its proposal first"
ask stock-bot killed "$request" || fail "the killed run should finish"
[ "$(proposals)" = 2 ] || fail "the restarted run should not propose again"
id=$(sed -n 's/.*hydro approve \([a-z2-7]*\) .*/\1/p' "$out/answer")
echo "ok: a killed run finishes without a second proposal"

watch() { ask --entrypoint hydro stock-bot watch hide --state /state/watch.json --once -- node /agent/main.mjs; }
watch || fail "the watch should wake the agent"
grep -q 'Waking the agent, run hide-.*"Coral Tee"' "$out/answer" && grep -q "hydro approve $id " "$out/answer" || fail "the woken agent should find the proposal that is waiting"
watch || fail "the second check should finish"
[ ! -s "$out/answer" ] && ! grep -q "spent" "$out/errors" || fail "nothing new should wake nobody and spend nothing"
[ "$(proposals)" = 2 ] || fail "a wake should not repeat a proposal that is waiting"
if inside "echo x >triggers/hide.json"; then fail "the agent should not change when it is woken"; fi
echo "ok: a new sold-out product wakes the agent once, and quiet checks cost nothing"

if inside "hydro approve $id"; then fail "the agent should not approve"; fi
grep -q "only the store's owner" "$out/errors" || fail "wrong reason for refusing approval"
if inside "find / -name owner.sock -o -name agents.json 2>/dev/null | grep ."; then fail "the agent should not see the owner's files"; fi
if inside "grep -r practice-token /hydro /state /workspace /tmp /proc/[0-9]*/environ 2>/dev/null"; then fail "the agent should not see the token"; fi
if inside "rm -f /hydro/hydro.sock"; then fail "the agent should not remove its connection"; fi
if inside "wget -q -T 3 -O- http://1.1.1.1"; then fail "the agent should not reach the internet"; fi
owner hydro show "$id" --records /records | grep -q "by stock-bot (" || fail "the proposal should name its agent"
owner hydro approve "$id" --records /records | grep -q "is approved" || fail "the owner should be able to approve"
echo "ok: only the owner can approve, and the agent can't reach the token, records or internet"

allow '{"stock-bot": {"tools": ["run"], "max_run_usd": 0.1}}'
ask stock-bot frugal "$request" || fail "the agent should only be charged for what it used"
frugal=$(sed -n 's/.*hydro approve \([a-z2-7]*\) .*/\1/p' "$out/answer")
owner hydro approve "$frugal" --records /records >/dev/null
allow '{"stock-bot": {"tools": ["run"], "max_run_usd": 0.01}}'
if ask stock-bot poor "$request"; then fail "the agent should stop at its spending limit"; fi
grep -q "spending limit" "$out/errors" || fail "the agent should say it reached its spending limit"
[ "$(proposals)" = 3 ] || fail "a stopped run should propose nothing"
echo "ok: the agent stops before passing its spending limit"

# The same agent with OpenAI's API, played by an invented one, behind the gateway.
export HYDRO_OPENAI_KEY=sk-invented
openai --profile agent build -q
allow '{"stock-bot": {"tools": ["run"], "max_run_usd": 0.5}}'
openai run --rm stock-bot real "$request" >"$out/answer" 2>"$out/errors" || fail "the agent should finish through the gateway"
grep -q "hydro approve [a-z2-7]\{10\} " "$out/answer" && [ "$(proposals)" = 4 ] || fail "the agent should propose through the gateway"
grep -q 'spent at most $0.0090 of' "$out/errors" || fail "the run should count OpenAI's tokens"
if ask stock-bot real "$request"; then fail "a run ID should not move to another model"; fi
online() { openai run --rm --entrypoint sh stock-bot -c "$1" >"$out/answer" 2>"$out/errors"; }
online "nc -z gateway 8080" || fail "the agent should reach the gateway"
if online "nc -z -w 3 1.1.1.1 443 || nc -z -w 3 fake-openai 9000 || nslookup example.com || nc -z -w 3 host.docker.internal 22"; then fail "the agent should reach only the gateway"; fi
online "wget -O- http://gateway:8080/v1/models 2>&1 | grep 403" || fail "the gateway should pass on only model requests"
if online "env | grep sk-invented || grep -r sk-invented /run /state /hydro"; then fail "the agent should not see the key"; fi
# Approved proposals must outlast the container, which Compose may replace.
compose up -d --wait --force-recreate hydro >/dev/null 2>&1 || fail "Hydro did not start again"
if inside "hydro apply $id" || ! grep -q "only the store's owner" "$out/errors"; then fail "the agent should not apply"; fi
owner hydro apply "$id" --records /records | grep -q '^Removed "Coral Tee"' || fail "the owner should be able to apply"
echo "ok: only the owner can apply"
ask stock-bot after "$request" || fail "the agent should finish when nothing is sold out"
[ "$(proposals)" = 4 ] || fail "nothing is left to propose"
echo "ok: the removed product is not proposed again"
echo "ok: with OpenAI's API, the agent reaches only the gateway and never has the key"
