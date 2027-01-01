# Governance

**Dipper can govern one test action from sign-in to audit, including crashes and lost access. It is not ready for a real team: budgets, managed secrets, undo, invitations and much of the policy language exist only in specs.**

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

Every level 4 run used a disposable workspace, synthetic data and a loopback receiver. None used a live customer account.

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| Suspend, reactivate or sign out a [person](../concepts/kernel/person.md#local-access-controls) | 3 | [Operations](../../packages/server/src/people.ts) and [CLI tests](../../test/people.test.ts). Suspension and its audit event commit together, and reactivation revives neither sessions nor pending work. | Repeat the [offboarding scenario](../architecture/authentication.md#acceptance-scenario) in one run: two CLI sessions, an outside agent, a waiting run and a service routine that continues. |
| Invite, remove and erase a [person](../concepts/kernel/person.md#lifecycle) | 1 | [Installation](../../packages/server/src/install.ts) creates the accounts. The [person table](../../packages/kernel/src/schema.sql) stores only active or inactive, and no invite, remove or erase operation was found. | Invite a second person after installation, then remove them. List what they owned, erase their email and keep their address in history. Decide how long an invitation lasts. |
| Keep and replace the [last administrator](../concepts/kernel/person.md#the-last-administrator) | 3 | [Host recovery](../../packages/server/src/recover.ts), with [recovery tests](../../test/recovery.test.ts) for restart and session loss and [people tests](../../test/people.test.ts) for racing suspensions. | Rehearse recovery on a packaged installation with a clean host and a real operator, and record the time taken. |
| Grant access through a [group](../concepts/kernel/group.md#access) | 3 | [Live checks](../../packages/kernel/src/workspace.ts) and [resume tests](../../test/resume.test.ts). Only exact targets work. A direct schema check refused `metric/*`, `can_undo`, `title` and `owner`, so the spec's own example does not validate. | Publish the spec's example group unchanged. Prove that a pattern covers a new object and that `can_undo: true` permits a tag but refuses a send. |
| Let only an administrator [publish access](../concepts/kernel/group.md#gaining-access) | 3 | [Change operations](../../packages/work/src/changes.ts) and [follow-up 14 tests](../../test/changes.test.ts) cover mixed drafts, deletions, races and a crash before activation. | Add a case for each new authority-bearing kind, including identity mappings and `unattended`, before it can be published. |
| Block an action or require approval by [policy](../concepts/kernel/policy.md) | 3 | [Gate](../../packages/work/src/gates.ts), with [resume](../../test/resume.test.ts) and [allowance](../../test/allowance.test.ts) tests. A rule uses a nested `rule` field and names one group, which differs from the spec's shape. | Choose one file format and update the spec or the schema. Then require two groups on one action and show that a block beats both. |
| Limit a guard with `when`, `who`, `except` or `require_confirmation` ([policy fields](../concepts/kernel/policy.md#fields)) | 1 | A direct check of the [policy schema](../../packages/kernel/src/workspace.ts) refused all four on a guard. `who` and `except` do work on `hide`. | With a $100 threshold, send $100 without approval, hold $100.01, and hold any amount from an agent when the policy says so. |
| Hide rows and columns by [policy](../concepts/kernel/policy.md#terminal-restrictions) | 3 | [Resolver](../../packages/kernel/src/workspace.ts) and [unit tests](../../packages/kernel/test/visibility.test.ts). Rows can be filtered only by `channel`. | Hide rows by a different column. Show the same result through CLI, MCP and existing conversation. Test the [copy notice](../concepts/kernel/policy.md#copies). |
| [Approve](../concepts/kernel/approval.md) one exact action | 4 | `pnpm demo` is [recorded](../../ROADMAP.md#completed) keeping an approval through a killed server and sending one $50 test refund. [Request](../../test/request.test.ts) and [approver membership](../../test/approver-membership.test.ts) tests cover expiry, rejoining and stale answers. | Repeat against a provider's test environment with two required groups and count effects at the provider. |
| [Confirm](../concepts/kernel/confirmation.md) an agent's action once | 4 | `pnpm demo:chat` is [recorded](../../ROADMAP.md#completed) correcting $90 to $40 and sending once after a restart. [Conversation](../../test/conversation.test.ts) and [context](../../test/context.test.ts) tests cover core 4 and follow-up 15. The model was scripted. | Show the same confirmation for a custom app's action and a second connector. Neither caller exists yet. |
| [Always allow](../concepts/kernel/confirmation.md#terminal-grants) within a limit | 3 | [Grant logic](../../packages/work/src/allowance.ts) and [tests](../../test/allowance.test.ts) cover the ceiling, overlap, revocation, blocks and an edited agent. The ceiling covers one integer field. | Verify the [documented block](../concepts/kernel/policy.md#rules) on `confirmation.always` through a newly published workspace policy as well as the fixture. |
| Let an agent act [unattended](../concepts/kernel/confirmation.md#working-unattended) | 1 | The [agent definition](../../packages/kernel/src/delegation.ts) has no `unattended` field. | Publish a list as a person. A service's agent performs the listed action and is refused an unlisted one. An agent cannot publish its own list. |
| Record and follow an [audit event](../concepts/kernel/audit-event.md#first-terminal-path) | 4 | [Append-only storage](../../packages/kernel/src/schema.sql) and [history reads](../../packages/work/src/history.ts). [History](../../test/history.test.ts) and [preview](../../test/preview.test.ts) tests cover denials, redaction and refused updates. `pnpm demo` prints the trail. | Show which groups and policies produced a decision. Events currently store an outcome code, not that explanation. |
| Audit sign-in and [export events](../concepts/kernel/audit-event.md#rules) | 1 | The [login and logout routes](../../packages/server/src/http.ts) write no audit event, and no export operation was found. | Decide whether a failed sign-in is an auditable attempt. Then export a filtered trail and reconcile its count with the source. |
| Retain or erase [audit history](../concepts/kernel/audit-event.md#open-questions) | 0 | The spec leaves retention and personal-data deletion open. | Decide the retention period and what an erasure request changes in an append-only record. |
| Enforce a cumulative [budget](../concepts/kernel/budget.md#concurrent-work) | 1 | No budget definition, reservation or threshold was found in the [supported definitions](../../packages/work/src/definition.ts). | Pass the [$10 scenario](../concepts/kernel/budget.md#acceptance-scenario): five concurrent $5 reservations, a restart, one charge and a $2 release. |
| Cap one conversation with [execution limits](../concepts/kernel/budget.md#initial-conversation-limits) | 3 | [Turn steps](../../packages/conversation/src/steps.ts) and [access tests](../../test/turn-access.test.ts) cover two active turns and 12 model attempts. Token usage and cost are recorded for each call. This does not cap spend. | Add boundary tests for 24 tool calls, 64 messages and four simultaneous steps. Show an unknown cost as unknown, never zero. |
| Keep a host-supplied [secret](../concepts/kernel/secret.md#rules) out of outputs | 3 | [Host configuration](../../packages/server/src/index.ts), with [dispatch](../../test/dispatch.test.ts) and [connection](../../test/connection.test.ts) tests for rotation, redirects and another account. The receivers are doubles. | Plant distinctive values in every credential setting and search logs, audit, diagnostics, run output, model input and a backup. |
| Store, replace and delete a [secret](../concepts/kernel/secret.md) in the workspace | 1 | Credentials arrive through environment settings. No encrypted store, `secret://` lookup or secret operation was found. The [direct exception](../concepts/kernel/secret.md#direct-credential-exception) is also unbuilt. | Set a value from the CLI, rotate it during a waiting run and delete it. No operation returns it and each step leaves an event. Decide key custody and recovery first. |
| Run a routine as a [service](../concepts/kernel/service.md) | 4 | `pnpm demo:schedule` is [recorded](../../ROADMAP.md#completed) on a fixture shop and clock. [Routine tests](../../test/routine.test.ts) cover live access, the pinned version and a suspended initiator. | Pass core 1 with a child function and an agent-proposed edit, once child runs exist. |
| Give an outside program a [service credential](../architecture/authentication.md#agents-and-services) | 1 | [Outside grants](../../packages/server/src/device.ts) represent a person and an agent, never a service. | Issue two credentials for one service, revoke one and show that only the other works. Decide whether to restrict networks. |
| Send every call through one [operation](../concepts/kernel/operation.md#rules) path | 4 | [Registry](../../packages/kernel/src/operation.ts), [operation tests](../../packages/kernel/test/operation.test.ts) and [effect limit tests](../../test/dispatch.test.ts). `pnpm demo` and `pnpm demo:mcp` are [recorded](../../ROADMAP.md#completed) using the CLI and MCP. | Run one shared contract over every registered operation: invalid input, denied caller, audit attribution and no effect. |
| Repeat a [call](../concepts/kernel/operation.md#repeated-calls) without repeating its work | 3 | [Receipts](../../packages/kernel/src/receipt.ts), with [kernel](../../packages/kernel/test/operation.test.ts), [request](../../test/request.test.ts) and [delegation](../../test/delegation.test.ts) tests for follow-up 20. | Decide how long receipts are kept and what a retry after that period returns. |
| [Undo](../concepts/kernel/operation.md#undo) an operation | 1 | [Previews](../../packages/work/src/preview.ts) always report `undo: none`. No reversal declaration or undo call was found. [Record restore](../../packages/work/src/records.ts) is a new save, not an undo. | Declare a reversal for one operation, undo it with current access and record both. Refuse undo after access was granted. |
| [Preview](../concepts/kernel/operation.md#simulation) one declared action | 3 | [Preview](../../packages/work/src/preview.ts) and its [CLI test](../../test/preview.test.ts). It sends nothing and reports delivery as unknown. | Show that a policy change between preview and request changes the decision asked for, not just the preview. |
| [Dry run](../concepts/kernel/operation.md#dry-run-safeguards) work with several steps | 1 | No general dry run or custom preview operation was found. | Pass the [1,387-recipient scenario](../concepts/kernel/operation.md#acceptance-scenario) with zero sends and no live approval consumed. |
| [Sign in](../architecture/authentication.md#people) with a password from the terminal | 3 | [Identity adapter](../../packages/identity/src/index.ts), [tests](../../packages/identity/test/identity.test.ts) and a [private session file](../../packages/cli/src/credentials.ts). The [attempt limit](../../packages/server/src/limiter.ts) has no test and is shared by everyone. | Test the 31st attempt in a minute and recovery after it. Add the specified `dipper sessions`. Decide how to stop one caller from locking out the rest. |
| Require fresh proof for [people-only decisions](../concepts/kernel/operation.md#only-a-person) | 3 | [Challenges](../../packages/kernel/src/proof.ts) are bound to the session, input and displayed summary for 90 seconds. [Kernel](../../packages/kernel/test/operation.test.ts) and [agent](../../test/conversation.test.ts) tests cover reuse and agent attempts. | Cover each item on the spec's list as it ships. A passkey needs the same binding. |
| Use [passkeys or a company login](../architecture/authentication.md#people) | 1 | The [identity adapter](../../packages/identity/src/index.ts) enables email and password only. | Link a company login without changing the person's identity. Match issuer and subject, refuse a matching email alone and ignore an unmapped group claim. |
| Delegate to an outside agent with a [revocable grant](../architecture/authentication.md#local-mcp-grant) | 4 | [Device flow](../../packages/server/src/device.ts), [consent tests](../../packages/server/test/device.test.ts) and [MCP tests](../../test/mcp.test.ts). `pnpm demo:mcp` is [recorded](../../ROADMAP.md#completed) with the official client on loopback. | Connect two independent MCP products over the supported remote transport and revoke one. Browser clients need authorization code with PKCE. |

## Production bar

Proposed targets are marked. The others restate a linked spec. All must pass on one release candidate.

1. **No unauthorized effects.** Count zero at the receiver for every denied, expired, withdrawn or revoked trial in [core 1–5b, 11 and 12](../architecture/core-tests.md) and [follow-ups 13–20](../architecture/pressure-test-follow-up.md). Parts that need child runs, custom apps or sandboxes stay open until those exist.
2. **Immediate offboarding.** After suspension commits, 100% of new calls fail across all of the person's sessions and grants. Proposed: run 100 trials with concurrent requests and waiting work.
3. **Complete evidence.** Every attempted operation has one attributable event, and no local change commits without it. Proposed: reconcile 10,000 mixed calls with zero missing events and zero planted secrets.
4. **Bounded spend.** Concurrent reservations never exceed a hard ceiling, including after a restart. Do not offer a hard ceiling where the charge cannot be bounded.
5. **Credential custody.** Values are encrypted at rest, can be rotated without changing the account and can be recovered without the original host. Proposed: one timed rotation and one timed key recovery.
6. **Operating evidence.** Proposed: a small team uses it for 30 days with a real company login and one provider test account. Record denials, recoveries, lockouts and unresolved actions.

**Missing decisions**

- Policy file format: flat as in the spec or nested as in the code, and one approval group or several.
- Whether limits over time, such as $1,000 of refunds a day, belong in a policy or a budget.
- Audit retention, erasure and whether failed sign-ins count as attempts.
- Invitation expiry, and which side wins when a company directory and a group disagree.
- Secret encryption, key custody and supported outside stores.
- Default execution limits for a new workspace, and how to divide shared compute cost.
- Whether a service credential is limited to named programs and networks.

## Verify

Use Node 26, local Docker, installed dependencies and the `postgres:18.7` image. These commands use disposable databases and loopback receivers. They need no provider account or credential.

```sh
node scripts/docs.ts
node --test packages/kernel/test/visibility.test.ts
node --test packages/kernel/test/operation.test.ts packages/identity/test/identity.test.ts
node --test test/people.test.ts test/recovery.test.ts test/changes.test.ts
node --test test/request.test.ts test/resume.test.ts test/approver-membership.test.ts test/allowance.test.ts
node --test test/history.test.ts test/preview.test.ts test/dispatch.test.ts test/connection.test.ts
node --test test/routine.test.ts test/mcp.test.ts packages/server/test/device.test.ts
pnpm demo
pnpm demo:mcp
```

- `docs.ts` prints nothing and exits 0 in the main checkout. In another worktree it can report links in `MORNING.md` that point into `.worktrees/headless`.
- Each `node --test` command exits 0 with no failed or canceled tests. Look for the follow-up 14, 17 and 20 names and the core 3 names in the output.
- `pnpm demo` refuses finance's own request, keeps the approval across a killed server, prints the audit trail and reports exactly one accepted $50 test refund.
- `pnpm demo:mcp` completes a request with the official client, and revoking its grant leaves the person's session working.

These prove the headless test installation only. They do not prove provider compatibility, remote access, encrypted secrets, spending limits or production operation.
