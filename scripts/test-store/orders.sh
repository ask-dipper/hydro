#!/usr/bin/env bash
# Give a Shopify development store the invented store's 60 days of past orders.
# Run restore.sh first. Shopify allows five new orders a minute in a development
# store, so this takes about an hour. Stopping and starting again continues it,
# because each order carries its own tag. The sales end on the day it first ran.
#
# Shopify lets only an app create orders, so this needs an app of its own with
# write_orders and read_products. Never give those to Dipper's app. Save its login:
#   DIPPER_KEYCHAIN_ITEM=dipper-shopify-testdata scripts/shopify.sh login STORE
#
# GraphQL uses $ for its own variables.
# shellcheck disable=SC2016
set -euo pipefail
[ $# = 1 ] || { echo "usage: scripts/test-store/orders.sh STORE" >&2; exit 2; }
store=${1%.myshopify.com}
case $store in '' | -* | *[!a-z0-9-]*) echo "STORE must be the name before .myshopify.com, such as my-test-store." >&2; exit 2 ;; esac
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
tag=$(jq -r .tag "$root/internal/practice/catalogue.json")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail() { echo "orders: $*" >&2; exit 1; }

login=$(security find-generic-password -a "$store" -s dipper-shopify-testdata -w 2>/dev/null) ||
    fail "no login saved for the test data app; the top of this script says how"
# Secrets go in on stdin, because other programs can see a command's arguments.
token=$(printf 'grant_type=client_credentials&client_id=%s&client_secret=%s' "${login%%:*}" "${login#*:}" |
    curl -sS --proto '=https' --max-time 30 --data-binary @- "https://$store.myshopify.com/admin/oauth/access_token" | jq -er .access_token) ||
    fail "Shopify refused the login"

# ask QUERY VARIABLES prints the answer's data, or fails with a reason in
# $work/problem.
ask() {
    jq -nc --arg q "$1" --argjson v "$2" '{query: $q, variables: $v}' >"$work/body"
    printf 'header = "X-Shopify-Access-Token: %s"\n' "$token" |
        curl -sS --proto '=https' --max-time 60 -K - -H 'Content-Type: application/json' --data-binary "@$work/body" \
            "https://$store.myshopify.com/admin/api/2026-10/graphql.json" >"$work/answer"
    jq -ce 'if .errors then error(.errors | map(.message) | join("; ")) else .data end' "$work/answer" 2>"$work/problem"
}

[ "$(ask '{ shop { plan { partnerDevelopment } } }' '{}' | jq .shop.plan.partnerDevelopment)" = true ] ||
    fail "$store is not a development store, so nothing was changed"

# Every product by SKU, and every order this script already made.
ask 'query($q: String!) { productVariants(first: 100, query: $q) { nodes { id sku } } }' "$(jq -nc --arg t "$tag" '{q: "tag:\($t)"}')" |
    jq -c '[.productVariants.nodes[] | {key: .sku, value: .id}] | from_entries' >"$work/variants"
: >"$work/done"
after=null
while :; do
    ask 'query($q: String!, $after: String) { orders(first: 100, query: $q, after: $after) { nodes { tags } pageInfo { hasNextPage endCursor } } }' \
        "$(jq -nc --arg t "$tag" --argjson after "$after" '{q: "tag:\($t)", after: $after}')" >"$work/page" || fail "$(cat "$work/problem")"
    jq -r '.orders.nodes[].tags[]' "$work/page" >>"$work/done"
    [ "$(jq .orders.pageInfo.hasNextPage "$work/page")" = true ] || break
    after=$(jq .orders.pageInfo.endCursor "$work/page")
done

# Continue the history that is there, instead of mixing in one for another day.
day=$(grep -Eo '^dt-[0-9]{4}-[0-9]{2}-[0-9]{2}-' "$work/done" | sort -u | cut -c4-13) || day=$(TZ=America/Denver date +%F)
[ "$(printf '%s\n' "$day" | wc -l | tr -d ' ')" = 1 ] || fail "the store has orders from more than one history; delete those tagged $tag first"
(cd "$root" && go run ./cmd/practice-store --orders "$day") >"$work/orders"
total=$(wc -l <"$work/orders" | tr -d ' ')
made=0 kept=0
while IFS= read -r order <&3; do
    mark=dt-$day-$(printf '%s' "$order" | jq -r '.id | split("/") | last')
    if grep -qx "$mark" "$work/done"; then
        kept=$((kept + 1))
        continue
    fi
    variables=$(jq -nc --argjson o "$order" --slurpfile v "$work/variants" --arg tag "$tag" --arg mark "$mark" '{
        order: {processedAt: $o.at, tags: [$tag, $mark], financialStatus: "PAID",
            lineItems: [$o.lines[] | {variantId: ($v[0][.sku] // error("no product \(.sku); run restore.sh first")), quantity}]},
        options: {inventoryBehaviour: "BYPASS", sendReceipt: false, sendFulfillmentReceipt: false}}')
    for try in 1 2 3 4 5 6; do
        if ask 'mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) { orderCreate(order: $order, options: $options) { order { id lineItems(first: 10) { nodes { id sku } } } userErrors { field message } } }' "$variables" >"$work/made"; then
            problems=$(jq -c .orderCreate.userErrors "$work/made")
            [ "$problems" != "[]" ] || break
        else
            problems=$(cat "$work/problem")
        fi
        # Shopify says so when the limit is reached, and creates nothing.
        [ "$try" -lt 6 ] && printf '%s' "$problems" | grep -qiE 'throttl|too many|limit|try again' || fail "could not create an order: $problems"
        sleep 20
    done
    # Returns are refunds without money, so that the sale stays on its own date.
    refund=$(jq -nc --argjson o "$order" --slurpfile m "$work/made" '[$o.lines[] | select((.returned // 0) > 0) as $l | $m[0].orderCreate.order.lineItems.nodes[] | select(.sku == $l.sku) | {lineItemId: .id, quantity: $l.returned, restockType: "NO_RESTOCK"}]')
    if [ "$refund" != "[]" ]; then
        ask 'mutation($input: RefundInput!, $k: String!) { refundCreate(input: $input) @idempotent(key: $k) { refund { id } userErrors { field message } } }' \
            "$(jq -nc --argjson lines "$refund" --slurpfile m "$work/made" --arg k "$mark" '{k: $k, input: {orderId: $m[0].orderCreate.order.id, notify: false, refundLineItems: $lines}}')" >"$work/refund" ||
            fail "an order was made but not its return: $(cat "$work/problem")"
        [ "$(jq -c .refundCreate.userErrors "$work/refund")" = "[]" ] || fail "an order was made but not its return: $(cat "$work/refund")"
    fi
    made=$((made + 1))
    [ $((made % 25)) != 0 ] || echo "$made made, $kept already there, of $total"
    sleep 12
done 3<"$work/orders"
echo "Done: $made made, $kept already there, of $total"
