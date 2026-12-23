#!/bin/sh
# Connect Dipper to a Shopify development store from a Mac.
# The app's login stays in the keychain. Only its 24-hour token reaches Dipper.
set -eu
usage() {
    cat >&2 <<'HELP'
usage: scripts/shopify.sh login STORE
       scripts/shopify.sh serve STORE COLLECTION_NUMBER
       scripts/shopify.sh ask STORE COLLECTION_NUMBER RUN REQUEST
       scripts/shopify.sh watch STORE COLLECTION_NUMBER
       scripts/shopify.sh owner STORE show|approve|reject|apply ID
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

# Ask Shopify for a token. Secrets go in on stdin, because other programs can
# see a command's arguments.
exchange() {
    if ! answer=$(printf 'grant_type=client_credentials&client_id=%s&client_secret=%s' "$1" "$2" |
        curl -sS --proto '=https' --max-time 30 --data-binary @- "https://$store.myshopify.com/admin/oauth/access_token"); then
        echo "Could not reach Shopify." >&2
        return 1
    fi
    token=$(printf '%s' "$answer" | jq -er '.access_token | strings' 2>/dev/null) || {
        # The reason is a code in a web page, or in JSON.
        problem=$(printf '%s' "$answer" | grep -Eo 'Oauth error [a-z_]+|"error": *"[a-z_]+"' | head -1 | grep -Eo '[a-z_]+"?$' | tr -d '"') || problem=
        echo "Shopify refused the login${problem:+: $problem}" >&2
        echo "Check that the app is installed on $store, and that both are in the same organization." >&2
        return 1
    }
}

# Get a token, and a workspace whose job names this collection.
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
    # Keep any edits from last time.
    [ -e "$home/workspace/jobs/hide.json" ] ||
        sed "s|gid://shopify/Collection/[0-9]*|$collection|" "$root/examples/hide-sold-out/jobs/hide.json" >"$home/workspace/jobs/hide.json"
    # A development store is for trying things, so check every minute.
    [ -e "$home/workspace/triggers/hide.json" ] ||
        sed 's|"check_every_minutes": [0-9]*|"check_every_minutes": 1|' "$root/examples/hide-sold-out/triggers/hide.json" >"$home/workspace/triggers/hide.json"
}

# Dipper for this store, in a container with its own records.
compose() { docker compose -p "dipper-$store" -f "$root/agent/compose.yaml" -f "$root/agent/compose.shopify.yaml" "$@"; }

start_container() {
    prepare "$1"
    DIPPER_SHOP=https://$store.myshopify.com DIPPER_COLLECTION=$collection DIPPER_STORE_TOKEN=$token DIPPER_WORKSPACE=$home/workspace
    export DIPPER_SHOP DIPPER_COLLECTION DIPPER_STORE_TOKEN DIPPER_WORKSPACE
    # Start again each time, because the token lasts a day. The records are kept.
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
    [ -e ../records/agents.json ] || cp "$root/agent/agents.json" ../records/
    echo '{"version": 1, "store": {"socket": "../agents/stock-bot/dipper.sock"}}' >dipper.json
    printf 'In another terminal:\n  cd %s\n  dipper run hide --preview\n' "$home/workspace"
    printf '%s' "$token" | "$root/bin/dipper" serve --shop "https://$store.myshopify.com" \
        --collection "$collection" --records ../records --agents ../agents --allow-removals
    ;;
ask)
    [ $# = 5 ] || usage
    start_container "$3"
    ask_openai "$4" "$5"
    ;;
watch)
    [ $# = 3 ] || usage
    start_container "$3"
    ask_openai --watch hide
    ;;
owner)
    [ $# = 4 ] || usage
    case $3 in show | approve | reject | apply) ;; *) usage ;; esac
    compose exec -T dipper dipper "$3" "$4" --records /records
    ;;
stop)
    [ $# = 2 ] || usage
    docker compose -p "dipper-$store" down --remove-orphans # Keeps the records.
    ;;
*) usage ;;
esac
