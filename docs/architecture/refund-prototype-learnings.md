# Refund prototype: what we learned

Built and tested on December 30, 2026 with Node 26, Postgres 18 and DBOS Transact 5.9.0. The code is in `prototypes/refund` and is throwaway. This page keeps what matters if it is deleted.

## The question

Can we make sure an action that cannot be undone never happens twice by accident, even if the server dies halfway?

**Yes, for a single action on one server.** The tests killed real processes and counted the refunds a fake shop accepted. All 30 passed. No refund was repeated unless a person asked for it.

## What was tested

| Test | Result |
|---|---|
| Crash at five points, from before sending to after saving the answer | If the shop recognizes repeats, the refund finished by itself, paid once. If not, and the outcome was unclear, a person was asked |
| Access, approver or connection changed while waiting | Stopped, or asked for approval again |
| Cancel and rerun after a crash | The rerun was held until the first was settled |
| 20 identical requests at once | One in flight, the rest held |
| Server upgraded while a refund waited | Finished on the new version |

We also broke ten rules on purpose. The tests caught nine. They missed the tenth, resending to a shop that cannot recognize repeats, because the rule about forgotten keys also stopped it. Breaking both rules together was caught.

## What to keep in the real design

1. **Our own tables are the truth, and DBOS only keeps work moving.** Each time it runs, the code starts from what was saved. That made every crash point safe with the same code.
2. **Save "sending" before the request leaves.** Finding it after a restart means the refund may have gone out. A crash just before sending looks exactly the same as one just after.
3. **Let the database enforce one at a time.** A unique index refuses a second identical action in progress, even if the code has a bug.
4. **Decide and mark as sending in one transaction,** and make access changes wait for it. Access cannot change in the middle of a decision.
5. **Save messages to DBOS in the same transaction as the change that caused them.** Deliver them afterwards with fixed IDs, so repeats are harmless.
6. **Do not use DBOS's own cancel.** It could leave an action marked `sending` with nothing left to sort it out.
7. **Read answers carefully.** A clear refusal settles a first attempt. It proves nothing about an earlier attempt when it answers a repeat.

## What we learned about DBOS

- Recovery after a crash worked every time.
- Upgrades work without paying: pin one application version and mark each change to a workflow's steps with a patch. Skipping either one left the waiting refund stuck, and the tests caught it.
- Moving old work to a new version automatically is a paid Enterprise feature.
- So is unloading waiting work from memory. It matters less than we feared: 5,000 waiting refunds took the server to about 200 MB, and about 300 MB after a restart. See the [measurements](engineering.md#measurements).

## What changed in the specs

- [Action record](../concepts/work/action-record.md): how to read an outside system's answer, and what to do about [overlapping actions](../concepts/work/action-record.md#overlapping-actions). The overlap rules came from noticing that two people could each refund the same order. They are **not tested**.
- [Tool stack](tool-stack.md): the DBOS limits above.

## What is still unknown

- Whether a real provider behaves like the fake shop, especially how long it remembers a key
- Runs with several steps or child runs
- More than one server, and restoring a backup
- Sign-in, confirmation and anything involving an agent
- How many waiting runs one server can hold when they have several steps or belong to agents
