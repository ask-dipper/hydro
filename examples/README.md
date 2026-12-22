# Examples

Three made-up businesses. They use the same Dipper, and everything that makes them different is in their own files.

| Folder | Command | What it does |
|---|---|---|
| `online-shop` | `ad-budgets` | Changes a number on something that exists |
| `cafe` | `order-stock` | Adds something new |
| `builder` | `approve-invoices` | Signs something off, with a limit on a field it doesn't change |

Dipper changes files when you approve something, so use a copy. From the repo root:

```sh
just play
cd playground/cafe
../../bin/dipper order-stock
```

Things to try:

- Press Enter instead of answering. Then use `../../bin/dipper approvals`, and `approve` or `reject` with a number.
- Look at the business's `.json` file before and after you say yes. It stands in for a real system.
- Change a limit in `connections/`. A routine can add tighter ones under its own `limits:`, but can't loosen them.
- Leave a change waiting, edit the item in the `.json` file, then try to approve it.
- Make up a fourth business, using only files.

To start over, move the example you tried out of `playground/` and run `just play` again. Keep any files you changed.

## Connect a simulated store

Use an empty folder. This exercise makes no network requests. It saves **demo values only** in your operating system's credential store (macOS Keychain or Linux Secret Service). Unlock it first. Never enter a real token.

```sh
dipper connect shopify
```

Enter `example-shop.myshopify.com` and then `demo-shop`. The token won't echo. Inspect `connections/shopify.yaml`: the file describes the store, without the token.

```sh
dipper connections
dipper connect shopify --name outlet
```

For the second store use `outlet.myshopify.com` and `demo-outlet`. Run `dipper connections` again to see both stores. The list shows the last verification, not a live check.

Try running `dipper connect shopify` again. Choose `r` and try `demo-write` to see Dipper refuse write access. Run it once more and choose `v` to verify the original still works.

This simulation is offline. The [live, read-only Shopify trial](../connectors/shopify/README.md) uses a separate workspace and requires an explicit choice.

## Query a simulated store

In the same workspace, create a file named `shop.graphql` with this query:

```graphql
{ shop { name myshopifyDomain ianaTimezone } }
```

Run it against either store:

```sh
dipper query shopify --file shop.graphql
dipper query outlet --file shop.graphql
```

To try a saved query, copy the [example queries](online-shop/queries/) into `queries/` in that workspace. The YAML file chooses the connection and points to a GraphQL file relative to `queries/`. Both files can go in Git.

```sh
dipper query reorder-inputs --from 2026-05-01 --to 2026-05-08
dipper query shopify --file queries/sales.graphql --from 2026-05-01 --to 2026-05-08
```

Both commands return the same data. May 1 is included, May 8 is excluded. For the blue mug, the two sales rows show 34 units fulfilled and 4 returned. Current inventory is 2 units in the north and 4 in the south. Try changing the end date to May 7 to exclude the second sale.

The demo uses a small **simulated GraphQL schema**, not Shopify's live Admin API. It supports `shop`, `variants` and `sales(from: $from, to: $to)`. Sales cover May 2026 in the store's time zone. Each row counts fulfilled and physically returned units by order date and variant, excluding cancelled and test orders. Inventory is current as of `observedAt`, regardless of the sales period. An untracked item has no inventory readings.

Results go to standard output as JSON. The revision identifies the connection, store and query text, including uncommitted edits. Changing only the dates leaves it unchanged. Dipper does not save results. Redirect output yourself if you want to keep it.
