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

Only setup and listing are available. There is no data pull or live Shopify access yet. The simulation tests the setup flow, not isolation from scripts running as your user.
