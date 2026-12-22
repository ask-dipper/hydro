# Ad budgets, start to finish

**Status:** draft, being built. So far a routine can suggest changes and limits block them. Approvals and history come next, and `approval` isn't accepted in a file until then.

## Problem

Someone running a business wants regular, sensible changes to their ad budgets. Today they do it by hand, or trust an AI that could change anything. We want one routine that suggests changes and can't go past the limits they set.

This is Dipper's first working routine. The ads and the ad platform are fake.

## Behaviour

### What you write

A workspace is a folder of files. You can write them yourself or have an AI do it.

```
routines/ad-budgets.yaml   what the routine is
routines/ad-budgets.py     how it decides
connections/ads.yaml       the ad platform, and the limits on it
fake-ads.json              the fake platform's campaigns
notes/campaigns.md         what you know about your campaigns
```

`routines/ad-budgets.yaml`:

```yaml
description: Suggest daily ad budget changes
reads: ads
proposes: ads.set-budget
notes: campaigns.md
run: python3 ad-budgets.py
```

`connections/ads.yaml`:

```yaml
type: fake-ads
file: fake-ads.json
actions:
  set-budget:
    max_change: 20%
    never: ["Brand *"]
    approval: required
```

An action the connection doesn't list isn't allowed at all, and `set-budget: {}` allows it with no limits. A blank setting is a mistake, never "no limit". In `never`, `*` stands for any text, and capitals don't matter.

The limits on a connection apply to every routine that uses it. A routine can add tighter limits of its own, but can't loosen the connection's. When both set one, the stricter wins:

```yaml
# in routines/ad-budgets.yaml
limits:
  max_change: 10%
```

Notes are advice for whoever approves. Text under a campaign's name is shown beside its proposals. Only limits are enforced.

The script can be in any language. It receives the ad data as JSON and returns proposals as JSON. Each proposal has the campaign, the new budget, a reason and the expected result. The script can't change a budget through Dipper, only propose it.

### What you see

Saving the routine file creates the command.

```
$ dipper ad-budgets
Blocked: Winter Coats, $50 to $70 a day: that is 40% more, and the limit is 20%.

Summer Sale: raise from $100 to $115 a day?
  Why:      each sale costs $8.00, against a target of $12
  Expected: about 13 more sales a week
  Notes:    Always dips in week one. Don't panic.
Approve? [y/N] y
Done. Recorded as #2.
```

You don't have to be there. Without a terminal, proposals wait for you:

```
dipper approvals     list what is waiting
dipper approve 2     approve and make the change
dipper reject 2      say no, with an optional --reason
dipper history       list everything proposed, and what happened to it
dipper history 2     show one in full: data used, reason, expected result, who decided and when
```

### When things go wrong

- **Something changed while a proposal waited.** Approving checks the limits and the current budget again. If the budget has moved or a limit now forbids the change, nothing happens and Dipper says why.
- **The platform doesn't answer.** The change is recorded as unknown and isn't sent again. `dipper check 2` asks the platform what happened and records the answer. Until then, that campaign can't be changed.
- **The routine runs again before you decide.** A new proposal for the same campaign replaces the waiting one. History keeps both.
- **The script fails or returns nonsense.** Nothing is proposed, the command exits non-zero, and the failure is recorded.
- **A file has a mistake.** Dipper names the file, the line and what it expected.

## Not included

- Real ad accounts, real data or passwords.
- Schedules, a server, or more than one person.
- AI models. The script is plain code.
- Comparing the expected result with what happened. It is only recorded.
- A sandbox for the script, or proof that a person rather than an AI approved. Approval for changes to the limits themselves is also missing. All three are needed before real changes.

## Done when

1. Adding a routine file makes its command work and appear in `dipper` help, with no other step.
2. An approved change reaches the fake platform once, and history shows the reason, expected result, who approved it and when.
3. A change over the limit, or to a "never" campaign, doesn't reach the platform, whichever routine proposes it. A routine's own limit can tighten that but never loosen it.
4. A rejected or waiting proposal changes nothing.
5. Approving a proposal after the budget or limit has changed is refused when it no longer holds.
6. When the platform makes the change but its answer is lost, history says unknown, approving again sends nothing, and `dipper check` settles it.
7. If Dipper is killed while making a change, the next command shows that change as unknown.
8. A failing script and a mistake in each kind of file give a clear error and a non-zero exit.

## Open questions

1. Is YAML plus a script right, or should a routine be one file?
2. Are "routine" and "connection" the words we want?
