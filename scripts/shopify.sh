#!/bin/sh
# Connect Dipper to a Shopify development store from a Mac.
# The app's login is kept in the keychain. Only Dipper is given it, to get a new
# token from Shopify each day.
set -eu
usage() {
    cat >&2 <<'HELP'
usage: scripts/shopify.sh login STORE
       scripts/shopify.sh serve STORE COLLECTION_NUMBER
       scripts/shopify.sh ask STORE COLLECTION_NUMBER RUN REQUEST
       scripts/shopify.sh watch STORE COLLECTION_NUMBER [TRIGGER]
       scripts/shopify.sh start STORE COLLECTION_NUMBER TRIGGER
       scripts/shopify.sh logs STORE
       scripts/shopify.sh owner STORE list
       scripts/shopify.sh owner STORE show|approve|apply ID
       scripts/shopify.sh owner STORE reject ID [REASON]
       scripts/shopify.sh stop STORE
HELP
    exit 2
}
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
item=${DIPPER_KEYCHAIN_ITEM:-dipper-shopify} # Tests use another item.
[ $# -ge 2 ] || usage
command=$1
store=${2%.myshopify.com}
case $store in '' | -* | *[!a-z0-9-]*) echo "STORE must be the name before .myshopify.com, such as my-test-store." >&2; exit 2 ;; esac

# Check a login by asking Shopify for a token. Secrets go in on stdin, because other programs can
# see a command's arguments.
exchange() {
    if ! answer=$(printf 'grant_type=client_credentials&client_id=%s&client_secret=%s' "$1" "$2" |
        curl -sS --proto '=https' --max-time 30 --data-binary @- "https://$store.myshopify.com/admin/oauth/access_token"); then
        echo "Could not reach Shopify." >&2
        return 1
    fi
    printf '%s' "$answer" | jq -e '.access_token | strings' >/dev/null 2>&1 || {
        # The reason is a code in a web page, or in JSON.
        problem=$(printf '%s' "$answer" | grep -Eo 'Oauth error [a-z_]+|"error": *"[a-z_]+"' | head -1 | grep -Eo '[a-z_]+"?$' | tr -d '"') || problem=
        echo "Shopify refused the login${problem:+: $problem}" >&2
        echo "Check that the app is installed on $store, and that both are in the same organization." >&2
        return 1
    }
}

# The most one order may cost, in the store's currency.
budget=${DIPPER_ORDER_BUDGET:-2000}

# Check the login, and make a workspace whose jobs name this collection.
prepare() {
    case $1 in '' | *[!0-9]*) echo "COLLECTION_NUMBER is the number at the end of the collection's admin address." >&2; exit 2 ;; esac
    collection=gid://shopify/Collection/$1
    login=$(security find-generic-password -a "$store" -s "$item" -w 2>/dev/null) || {
        echo "No login saved for $store. Run: just save-shopify-login $store" >&2
        exit 1
    }
    exchange "${login%%:*}" "${login#*:}" || exit 1
    home=$root/playground/$store
    mkdir -p "$home/workspace/jobs" "$home/workspace/triggers"
    # Keep any edits from last time, except that a job is for this collection.
    for job in hide-sold-out/jobs/hide reorder/jobs/reorder; do
        file=$home/workspace/jobs/${job##*/}.json
        [ -e "$file" ] || cp "$root/examples/$job.json" "$file"
        sed "s|gid://shopify/Collection/[0-9]*|$collection|" "$file" >"$file.new"
        mv "$file.new" "$file"
    done
    [ -e "$home/workspace/triggers/reorder.json" ] || cp "$root/examples/reorder/triggers/reorder.json" "$home/workspace/triggers/"
    # A development store is for trying things, so check every minute.
    [ -e "$home/workspace/triggers/hide.json" ] ||
        sed 's|"check_every_minutes": [0-9]*|"check_every_minutes": 1|' "$root/examples/hide-sold-out/triggers/hide.json" >"$home/workspace/triggers/hide.json"
}

# Dipper for this store, in a container with its own records.
compose() { docker compose -p "dipper-$store" -f "$root/agent/compose.yaml" -f "$root/agent/compose.shopify.yaml" "$@"; }
trigger() {
    case $1 in *[!a-z0-9_-]*) usage ;; esac
    [ -e "$home/workspace/triggers/$1.json" ] || { echo "No trigger at $home/workspace/triggers/$1.json" >&2; exit 1; }
}

start_container() {
    prepare "$1"
    DIPPER_SHOP=https://$store.myshopify.com DIPPER_COLLECTION=$collection DIPPER_STORE_LOGIN=$login DIPPER_WORKSPACE=$home/workspace DIPPER_ORDER_BUDGET=$budget
    export DIPPER_SHOP DIPPER_COLLECTION DIPPER_STORE_LOGIN DIPPER_WORKSPACE DIPPER_ORDER_BUDGET
    # Start again each time, for any new settings. The records are kept.
    if ! compose up -d --build --quiet-build --force-recreate --wait dipper >/dev/null 2>&1; then
        echo "Dipper did not start:" >&2
        compose logs --no-log-prefix --tail 5 dipper >&2
        docker compose -p "dipper-$store" down --remove-orphans >/dev/null 2>&1
        exit 1
    fi
}
ask_openai() {
    DIPPER_AGENT_PROJECT=dipper-$store DIPPER_AGENT_COMPOSE=$root/agent/compose.shopify.yaml "$root/scripts/ask-openai.sh" "$@"
}

case $command in
login)
    [ $# = 2 ] || usage
    printf 'Client ID: ' >&2
    IFS= read -r id || :
    if [ -t 0 ]; then
        trap 'stty echo' EXIT
        trap 'exit 130' INT
        stty -echo
    fi
    printf 'Client secret, then Enter. It will not be shown: ' >&2
    IFS= read -r secret || :
    echo >&2
    for value in "$id" "$secret"; do
        case $value in '' | *[!A-Za-z0-9_-]*) echo "That is empty or has unexpected characters. Nothing was saved." >&2; exit 1 ;; esac
    done
    exchange "$id" "$secret" || { echo "Nothing was saved." >&2; exit 1; }
    printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' "$store" "$item" "$id:$secret" | security -i
    if [ "$(security find-generic-password -a "$store" -s "$item" -w)" != "$id:$secret" ]; then
        echo "The keychain did not keep the login." >&2
        exit 1
    fi
    echo "Shopify accepted the login, and it is saved. The app can use: $(printf '%s' "$answer" | jq -r .scope)"
    ;;
serve)
    [ $# = 3 ] || usage
    prepare "$3"
    go build -C "$root" -o bin/ ./cmd/dipper
    mkdir -p "$home/records"
    chmod 700 "$home/records"
    cd "$home/workspace"
    [ -e ../records/agents.json ] || cp "$root/agent/agents.shopify.json" ../records/agents.json
    echo '{"version": 1, "store": {"socket": "../agents/stock-bot/dipper.sock"}}' >dipper.json
    printf 'In another terminal:\n  cd %s\n  dipper run hide --preview\n' "$home/workspace"
    printf '%s' "$login" | "$root/bin/dipper" serve --shop "https://$store.myshopify.com" \
        --collection "$collection" --records ../records --agents ../agents --app-login --allow-removals --order-budget "$budget"
    ;;
ask)
    [ $# = 5 ] || usage
    start_container "$3"
    ask_openai "$4" "$5"
    ;;
watch)
    [ $# = 3 ] || [ $# = 4 ] || usage
    start_container "$3"
    trigger "${4:-hide}"
    ask_openai --watch "${4:-hide}"
    ;;
start)
    # Keep the watch going in the background, also after Docker restarts.
    [ $# = 4 ] || usage
    start_container "$3"
    trigger "$4"
    DIPPER_TRIGGER=$4 DIPPER_OPENAI_KEY=${DIPPER_OPENAI_KEY:-$(security find-generic-password -s dipper-openai -w 2>/dev/null)} || {
        echo "No OpenAI key found. Run: just save-openai-key" >&2
        exit 1
    }
    export DIPPER_TRIGGER DIPPER_OPENAI_KEY
    compose -f "$root/agent/compose.openai.yaml" -f "$root/agent/compose.unattended.yaml" up -d --build --quiet-build --force-recreate --wait >/dev/null
    echo "Started. It waits for triggers/$4.json, and costs money each time it wakes the agent."
    echo "See what it did: just logs-shopify $store"
    echo "See what waits for you: just owner-shopify $store list"
    echo "Stop it: just stop-shopify $store"
    ;;
logs)
    [ $# = 2 ] || usage
    docker compose -p "dipper-$store" logs --no-log-prefix --tail 100 stock-bot
    ;;
owner)
    [ $# -ge 3 ] || usage
    action=$3
    shift 3
    case $action:$# in
    list:0 | show:1 | approve:1 | reject:1 | apply:1) ;;
    reject:2) set -- "$1" --because "$2" ;;
    *) usage ;;
    esac
    compose exec -T dipper dipper "$action" "$@" --records /records
    if [ "$action" = apply ]; then
        # An order's file is in Dipper's container, so copy it to where a person can use it.
        mkdir -p "$root/playground/$store/orders"
        compose cp "dipper:/records/$1.order.csv" "$root/playground/$store/orders/" >/dev/null 2>&1 &&
            echo "A copy is in playground/$store/orders/$1.order.csv" || :
    fi
    ;;
stop)
    [ $# = 2 ] || usage
    docker compose -p "dipper-$store" down --remove-orphans # Keeps the records.
    ;;
*) usage ;;
esac
