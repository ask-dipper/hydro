# Shopify, read-only trial

Start with [two simulated stores](../../examples/README.md#connect-a-simulated-store). A live connection can read a store's identity, variants and available units by location. Sales quantities are opt-in. The live path is tested against invented responses, pending a private store check.

## Connect a store you administer

Use a new, private folder outside this repository. Don't run scripts you don't trust. You'll need an installed Shopify app with an Admin API token, **no write permissions** and these [access scopes](https://shopify.dev/docs/api/usage/access-scopes):

- `read_products`
- `read_inventory`
- `read_locations`

Use a dedicated read-only app. An app's client secret is not an access token. If your token expires, get a new one through your app. Never paste a token in a command, workspace file or chat.

```sh
dipper connect shopify --live
dipper connections
```

Enter the store's permanent lowercase `myshopify.com` domain without a URL scheme or path. Check the displayed domain before entering the token at the hidden prompt. Dipper checks the [shop](https://shopify.dev/docs/api/admin-graphql/latest/queries/shop) and [installed app's access](https://shopify.dev/docs/api/admin-graphql/latest/queries/currentAppInstallation). It refuses redirects, missing access, write scopes and unrecognized permission types.

The workspace contains a connection definition. The operating system's keychain holds the verified store identity, **never the live token**. Listing works offline. A copied workspace needs its own verification. A live query prompts again and checks the account ID and permissions before reading anything else. There is no unattended access. A [routine using a saved query](../../examples/README.md#suggest-a-reorder) needs a token for the initial read and another prompt for each approval recheck. The script sees the selected data and runs with your local permissions. Its proposed values and explanations are stored in the workspace records. Keep the private trial to direct reads until you have reviewed the scripts and their environment.

## Check the result privately

Create `shop.graphql` containing `{ shop { name myshopifyDomain ianaTimezone } }`. Then run:

```sh
dipper query shopify --file shop.graphql
```

Check the store against Shopify Admin. To check inventory, create `inventory.graphql`:

```graphql
{
  variants {
    id
    title
    tracked
    inventory { locationId available }
  }
}
```

Run `dipper query shopify --file inventory.graphql`. Check two tracked variants against the **available** count at each active location. Also check an untracked item. Missing readings and untracked inventory do not mean zero. The command reads all pages, so counts may change during a long read. A failed page fails the whole command. If Shopify throttles it, Dipper waits for capacity and retries that page up to three times within the query deadline. If that fails, wait and try again.

Dipper exposes a small read-only GraphQL schema. It constructs its own requests to Shopify Admin GraphQL 2026-10. Workspace queries never go directly to Shopify. No customer details, write operations, scheduled refreshes or persistent datasets are included. Output contains real business data. Keep it private and record only whether the checks passed.

## Include sales

For a new connection, explicitly request orders. Use a different name if you already have an inventory-only connection:

```sh
dipper connect shopify --live --name sales --reads products,inventory,orders
```

The app also needs `read_orders` and `read_returns`. Earlier than Shopify's 60-day window requires `read_all_orders` too. With an existing connection, editing `reads` requires verifying again with `dipper connect shopify --live --name sales` before you can query it.

Save as `units.graphql`:

```graphql
query Units($from: String!, $to: String!) {
  sales(from: $from, to: $to) { date variantId fulfilled returned }
}
```

Run `dipper query sales --file units.graphql --from YYYY-MM-DD --to YYYY-MM-DD`, substituting two dates. Start with one recent complete day. The start is included and end is excluded, at midnight in the store's time zone. Compare with a sample of shipments and returns, rather than a revenue report.

- Units are grouped by the date the order was **created** and the product variant, using current fulfillment and return information. Exclude test and cancelled orders, unsuccessful fulfillments and lines without a variant (including custom items).
- `fulfilled` counts units on successful fulfillments. `returned` counts final Shopify return dispositions (`RESTOCKED` or `NOT_RESTOCKED`) linked to those fulfillment lines. A refund marked `RETURN` counts too. When it links to a return, the two records must agree and Dipper counts the units once. Money-only refunds, missing units and unfinished processing do not count. This depends on how the store records returns. A warehouse receipt outside Shopify will not appear.
- Subtract `returned` from `fulfilled` for net units. Do not also add returned units to current inventory.
- Each response must match an exact order count below 25,000. Use shorter ranges if necessary. The trial refuses orders with more than 40 shipments, 50 or more refunds, ambiguous legacy restocks, incomplete pages or inconsistent return quantities rather than estimating. Counts across different requests can change as the store updates.
