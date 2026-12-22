# Routines that ask before they act

**Status:** draft, being built. Suggestions, limits, approvals and [history](../../examples/README.md#look-back-at-a-decision) and [checking an interrupted change](../../examples/README.md#check-an-interrupted-change) work with local files.

## Problem

Someone running a business has regular decisions to make: what to order, what to pay, what to spend. Today they do it by hand, or trust an AI that could change anything. We want routines that suggest changes and can't go past the limits they set.

Dipper must not know what business it's in. Three made-up ones, in [examples](../../examples/README.md), keep us honest:

| Business | Action | Kind |
|---|---|---|
| Online shop | Change an ad budget | Update a number |
| Cafe | Order more stock | Add something new |
| Builder | Approve an invoice | Update a status, limited by the amount |

If one of them needs Go code of its own, this design has failed.

## Behaviour

### What you write

YAML definitions, saved query documents and model code must be readable, regular files of at most 1 MiB each. Calculations also have a 64 KiB code limit. Use relative links only within the corresponding folder, for example `models/`. The folder itself must be inside the workspace. Keep `notes/` as a real directory. These checks do not confine the commands in `run`. Those still run as you.

A workspace is a folder of files. You can write them yourself or have an AI do it. This is the builder's:

```
routines/approve-invoices.yaml   what the routine is
routines/approve-invoices.py     how it decides
connections/invoices.yaml        the system it works with, what may be done to it, and the limits
notes/invoices.md                what you know, shown beside each proposal
```

`routines/approve-invoices.yaml`:

```yaml
description: Suggest approving invoices that match their quote
reads: invoices
proposes: invoices.approve-invoice
notes: invoices.md
run: python3 approve-invoices.py
```

`connections/invoices.yaml`:

```yaml
type: json-file
file: invoices.json
actions:
  approve-invoice:
    update: invoices
    sets: [status]
    show: [supplier, job, amount]
    shown_as:
      amount: $#
    limits:
      status: { only: [approved] }
      amount: { max: 1000 }
```

**Actions.** An action updates something that exists (`update`) or adds something new (`add`). The list name cannot contain `#`, the separator between a file and its list. Filenames can still contain it. It can only set the fields in `sets`. An action that isn't listed isn't allowed.

An action that adds must set every field in `sets`, apart from any listed in `optional`. An update can fill in or clear a field, but can't turn a number into text or the like.

**Names.** Something has to tell items apart. That's the `name` field, unless `named_by` picks another, such as `id`. Use the same identifying field across actions and connections for a list. New items require text identifiers. Dipper can update existing numeric IDs. It ignores differences in whitespace, invisible characters and equivalent Unicode spellings when checking for duplicates and forbidden values. Use plain decimal numbers in `never`, and quote codes.

Adding a name that already exists is blocked, so a good name, such as "Oat Milk, count of 2026-12-21", stops the same thing being ordered twice.

**Limits** check what the result would be, including fields the action doesn't change:

| Limit | Meaning |
|---|---|
| `min`, `max` | The least and most a number may be |
| `max_change` | The most a number may change by, such as `20%` or `2` |
| `max_total` | How much may be committed across changes, such as `{ amount: 600, days: 7 }` |
| `only` | The only values allowed. Text and numbers are different, so `5` doesn't allow `"5"` |
| `never` | Values that aren't allowed, whether written as text or a number. `*` stands for any text, and capitals don't matter |

Limits on a connection apply to every routine that uses it. A routine can add tighter ones under its own `limits`, but can't loosen the connection's. If a field can't be checked, the change is blocked. A blank setting is a mistake, never "no limit".

**Rolling totals.** [The café](../../examples/README.md#limit-several-changes-together) caps cost over seven days. Add together the resulting value for each successful change approved during the preceding 7 × 24 hours and the amount of this proposal. Count unresolved attempts until checked. Failed, rejected, blocked and waiting proposals don't use capacity. At the exact end of the window an approval expires. A status change can count an unchanged amount. Repeated updates each count the full resulting value, not the difference.

A connection's total covers every action on that file and list, including through another local connection. A routine can tighten it for its own changes. Keep the lower cap for the same window and enforce every distinct window. Dipper checks local connection definitions for shared rules and stops if it can't verify them. A missing, negative or non-numeric amount cannot free capacity. A proposal keeps its number and original projection if the total changes but the suggestion is still allowed. Approval checks the current total and reserves the amount together in one transaction.

Only this workspace's Dipper records count. This is not a sum of everything in the source system or across copies of the workspace.

A routine takes one input. `reads` passes the contents of a regular workspace file (up to 64 MiB, outside `.dipper`) to the script. `query` uses a [saved query](002-connectors.md) and optional `last_complete_days`. `sync` uses a [stored copy](003-data.md#sync-when-history-matters) with a version and optional freshness requirement. `model` runs a [shared calculation](../models.md#feed-a-routine). Queries, stored copies and models include source details in the JSON passed to the script. Recheck the input at approval without rerunning that script.

**The script** can be in any language. It receives the data as JSON and returns proposals as JSON. Dipper treats its answer as a proposal. Only run scripts you trust: they run as you and can access files, the network and other commands. Dipper starts the shell with `PATH`, `LANG` and `PYTHONUTF8=1` instead of passing along the whole environment. Script diagnostics never appear beside an approval. If a direct file script fails, Dipper shows the last 1 KiB of its error output, quoted on one line. For a query, model or stored copy Dipper withholds even that excerpt. Keep sensitive details out of explanations and diagnostics.

Run the script in the foreground, with no prompts. Dipper keeps the terminal for its own questions. Scripts and Python reports start without a controlling terminal, so `/dev/tty` is unavailable. A routine script has 15 seconds, up to 64 MiB of encoded input (including source details) and 1 MiB for its complete answer. Return no more than 1,000 proposals and skips in total. If the script times out, is interrupted or exceeds a limit, Dipper discards its whole answer. Earlier suggestions keep their numbers and status. Use a smaller selection or a model to summarise large inputs. These limits bound the exchange. They don't sandbox a program, undo its own actions or stop a process it has detached.

```json
{"proposals": [{
  "name": "INV-104",
  "set": {"status": "approved"},
  "reason": "it's within the $850 quote",
  "expected": "Hill Timber can be paid $840"
}]}
```

Use one valid JSON value per file or answer, with no repeated field names, including inside an item. The script must spell proposal fields exactly as shown above. A repeated value could be read differently by the script, Dipper and the system receiving the change. Stop before a decision instead of choosing one. A destination list must be an array, even when empty (`[]`). List each field at most once within `sets`, `optional` or `show`. Check the edited JSON again before delivering it.

**Notes** are advice for the person deciding. A routine can name its own file under `notes/`. Put `notes: file.md` on an action to [share advice about the same item](../../examples/README.md#share-notes-about-an-item) across routines and connections. Match the destination file, list, identifying field and exact item name under a `## ` heading. Use UTF-8 text up to 1 MiB per file. Keep the notes folder inside the workspace, without linking elsewhere.

Show matching notes from each distinct filename in order, including for blocked proposals. Save what was shown. A change to the advice for that item requires a fresh suggestion, even if the numbers stayed the same. Changing another item's heading or text doesn't. A missing file stops the run rather than silently dropping advice. Notes never change a limit and Dipper doesn't pass them to the script as input.

### What you see

Saving the routine file creates the command. Use [`dipper validate`](../../examples/README.md#check-a-workspace-before-running-it) to check definitions before running anything. Local JSON connections require regular files within the workspace, outside `.dipper`.

```
$ dipper approve-invoices
Blocked: INV-105 (approve-invoice)
  supplier: Dale Roofing
  job: Loft, 9 Oak Rd
  amount: $2400
  status: waiting → approved
  Because: amount is 2400, and the most allowed is 1000.

#1 INV-104 (approve-invoice)
  supplier: Hill Timber
  job: Loft, 9 Oak Rd
  amount: $840
  status: waiting → approved
  Why: it's within the $850 quote
  Expected: Hill Timber can be paid $840
  Notes: Two boards were returned. Check the credit note has come through.
Approve? y, n, or Enter to decide later: y
Done. Recorded as #1.
```

You don't have to be there. Without a terminal, proposals wait for you:

```
dipper approvals            list what is waiting
dipper approvals --check 2  check a waiting change without approving
dipper approve 2            approve and make the change
dipper reject 2             say no, with an optional --reason
dipper history              list everything proposed, and what happened to it
dipper history 2            show one in full
dipper history B1           show a blocked suggestion and the reason
```

[Check a waiting suggestion](../../examples/README.md#check-a-waiting-suggestion) against today's input, destination, notes, lessons, limits and earlier decisions. Show the original suggestion and current rolling totals, or explain the refusal and exit non-zero. A live input can ask for access again. Don't run the routine script, stage a change, make a decision or reserve an amount. Passing doesn't guarantee a write will succeed. Repeat every check at approval.

History keeps the proposal as shown, not a reconstruction from today's files. Record the rolling totals checked at approval in the same transaction as the decision, using the same time for the limit window and approval. Keep them even if delivery fails or the outcome is unknown. An estimate at suggestion, a later check and the amount at approval may all differ. Never infer the approval totals for older records. The time is UTC. Decisions record the local account and any reason for rejection. Blocks have their own numbering, beginning when this feature is installed. A block cannot be approved. Skipped items are not proposals.

### What happened afterwards

[Follow up on a completed change](../../examples/README.md#compare-expectations-with-what-happened). `dipper follow-up` lists made changes with no report, oldest first. `dipper follow-up 2` shows the original expectation and reports in order. Add `--actual "what happened"` and optionally `--source "where you checked"`. Each is a single line of up to 2,000 characters. The source is a label, never opened.

Reports come from the local account. They aren't independent verification or proof of cause. Keep earlier reports when someone adds a correction. Repeating the latest identical report from the same account doesn't add it twice. Showing history includes the reports without reading any business files. A follow-up never changes an approval, a limit or whether the action was made. An unresolved attempt needs `dipper check` first.

### Keep a lesson

[Review a suggested reminder](../../examples/README.md#keep-a-lesson-for-next-time) with `dipper lesson 2`. It pairs the original expectation with the latest observation. Nothing is inferred about causes. Accept it with `dipper lesson 2 --accept 1`, where 1 is the report number. Use `--text` to choose your own wording instead. An outdated report cannot be accepted, and an accepted lesson cannot be overwritten. A new report supersedes it. `--retire 1` explicitly stops using it. Keep acceptance and retirement times and accounts in history.

`dipper lessons` lists current reminders in this workspace. They're local to the decision records, out of Git. Leave out details that shouldn't be shown with later decisions. To share knowledge across copies deliberately, use a reviewed notes file.

Show accepted advice on new suggestions for the same file, list, identifying field and exact item name, even through different routines and connections. A changed set of reminders requires a new suggestion before approval. Preserve the advice as shown, including on blocked suggestions. A lesson never changes a limit or a script's input.

### When things go wrong

- **Something changed while a proposal waited.** Approving checks everything again. If a field that was set, shown or limited has changed, the displayed change is different (including units), the connection has moved or a limit now forbids it, nothing happens and Dipper says why.
- **The answer is lost.** History says Unknown and approval won't repeat the change. `dipper check 2` looks at the original file receipt. It can prove the staged file was delivered or was still waiting to be delivered. A matching value alone proves neither. Dipper refuses further changes to the same file until the outcome is known. If the evidence is lost, verify independently, then use `--confirm made` or `--confirm not-made` with `--reason`. The checker, time and explanation are recorded.
- **The routine runs again before you decide.** The new run replaces everything that routine had waiting, and any other routine's proposal for the same item. An identical proposal keeps its number.
- **The script fails or returns nonsense.** Nothing is proposed, and the command exits non-zero.
- **A file has a mistake.** Dipper names the file and what's wrong.

### File input checks

[Try an old suggestion](../../examples/README.md#try-approving-an-old-suggestion). For `reads`, record the path, read time and a fingerprint of the exact input bytes. Check the file after the script and again at approval, even for an addition or a field that wasn't displayed. A changed file or connection needs a fresh suggestion. A pending proposal from before file fingerprints existed needs a new run. History doesn't need the original file.

A routine proposes independent changes. When it reads and edits the same file, approving one suggestion may change the input for the others. Allow **only the exact result of the confirmed edit** for remaining proposals from that run. Record the expected file fingerprint before delivery. Advance the others only when the change is confirmed made. Keep their original reading intact and show the preceding approval number. A new run, even one that keeps an identical proposal's number, starts a new group. A different routine cannot advance this group. If changes depend on one another, propose one at a time and rerun between decisions.

### File receipts

Dipper takes a workspace write lock before rechecking an approval or recovering a change. A second attempt reports that the workspace is busy rather than waiting with stale settings. It prepares two names (hard links) for one empty file inside `.dipper/` and records the receipt, destination and approval together before writing anything to the destination. Only an atomic rename can deliver that file. The other link preserves file identity until the outcome is recorded. This requires local hard links and one filesystem for the workspace. It handles a stopped process, not a restored or tampered workspace. Validate and edit the same file contents. Check file identity, permissions and contents again just before delivery. An editor that ignores Dipper's lock could still write between that check and the rename. Avoid editing the file during approval.

## Not included

- Real systems. `json-file` stands in for them. Each real one will need code that knows how to talk to it, kept out of the core.
- Tracking files a script opens on its own. Only its declared input is rechecked.
- Checking the script's own sums. A limit on an order's cost relies on the cost the script gives.
- Several changes that must happen together.
- Schedules, a server, passwords, or more than one person.
- AI models. The scripts are plain code.
- A sandbox for scripts, proof that a person rather than an AI approved, and approval for changes to the limits themselves. All three are needed before real changes.

## Done when

1. All three examples work with no Go code of their own, and so does a fourth business made only of files.
2. Adding a routine file makes its command work and appear in `dipper help`.
3. An approved change happens once, and history shows the reason, expected result, who approved it and when.
4. A change that breaks a limit never happens, whichever routine proposes it. A routine's own limits can only tighten.
5. A rejected or waiting proposal changes nothing.
6. Approving an update is refused when a field it set, showed or limited has changed.
7. When a change is made but the answer is lost, or Dipper is killed partway, history says unknown, approving again sends nothing, and `dipper check` settles it.
8. A failing script and a mistake in each kind of file give a clear error and a non-zero exit.
9. After a completed change a follow-up records the original expectation beside each observation, who reported it and when, including corrections. A report cannot settle an interrupted change.
10. A reminder appears on the same item only after acceptance. Retirement or a correction removes it from future suggestions without changing earlier decisions.

## Decisions

Keep the YAML definition separate from the script. A person can review permissions and limits without reading the program. Use [routine, connection and action](../../GLOSSARY.md) consistently across the files and commands.
