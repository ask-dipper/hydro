---
concept: change
area: kernel
status: draft
summary: "A proposed edit to one or more definitions that takes effect only when it is published."
---

# Change

A proposed edit to one or more definitions that takes effect only when it is published.

## Lifecycle

`draft` → `publishing` → `published`, or `discarded`

A change that fails while `publishing` returns to `draft`.

## Rules

- People and [agents](../agent/agent.md) use the same process. A direct Git push never changes the active version. Import external edits as a draft against the published version. Record the source, but check the importing and publishing principals, not the commit author's claimed identity.
- A change can be validated and previewed before publishing. Previews are limited to `read`, whoever runs them.
- Validation covers schemas, references and everything downstream of the edited definitions.
- Publishing creates one Git commit, attributed to the [principal](operation.md#who-can-call) who published it. All of its files take effect together. Commit bytes are repeatable from the stored request, including the publication time and change ID. Read the whole snapshot back and pin it under its own Git ref before activation. An unactivated ref is not a published version.
- If anything was published since the draft began, the combined result is validated again. A draft that adds a metric fails if another change removed its column, even though they edited different files.
- Publishing fails if the same definitions changed since the draft began. The author must reconcile them.
- `published` means in force everywhere. If any part of the platform cannot switch to the new version, the change is not published and the old version stays in force.
- Results saved for speed belong to one version and are never served under another. If the version in use cannot be confirmed, reads are refused.
- If the change affects work that runs as a service or another person, it lists that work. See [authorized versions](../work/routine.md#authorized-versions).
- A draft that changes [access rules](group.md#gaining-access) requires an existing human administrator to publish the whole change, regardless of ordinary publishing permissions.
- [Groups](group.md) decide who may publish which kinds. [Policy](policy.md) decides whether [approval](approval.md) is needed.
- Undoing a published change is a new change.

## Terminal workflow

Start the server with `DIPPER_WORKSPACE` set to the installed repository root. Operations never accept a host path from a caller.

1. Read the active commit from `status`. Call `change.propose` with `base`, optional `put` (complete definitions) and optional `remove` (addresses). A draft is immutable. The first implementation rejects any intervening publication; rebuild a stale draft on the current base. Automatic merging is not implemented.
2. `change.show` displays both sides of each edit, who proposed it, approval groups and responses. Ordinary publishers may publish plain functions. Adding, changing or removing a function that asks someone for input or acts on an editable record requires an administrator. Groups, policies, connection changes and new definition kinds default to administrator-only. An installed test action's overlap contract cannot be replaced in place.
3. The old policies on `workspace/current` and every affected object apply, including to deletions. Independent reviewers see requests in `inbox.list`. Use `change.decide` with the change ID, recipient group and choice. Neither proposer nor publisher may count as the independent signature. A draft expires after 24 hours.
4. `change.publish` requires fresh proof over the reviewed changes. It saves authorization and returns the change ID. Follow `change.show` until `published`, not just `publishing`. A failed Git write returns the draft for review.
5. Recheck current authority, old policy, signatures and the last administrator under the activation lock. Install all definitions, audit and notify waiting runs in a single commit. If the process dies after Git but before activation, the server can retry the same publication without a second Git version. A direct Git edit never activates anything.
