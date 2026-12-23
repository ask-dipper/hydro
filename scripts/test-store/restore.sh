#!/usr/bin/env bash
# Put a Shopify development store into a known state, so that a test can be run
# again. It creates the products in internal/practice/catalogue.json if they are missing, and sets
# their stock, costs and deliveries. Other products are left alone.
#
# It uses the Shopify CLI's own login, never Dipper's:
#   npx @shopify/cli@5.2.9 store auth --store STORE.myshopify.com \
#     --scopes write_products,write_inventory,read_locations,write_inventory_transfers,write_inventory_shipments
#
# GraphQL uses $ for its own variables.
# shellcheck disable=SC2016
# Without pipefail, a failed lookup would look like an empty answer.
set -euo pipefail
[ $# = 1 ] || { echo "usage: scripts/test-store/restore.sh STORE" >&2; exit 2; }
store=${1%.myshopify.com}
case $store in '' | -* | *[!a-z0-9-]*) echo "STORE must be the name before .myshopify.com, such as my-test-store." >&2; exit 2 ;; esac
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
catalogue=$here/../../internal/practice/catalogue.json
tag=$(jq -r .tag "$catalogue")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail() { echo "restore: $*" >&2; exit 1; }

# ask QUERY VARIABLES [--allow-mutations] prints the answer's data. Any error,
# including one that Shopify reports inside a successful answer, stops the script.
ask() {
    query=$1 variables=$2
    shift 2
    npx --yes @shopify/cli@5.2.9 store execute --store "$store.myshopify.com" --version 2026-10 --json --no-input \
        --query "$query" --variables "$variables" "$@" >"$work/answer" 2>"$work/errors" </dev/null || :
    jq -ce 'if .error then error(.error.tryMessage // .error.message) else (.data // .) end' "$work/answer" 2>"$work/problem" >"$work/data" ||
        fail "Shopify did not accept a request: $(cut -c1-600 "$work/problem")"
    problems=$(jq -c '[.. | objects | .userErrors? // empty | .[]]' "$work/data")
    [ "$problems" = "[]" ] || fail "Shopify refused a change: $problems"
    cat "$work/data"
}
key() { uuidgen | tr '[:upper:]' '[:lower:]'; }

# Everything below changes the store, so it must say it is for development.
about=$(ask '{ shop { plan { partnerDevelopment } } locations(first: 2) { nodes { id } } }' '{}')
[ "$(printf '%s' "$about" | jq .shop.plan.partnerDevelopment)" = true ] || fail "$store is not a development store, so nothing was changed"
[ "$(printf '%s' "$about" | jq '.locations.nodes | length')" = 1 ] || fail "$store has more than one location, which this script does not support"
location=$(printf '%s' "$about" | jq -r '.locations.nodes[0].id')

title=$(jq -r .collection "$catalogue")
collection=$(ask 'query($q: String!) { collections(first: 5, query: $q) { nodes { id title } } }' "$(jq -nc --arg t "$title" '{q: "title:\"\($t)\""}')" |
    jq -r --arg t "$title" '[.collections.nodes[] | select(.title == $t)][0].id // empty')
if [ -z "$collection" ]; then
    collection=$(ask 'mutation($c: CollectionCreateInput!) { collectionCreate(collection: $c) { collection { id } userErrors { field message } } }' \
        "$(jq -nc --arg t "$title" --arg tag "$tag" '{c: {title: $t, sources: [{source: {title: "Test products", targetType: "PRODUCTS", inclusion: {matchType: "ALL", conditions: [{productTag: {relation: "TAGGED_WITH", values: [$tag], matchType: "ANY"}}]}}}]}}')" \
        --allow-mutations | jq -r .collectionCreate.collection.id)
    echo "Created the collection $title"
fi

# Products, by handle, so a second run updates them.
echo '[]' >"$work/items"
count=$(jq '.products | length' "$catalogue")
i=0
while [ "$i" -lt "$count" ]; do
    ask 'mutation($id: ProductSetIdentifiers, $input: ProductSetInput!) { productSet(identifier: $id, input: $input, synchronous: true) { product { variants(first: 1) { nodes { id sku inventoryItem { id } } } } userErrors { field message } } }' \
        "$(jq -c --argjson i "$i" --arg tag "$tag" '.products[$i] | ((.sku + "-" + .title) | ascii_downcase | gsub("[^a-z0-9]+"; "-")) as $handle | {id: {handle: $handle}, input: {
            handle: $handle, title, status: "ACTIVE", tags: [$tag],
            productOptions: [{name: "Title", values: [{name: "Default Title"}]}],
            variants: [{optionValues: [{optionName: "Title", name: "Default Title"}], price: (.price | tostring), inventoryPolicy: "DENY",
                inventoryItem: {sku, cost: (.cost | if . then tostring else null end), tracked: true}}]}}' "$catalogue")" --allow-mutations >"$work/product"
    jq -c --slurpfile new "$work/product" '. + [$new[0].productSet.product.variants.nodes[0] | {sku, variant: .id, item: .inventoryItem.id}]' "$work/items" >"$work/next"
    mv "$work/next" "$work/items"
    i=$((i + 1))
done
echo "Products: $count"

# A new product isn't stocked anywhere until its first count, so read what is there.
levels() {
    ask 'query($ids: [ID!]!, $l: ID!) { nodes(ids: $ids) { ... on InventoryItem { id inventoryLevel(locationId: $l) { quantities(names: ["available", "incoming"]) { name quantity } } } } }' \
        "$(jq -c --arg l "$location" '{ids: map(.item), l: $l}' "$work/items")" |
        jq -c '[.nodes[] | {key: .id, value: ([.inventoryLevel.quantities[]? | {(.name): .quantity}] | add)}] | from_entries' >"$work/levels"
}
levels
jq -c --slurpfile items "$work/items" --slurpfile levels "$work/levels" --arg l "$location" '
    [.products[] as $p | ($items[0][] | select(.sku == $p.sku)) as $i | {inventoryItemId: $i.item, locationId: $l, quantity: $p.stock, changeFromQuantity: ($levels[0][$i.item].available // null)}]' \
    "$catalogue" >"$work/quantities"
ask 'mutation($input: InventorySetQuantitiesInput!, $k: String!) { inventorySetQuantities(input: $input) @idempotent(key: $k) { userErrors { field message } } }' \
    "$(jq -c --arg k "$(key)" '{k: $k, input: {name: "available", reason: "correction", quantities: .}}' "$work/quantities")" --allow-mutations >/dev/null
echo "Stock: set"

# Only a shipment in transit counts as incoming.
jq -r --slurpfile items "$work/items" --slurpfile levels "$work/levels" '
    .products[] as $p | ($items[0][] | select(.sku == $p.sku)) as $i | "\($p.sku) \($i.item) \($p.incoming // 0) \($levels[0][$i.item].incoming // 0)"' "$catalogue" >"$work/incoming"
while read -r sku item want have <&3; do
    [ "$want" != "$have" ] || continue
    [ "$want" -gt "$have" ] || fail "$sku has $have incoming, more than the $want it should; receive or cancel the extra delivery in the store's admin"
    lines=$(jq -nc --arg i "$item" --argjson n $((want - have)) '[{inventoryItemId: $i, quantity: $n}]')
    transfer=$(ask 'mutation($input: InventoryTransferCreateAsReadyToShipInput!, $k: String!) { inventoryTransferCreateAsReadyToShip(input: $input) @idempotent(key: $k) { inventoryTransfer { id } userErrors { field message } } }' \
        "$(jq -nc --arg l "$location" --arg k "$(key)" --arg tag "$tag" --argjson lines "$lines" '{k: $k, input: {destinationLocationId: $l, note: "Invented supplier delivery", tags: [$tag], lineItems: $lines}}')" \
        --allow-mutations | jq -r .inventoryTransferCreateAsReadyToShip.inventoryTransfer.id)
    ask 'mutation($input: InventoryShipmentCreateInput!, $k: String!) { inventoryShipmentCreateInTransit(input: $input) @idempotent(key: $k) { userErrors { field message } } }' \
        "$(jq -nc --arg t "$transfer" --arg k "$(key)" --argjson lines "$lines" '{k: $k, input: {movementId: $t, lineItems: $lines}}')" --allow-mutations >/dev/null
    echo "Delivery on its way: $sku, $((want - have))"
done 3<"$work/incoming"

# Read everything back, rather than trust that each change worked.
levels
wrong=$(jq -r --slurpfile items "$work/items" --slurpfile levels "$work/levels" '
    .products[] as $p | ($items[0][] | select(.sku == $p.sku)) as $i | $levels[0][$i.item] as $now
    | select($now.available != $p.stock or $now.incoming != ($p.incoming // 0)) | "\($p.sku): want \($p.stock) and \($p.incoming // 0) incoming, got \($now)"' "$catalogue")
[ -z "$wrong" ] || fail "these are still wrong:
$wrong"
echo "Checked: every product has the expected stock. Collection: ${collection##*/}"
