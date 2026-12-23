#!/bin/sh
# Prove that an agent in its own Linux account can propose but not approve.
# Runs in a throwaway container with no network, using an invented store.
set -eu
if [ "${1:-}" != inside ]; then
    root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
    build=$(mktemp -d)
    trap 'rm -rf "$build"' EXIT
    arch=$(docker version --format '{{.Server.Arch}}')
    CGO_ENABLED=0 GOOS=linux GOARCH=$arch go build -C "$root" -o "$build/" ./cmd/dipper ./cmd/practice-store
    cp "$root/scripts/test-accounts.sh" "$build/"
    cp -R "$root/examples/hide-sold-out" "$build/workspace"
    chmod -R a+rX "$build"
    docker run --rm --network none -v "$build:/test:ro" busybox:1.37 sh /test/test-accounts.sh inside
    exit
fi

PATH=/test:$PATH
as() { user=$1; shift; su "$user" -s /bin/sh -c "$*"; }
fail() { echo "FAIL: $1"; cat /tmp/out; exit 1; }
# can and cannot take: account, expected text, command.
can() { as "$1" "$3" >/tmp/out 2>&1 && grep -q "$2" /tmp/out || fail "$1 should be able to: $3"; echo "ok: $1 can: $3"; }
cannot() {
    if as "$1" "$3" >/tmp/out 2>&1; then fail "$1 should not be able to: $3"; fi
    grep -q "$2" /tmp/out || fail "wrong reason for refusing $1: $3"
    echo "ok: $1 cannot: $3"
}

# The owner's account shares one folder with the agents group. The setgid bit
# and umask let that group use the socket, but not replace it.
addgroup agents
adduser -D owner
adduser -D -G agents agent
adduser -D stranger
mkdir -p /srv/dipper/stock-bot
chown owner /srv/dipper
chown owner:agents /srv/dipper/stock-bot
chmod 2750 /srv/dipper/stock-bot
as owner 'umask 077; mkdir /home/owner/records; echo "{\"stock-bot\": {\"tools\": [\"run\", \"show\"], \"max_run_usd\": 1}}" >/home/owner/records/agents.json'
cp -R /test/workspace /home/agent/shop
echo '{"version": 1, "store": {"socket": "/srv/dipper/stock-bot/dipper.sock"}}' >/home/agent/shop/dipper.json
chown -R agent /home/agent/shop

practice-store >/tmp/url &
until [ -s /tmp/url ]; do sleep 0.1; done
as owner "umask 007; echo practice-token | dipper serve --shop $(cat /tmp/url) --collection gid://shopify/Collection/1001 \
    --agents /srv/dipper --records /home/owner/records" >/tmp/serve 2>&1 &
until [ -s /tmp/serve ]; do sleep 0.1; done
grep -q Serving /tmp/serve || { cat /tmp/serve; exit 1; }

can agent 'Saved proposals: 1' 'cd /home/agent/shop && dipper run hide'
id=$(awk '$2 == "remove" { print $1 }' /tmp/out)
cannot agent 'only the store.s owner can approve' "cd /home/agent/shop && dipper approve $id"
cannot agent 'not allowed to use' "dipper approve $id --records /home/owner/records"
cannot agent 'ermission denied' 'ls /home/owner/records'
cannot agent 'ermission denied' 'rm -f /srv/dipper/stock-bot/dipper.sock'
cannot stranger 'ermission denied' 'ls /srv/dipper/stock-bot'
can agent 'Decision:   none yet' "cd /home/agent/shop && dipper show $id"
can owner 'is approved' "dipper approve $id --records /home/owner/records"
can agent 'approved .* by owner' "cd /home/agent/shop && dipper show $id"
echo 'PASS: only the owner could approve.'
