# Refund prototype

**Throwaway code.** It answers one question: can we make sure something that cannot be undone never happens twice by accident, even when the server dies halfway?

The answer and what we learned are in [the learnings](../../docs/architecture/refund-prototype-learnings.md).

It uses Postgres, DBOS and a fake shop that counts the refunds it pays. There is no real money, sign-in, AI, web page or Snowflake.

## Run it

Needs Docker, Node 26 and pnpm.

```sh
pnpm install
pnpm run db       # start Postgres on port 55432
pnpm demo         # the whole story, with a real crash
pnpm test         # about a minute
```

To break it yourself, use three terminals:

```sh
pnpm refund shop                                     # 1. the fake shop
pnpm refund reset                                    # 3. once, before the server starts
pnpm refund serve --crash-at before_outcome_saved    # 2. a server that dies after the shop pays
pnpm refund request --order 1042 --amount 180        # 3. prints the run's ID
pnpm refund approve RUN                              # 3. terminal 2 dies here
pnpm refund serve                                    # 2. start it again
pnpm refund list                                     # 3. needs_review
pnpm refund shop-count                               # 3. paid once
```

`pnpm refund help` lists everything else. `pnpm run db:wipe` deletes the database.

## How it works

- `src/kernel.ts` holds every rule. Postgres is the truth about each refund.
- `src/server.ts` runs the work. DBOS remembers what is in progress and calls `advance()` again after a restart.
- `advance()` always starts from what was saved, so a crash at any point is safe.
- "Sending" is saved before the request leaves. If we restart and find it, the refund may have gone out. We send it again only if the shop recognizes repeats. Otherwise a person checks.
- A database index allows only one identical refund to be in progress or uncertain, even if the code is wrong.

If Postgres restarts, the server stops itself. Start it again and work continues.

## What it covers

[Core tests](../../docs/architecture/core-tests.md) 3 and 5, [follow-up case](../../docs/architecture/pressure-test-follow-up.md) 19, and upgrading the server while a refund waits.

## What it does not cover

- Core tests 1, 2, 4, 11 and 12, and follow-up cases 13 to 18, 20 and 26
- Asking before an [overlapping](../../docs/concepts/work/action-record.md#overlapping-actions) refund. The spec added this afterwards, so here two people can still refund the same order
- Sign-in. `--as sam` is taken on trust
- More than one server. A database lock makes a second server wait
- Runs with several steps or child runs
- Looking up an uncertain refund in the shop automatically
