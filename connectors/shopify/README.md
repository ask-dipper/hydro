# Shopify, read-only trial

Start with [two simulated stores](../../examples/README.md#connect-a-simulated-store). A live connection can read a store's identity, variants and available units by location. Sales are still simulated only. The live path is tested against invented responses, pending a private store check.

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

The workspace contains a connection definition. The operating system's keychain holds the verified store identity, **never the live token**. Listing works offline. A copied workspace needs its own verification. A live query prompts again and checks the account ID and permissions before reading anything else. There is no unattended access.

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

Dipper accepts the same restricted GraphQL fields on both paths. It constructs its own read-only requests to Shopify Admin GraphQL 2026-10. Workspace queries never go directly to Shopify. No customer details, write operations, scheduled refreshes or persistent datasets are included. Output contains real business data. Keep it private and record only whether the checks passed.
