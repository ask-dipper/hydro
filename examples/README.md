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
