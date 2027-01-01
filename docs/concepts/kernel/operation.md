---
concept: operation
area: kernel
status: draft
summary: "A built-in action of the platform, with a typed input, a typed output and a declared effect."
---

# Operation

A built-in action of the platform, with a typed input, a typed output and a declared effect.

Examples: `dataset.query`, `run.start`, `run.cancel`, `change.publish`.

## Effects

| Effect | Meaning |
|---|---|
| `read` | Changes nothing |
| `write` | Changes the workspace |
| `external` | Changes something outside the workspace |

Operations that start other work take on its effect. Calling `run.start` on an `external` function is an `external` call. The same limit applies when a human decision can release the send. For the first single-action workflow both `approval.decide` and `confirmation.decide` require an external effect limit, even for rejection. Recording that a `read` function ran does not make it a `write`.

## Undo

Every `write` or `external` action either names the action that reverses it or says `none`. If nothing is stated, it counts as `none`.

| Can be undone | Cannot be undone |
|---|---|
| Saving a record, publishing a metric, adding a tag | Sending a message, issuing a refund, giving access, changing a policy, deciding an approval, erasing data |

- [Connectors](../data/connector.md#undo) declare this for outside actions. The platform declares it for its own operations.
- A [function](../work/function.md) can be undone only if every step that changes something can be.
- An agent can start a function containing steps that cannot be undone. The question comes at [each of those steps](confirmation.md), with the exact input. An agent for a service is refused at the start, unless every such step is listed.
- Publishing a [change](change.md) can be undone, unless it gives access, loosens a policy or [authorizes work](../work/routine.md#authorized-versions) for a service.
- Undoing is an action too. It needs access and is recorded.

## What happens by default

This applies once [groups](group.md) allow the call.

| Caller | Read | Can be undone | Cannot be undone |
|---|---|---|---|
| Person, through the CLI or a standard [component](../app/component.md) | Goes ahead | Goes ahead, offers undo | Goes ahead. A component first says what will happen |
| [Agent](../agent/agent.md) for a person | Goes ahead | Goes ahead, shows a notice with undo | Asks for [confirmation](confirmation.md) |
| [App](../app/app.md) with custom code | Goes ahead | Goes ahead, shows a notice with undo | Asks for confirmation |
| Agent for a [service](service.md) | Goes ahead | Goes ahead, recorded | Refused, unless listed as [unattended](confirmation.md#working-unattended) |
| [Routine](../work/routine.md) | Goes ahead | Goes ahead, recorded | Goes ahead, because the work was authorized in advance. If AI output feeds the action, it needs [approval or an exemption](../work/function.md#ai-output-and-actions-that-cannot-be-undone) |

An action that [overlaps](../work/action-record.md#overlapping-actions) an earlier one always asks a person first, whoever the caller is.

A [policy](policy.md) can make any cell stricter. Only a person's [always allow](confirmation.md#always-allow) or an agent's `unattended` list can relax one.

## Who can call

A **principal** is whoever makes the call.

| Principal | Acts for | Gets access from |
|---|---|---|
| [Person](person.md) | Themselves | Their [groups](group.md) |
| [Service](service.md) | The workspace | Its groups |
| [Agent](../agent/agent.md) | A person or a service | Whoever it acts for, limited to the tools it declares |

Every call records its principal and, for an agent, whom it acted for.

Each sign-in belongs to a person, a service or one agent acting for someone, and the caller cannot change which. An agent given a person's own sign-in looks like that person, so outside agents get their own.

## Only a person

Some decisions exist to check on agents and automation, so an agent can never make them. This holds whoever it acts for, and through functions and child runs too. Confirmation, always allow and `unattended` do not change it.

- Deciding an [approval](approval.md) or answering a [confirmation](confirmation.md)
- Granting [always allow](confirmation.md#always-allow), or publishing an agent's `unattended` list
- Publishing [access rules](group.md#gaining-access), including policies and exemptions, requires a human workspace administrator
- [Authorizing](../work/routine.md#authorized-versions) what a service runs
- Sharing a [personal connection](../data/connection.md#personal-connections)
- Accepting a connector's [undo](../data/connector.md#undo), or [trusting](../data/connector.md#trusted-connectors) its code
- Granting a [direct credential exception](secret.md#direct-credential-exception) requires a human workspace administrator
- [Settling](../work/action-record.md#settling-the-unknown) an unknown action, or ending [recovery](workspace.md#restoring-a-backup)

An agent may prepare any of these and send the person a link.

A person decides from the trusted CLI without a browser. Bind fresh proof of presence to the exact decision; a future UI must do the same. A saved sign-in is not enough, because an agent on the same computer could use it. The server shows the exact consequences first. A challenge expires after 90 seconds and is valid once for that session, operation, input, key and displayed consequences. Check permissions again at submission.

Erasing data is different: an agent may do it with confirmation, asked every time. It cannot be always allowed or unattended.

## Rules

- Every capability is an operation. The CLI, API, MCP server, web UI and agents all call the same ones.
- An interface holds no rules of its own. A capability missing from the CLI is a bug.
- Every call goes through the same path: identify the [principal](#who-can-call), validate input, check access, apply [policy](policy.md), then execute and record together.
- A call may carry an effect limit, and nothing it starts can exceed it. Previews and app refreshes are limited to `read`. The terminal's `--effect-limit` flag sets the `Dipper-Effect-Limit` header: `read`, `write` or `external`, in increasing order. Limits only narrow existing authority.
- Record the release of an outside read before contacting its provider, then release database locks. Check the sign-in, access, target, revision and any source version again before disclosing the result. Record the decision and source evidence together under the same trace. Only explicitly delegatable reads can serve an agent. Recheck its grant or turn, including any stop or correction. Save a built-in tool answer in the disclosure transaction. A crash before it commits may repeat the read.
- Repeating a call with the same key never does the work twice. See [repeated calls](#repeated-calls).
- Operations return structured data. Errors have a stable code and say what to do next.
- Work that may take long starts a [run](../work/run.md) and returns its ID at once.
- Use `operation.search {query}` to find operations, then `operation.describe {name}` to read a schema. Agents see only operations in their current tool scope. These operations need to be in that scope too. Discovery gives no permission to invoke an operation on a particular target.
- An [outside agent](../../architecture/authentication.md#local-mcp-grant) can call tools over stateless HTTP at `/mcp`. A dot in the operation name becomes an underscore in the tool name. Use the operation arguments directly. Every mutation also needs `request_key` (1–128 letters, digits, underscores or hyphens). Reuse the key across retries. A JSON-RPC ID identifies a transport message, not a business request. A different key starts a separate request subject to the same checks.

## Simulation

Simulation is a mode of the normal execution path, not a new object. **Validate** checks the proposed input and permissions. **Preview** explains what would happen against current permitted data. A [test](../work/test.md) checks stated expectations under controlled conditions.

- **Inspect** any operation or function without running it. Show the declared effect, dependencies, known target, undo support and applicable decision requirements. Mark anything that depends on runtime values as unknown.
- **Dry run** executes permitted reads and captures intended changes instead of applying them. The same mode is available in apps, the CLI, API and agent tools. For example, `dipper run send_campaign --dry-run` can count eligible recipients without sending messages.
- **Custom preview** adds a [read-only calculation](../work/function.md#custom-preview) for domain-specific consequences. It cannot replace or hide the platform's account of intended effects.

For a single declared action, `run.preview` takes the same function name and input as `run.start`. Check both function and connector access. Name the action, input, account, required approval groups, effect and revision. Report delivery as unknown, not a prediction of success. The preview is a read: it opens no run or decision and never contacts the receiver.

### Dry-run safeguards

- Use the caller's current access, policies and [budgets](budget.md). Reuse [test isolation](../work/test.md#testing-without-acting) across child runs, code and connectors. Never write business records, dispatch events, deliver webhooks, create real decision requests or consume a live approval. Keep preview audit and usage records distinct from live effects.
- If isolation cannot be guaranteed, stop before that step. If a later step needs a result from a skipped write, stop that branch unless an explicit simulated response is supplied. Mark dependent results as simulated. Never invent a successful delivery.
- Report known effects, estimates and unknowns separately, with the inputs, source versions and time used. Read-only work can still cost money. Do not trigger paid model calls automatically; require explicit opt-in and report skipped work.
- A preview can accompany an [inbox](inbox.md) request but cannot authorize execution. Recheck the live target, data, eligibility, access and policies before acting. If the action or input differs from what was confirmed or approved, obtain a fresh decision.

### Acceptance scenario

Preview a campaign for 1,387 eligible recipients. Show the count, estimated cost and unknown delivery outcome. No discount codes are created and no email is sent. Without a simulated code, steps requiring a real code remain unresolved. After confirmation, change one recipient without changing the count. The new recipient list requires a fresh decision.

## Repeated calls

A `write` or `external` call can carry an idempotency key, so it is safe to retry after a lost answer.

- A key belongs to one caller, whoever it acts for, and one operation. Someone else using the same key gets their own call. A person's direct request, each built-in agent and each distinct outside grant have separate keys, even for the same person.
- The same key with different input is refused.
- If the first call is still going, a repeat reports that and starts nothing.
- A repeat returns what happened the first time. Any data in the answer is checked against the caller's access now, and left out if they have lost it.
- A repeated `read` simply reads again. Mutation receipts return acknowledgements and stable references; obtain the underlying data through a current, authorized read. Recheck access and policy before returning a receipt. Only prepare a fresh decision if there is no receipt: the first decision may itself have changed the reviewed version.
- For a change inside the workspace, the edit, its result, the key and the [audit event](audit-event.md) are saved together or not at all. A crash cannot leave an edit that nobody recorded.
- Work that spans two stores, such as publishing a [change](change.md), saves its intent first. After a crash, the platform checks what was finished and completes or cancels the rest.

## Not this

A [function](../work/function.md) is defined by a workspace. An operation ships with the platform.
