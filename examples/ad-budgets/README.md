# Ad budgets example

A made-up business with fake ads. From the repo root:

```sh
just build
cd examples/ad-budgets
../../bin/dipper ad-budgets
```

Things to try:

- Change `TARGET` in `routines/ad-budgets.py` from 12 to 6 and run it again.
- Change a budget or sales number in `fake-ads.json`.
- Add a note under a campaign's name in `notes/campaigns.md`.
- Copy `routines/ad-budgets.yaml` to `routines/my-ads.yaml`, then run `../../bin/dipper my-ads`.
- Misspell something in a `.yaml` file and see what Dipper says.
