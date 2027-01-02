---
concept: function
area: work
status: draft
summary: "A reusable action defined in a workspace, made of one step or several."
---

# Function

A reusable action defined in a workspace, made of one step or several.

## Shape

```yaml
kind: function
name: flag_at_risk_customers
effect: external
input:
  type: object
  properties:
    limit: { type: integer, default: 100 }
steps:
  - id: score
    code: ./score.py
    uses: [record.update, dataset/customer_scores]
    with: { limit: "${{ input.limit }}" }
  - id: explain
    ai: ./explain.md
    needs: [score]
    with: { customers: "${{ steps.score.output }}" }
  - id: tag
    action: klaviyo.add_tag
    connection: klaviyo_main
    needs: [explain]
    with: { profiles: "${{ steps.explain.output }}" }
```

## Step types

| Type | Does |
|---|---|
| `code` | Runs code in a [sandbox](sandbox.md) |
| `input` | Waits for a person to supply [information](input.md), not permission |
| `ai` | Calls an AI model with a typed output |
| `action` | Calls a [connector](../data/connector.md) action |
| `emit` | Publishes a declared [event](event.md) for independent subscribers |
| `operation` | Calls a platform [operation](../kernel/operation.md) |
| `function` | Runs another function as a child run |

## Rules

- A function can declare [startup context, dataset reads and recent runs](../agent/agent.md#memory). These count as reads by the run, including for the rules on edited records below.
- Inputs and outputs are typed. They supply a [generated interface](../app/component.md#generated-interfaces) even without an app. A `code` step declares its `output` schema and runs inside the [sandbox](sandbox.md); output that does not match its schema fails the step (`invalid_step_output`) before any later action step runs. AI output that does not match its schema fails the step.
- A function declares its strongest [effect](../kernel/operation.md#effects). Validation rejects a declaration weaker than its steps, and the platform enforces it while running.
- A code step lists every `write` or `external` call it makes in `uses`. Others are refused, even if the person has access.
- A code step that contacts outside hosts directly lists them under `network`, and counts as an [`external` action with no undo](sandbox.md).
- Reads need no listing, only access. The run records what was read.
- A child run gets the stricter of its own limits and its parent's. Splitting work into child runs never widens what it can do.
- Steps run in the order set by `needs`. Independent steps may run at the same time.
- Every step is checked for access and [policy](../kernel/policy.md) as the run's principal. A function never grants extra access.
- Calling a function always creates a [run](run.md).

## Execution capacity

An optional cap limits how many runs of this function can execute concurrently across callers:

```yaml
concurrency:
  max_runs: 3
```

Additional runs [queue for capacity](run.md#execution-priority). Runs paused for a human decision release their execution slot and reacquire one before resuming. A cap can coexist with `exclusive`: having a free slot does not permit conflicting work on the same row.

## Exclusive resources

Different functions can conflict without being duplicates. For example, refunding, canceling and reshipping an order can each declare:

```yaml
concurrency:
  exclusive: [input.order]
```

- Each entry names a [row input](#row-inputs). The resource is the workspace, dataset and full row key, not the function or input name. Order 1043 need not wait for order 1042.
- Exclusivity is opt-in. Merely referencing a customer does not block other work on that customer. Only functions declaring the same resource coordinate. Outside systems must still enforce their own constraints.
- The kernel coordinates each write or outside action, including those in child runs. Acquire all required resources together or wait without holding any. Workspace code never manages locks. This does not make a multi-step function one atomic transaction.
- Never hold execution locks while waiting for a person. After acquiring access, [recheck permissions](run.md#resuming), the exact target, approvals and [eligibility](#eligibility) against current state. If a new decision is needed, release the locks first and repeat the checks on resumption.
- Record the outcome before allowing conflicting work to proceed. For [unresolved deliveries](action-record.md#one-at-a-time), a durable restriction replaces the execution lock. This is separate from limiting the number of simultaneous runs.

### Concurrency scenario

A refund waits for approval. A cancellation on the same order can proceed. If cancellation finishes first, the approved refund must recheck eligibility and stop if no longer valid. If the refund sends first and the server crashes before recording the answer, cancellation waits through restart until the outcome is known. Work on another order continues.

## Action cooldowns

A monitor can investigate every five minutes but send at most one update per incident each hour:

```yaml
- id: notify
  action: messaging.send
  connection: operations
  with:
    incident_id: "${{ input.incident_id }}"
    message: "${{ input.summary }}"
  cooldown:
    duration: 1h
    by: [incident_id]
    during: skip
```

- Apply the [shared cooldown rules](routine.md#cooldowns) to the step across runs, separately for each destination account. Other steps can still run.
- Reserve the key before sending. Start the window only when the [action record](action-record.md) confirms delivery, not on an attempt. A definite failure releases the reservation. An unknown outcome holds it until settled; never suppress the review request.
- A suppressed step reports that it was skipped, not a successful delivery. With `latest`, the retained step waits until expiry; a superseded step reports that it was skipped. Canceling a waiting run withdraws its pending step. Before sending, recheck the exact input and all applicable safeguards.

## Emitting events

Declare the payload once and emit it from a step. A subscriber can be added without editing the producer.

```yaml
emits:
  customer_at_risk:
    version: 1
    schema:
      type: object
      required: [customer_id]
      properties:
        customer_id: { type: string }
steps:
  - id: notify
    emit: customer_at_risk
    with: { customer_id: "${{ input.customer_id }}" }
```

- Validate the payload before dispatch. Emitting is at least a write, never a read. Apply [effect limits](../kernel/operation.md#effects) to downstream work. Revalidate affected paths when subscriptions change. A subscriber cannot bypass restrictions on AI output, edited records or work started from a read-only surface.
- The emitting step finishes when the event is durably recorded. To wait for a result, call a child function instead.

## Row inputs

A function can take a reference to one [dataset row](../data/dataset.md#row-identity). For example, this is the input schema of `function/refund_order`:

```yaml
input:
  type: object
  required: [order, amount_cents, reason]
  properties:
    order: { ref: dataset/orders }
    amount_cents: { type: integer, minimum: 1 }
    reason: { type: string }
```

Selecting order 1042 supplies `order: { order_id: "1042" }`. The caller supplies the amount and reason. The reference is a key, not a copy of the row or permission to read it.

- At publication, resolve each `ref` to the dataset's full grain and derive a typed key schema. A grain change revalidates dependent functions. Ordinary scalar inputs such as `order_id: { type: string }` imply no relationship.
- At invocation, require exactly the grain columns with their declared types. Resolve the key to one visible row under the caller's access rules. Reject an ambiguous key; give the same response for a missing and an inaccessible row. Reading other columns requires the usual access.
- Record the bound key in the [run](run.md). Never silently substitute another key. Before acting on the row, including after a wait, recheck the reference and current access. If the target can no longer be verified, stop.

### Discovering functions

- Given a dataset and selected row, the platform finds published functions with a matching input. Return the function address, matching input name and remaining input schema. If two inputs refer to the same dataset, offer each binding separately rather than guessing.
- The CLI, API, apps and agents use the same discovery operation. Only show functions the caller can access, within the app's declared actions or agent's tool limits. Installing a [package](../kernel/package.md) can add a match without editing the dataset or granting existing apps new actions.
- Discovery is read-only. A match means the function accepts this row, not that a refund is currently possible or approved. Invocation still goes through all ordinary checks, including restrictions on [edited records](#edited-records-and-actions-that-cannot-be-undone).

### Acceptance scenario

Select order 1042 in a table and through the CLI with the same access and action limits. Both offer `refund_order` with the order filled in and ask for amount and reason. Neither starts a run. Start a refund, revoke access to the order while approval is pending, then approve. No refund is sent.

## Custom preview

A function can name a read-only function to estimate the impact of its proposed input:

```yaml
kind: function
name: update_product_prices
preview: function/preview_price_changes
```

At publication, check that the preview accepts the target's input, has a typed result and is limited to reads. Reject circular preview references. Run it under the same [simulation safeguards](../kernel/operation.md#dry-run-safeguards) as an ordinary dry run. For example, list old and proposed prices separately from projected margin changes. A preview explains consequences; eligibility decides whether the action is allowed by current business conditions.

## Eligibility

A function may declare an eligibility check that verifies current business conditions—either a built-in connector check (such as `shopify.refundable_balance` for `shopify.refund`) or, once general read-only functions exist, a read-only function. For example, a person may have permission to refund orders even when a particular order has no refundable balance.

```yaml
kind: function
name: refund_order
eligible_when: function/check_refund_eligibility
```

The check takes the target function's input. It must also accept the selected row alone if it offers a preview before the remaining fields are filled in. For example, the preview could return:

```yaml
eligible: true
constraints:
  maximum_amount_cents: 12000
```

With a proposed refund of 15000 cents, the same check returns:

```yaml
eligible: false
reason: The amount exceeds the remaining refundable balance.
```

- Publishing validates the input contract, the typed result (required boolean `eligible`, optional `reason` and `constraints`) and the `read` effect. Circular eligibility checks are refused.
- Apps, agents, the CLI and API can request the same preview. Run the check with the caller's access and limits. Return only reasons and constraints the caller may see. If required inputs are missing and the check cannot preview, ask for them rather than claiming eligibility.
- Constraints guide input, not enforcement. The check itself must reject invalid complete inputs. It never grants access, replaces confirmation, approval or overlap checks, or starts the target function.
- Check the full input at invocation and again immediately before each write or outside action on its behalf, including through child runs and after waits. Use the run's pinned check definition with current data and access. Never reuse a preview or earlier decision. If the check refuses, fails or returns an invalid result, stop before the effect.
- A check does not reserve a balance. The system making the change must enforce the limit when applying it. If an earlier attempt has an uncertain outcome, a new eligibility result cannot settle it.

### Eligibility scenario

An order has $120 remaining. A $110 refund passes the check and waits for approval. Another refund reduces the balance to $80. Approve the waiting refund. The platform checks again, sends nothing and explains why. The same rule applies to a direct CLI call with no preview.

## AI output and actions that cannot be undone

AI may have read text written by someone outside, such as a support ticket. If its output feeds an action that [cannot be undone](../kernel/operation.md#undo), a person must have a say. The function can be published only if one of these is true:

- A [policy](../kernel/policy.md) requires [approval](../kernel/approval.md) for that action every time.
- The step carries an exemption:

```yaml
- id: reply
  action: gmail.send_message
  connection: support_inbox
  needs: [draft]
  with: { body: "${{ steps.draft.output.body }}" }
  without_approval: { reason: Replies only confirm that we received the ticket }
```

- "Feeds" includes output that passes through other steps or child functions first.
- A policy that covers only some inputs, such as amounts over $100, is not enough alone. An exemption can accept the rest, and the policy still applies.
- Only a person who may take the action can publish an exemption. Agents may propose one.
- This is checked again when the step runs. If the policy has since been removed and there is no exemption, the step stops and says why.
- Functions with no `ai` step, or whose actions can all be undone, are unaffected.

## Edited records and actions that cannot be undone

Agents and custom app code can save [records](../data/editable-dataset.md) without asking, because a save can be undone. An email sent because of that save cannot. So when a function reads an editable dataset and takes an action that cannot be undone, its publisher chooses one:

- **Approval:** a policy requires [approval](../kernel/approval.md) for the action every time.
- **A person's mark:** the function acts only on records where a [`needs_person`](../data/editable-dataset.md#columns-that-need-a-person) column has a certain value, such as `status: ready`.
- **Accept it:** `without_approval` with a reason, as above.

```yaml
acts_on: { dataset: promotion_plans, where: { status: ready } }
```

- With `acts_on`, the platform selects the records and gives the function only those.
- This is asked once, when the function is published, and again only if its actions or datasets change.
- It also applies to datasets built from an editable one, using lineage.
- If a run turns out to have read such a dataset and no choice was made, the action stops and says why.
- It does not apply when a person starts the function themselves, or when the action is confirmed.

### Acting on one reviewed version

The terminal supports the person's mark with a declared test action. An administrator binds one editable dataset using `acts_on` as above. Its `where` names a single non-default choice on a protected column. Only the generated key may define overlap, so an edit cannot make a second action on the same record look unrelated. Each initial input must name a column of the same type: `string`, `integer` or `date`. A `{ type: date }` input takes the same [calendar days](../data/editable-dataset.md#dates) as a record and has no bounds. The receiver gets the exact `YYYY-MM-DD` text that was reviewed. An optional [input step](input.md#terminal-input) can add fields, never replace a column.

Use `run.preview` and `run.start` with `{"function":"announce","row":{"dataset":"plans","record":"UUID","version":4},"input":{}}`. Copy the key and version from `record.get`. Supply no values. The server checks the decision, projects the declared fields from the current version and validates them against the pinned function. The preview, review and run show the same record, version, reviewer and decision trace. Follow the trace to `record.history` and the run ID to `audit.list`. Agents can use the same tools. Confirmation is always required for an agent. Neither a standing grant nor a rerun can substitute for selection. App and routine bindings do not accept these functions yet.

- To start or preview, require `record.act`, `record.get` and `record.history` on the dataset, plus the ordinary function and connector grants. Policies on any required record permission close the path. The agent needs both read tools and permission to start that function. Viewing a run, inspecting a previous action, giving input, approving or settling it also needs full current access to the source and its history. Losing a single column withholds that evidence.
- Without the required mark on the current version, `run.preview` and `run.start` refuse with `blocked`. The message gives the next step: review the latest record with `record.get`, then have the required person decide with `record.decide`. It never includes record values or the required mark. Callers without the access above do not get this guidance.
- The mark is mandatory even when a person starts or confirms. It never overrides another approval rule. Recheck the current version when collecting information, deciding and reserving each delivery. A save that changes the record wakes any pending waits. Changing it back and making a new decision still leaves the old run stale. Repeating a successful operation with the same key can recover its receipt after a later edit, subject to current permissions.
- The sending reservation and an edit take the same dataset lock. If an edit wins, no send is authorized on that version. If the reservation wins, editing cannot retract a request already released. A lost reply followed by a change must go to review, not be sent again. Unrelated publications do not discard the pinned work.

Run `pnpm demo:plans` for a fresh [workspace](../../../test/support/plans.ts) and loopback receiver. This path does not accept arbitrary SQL, bulk selections, derived datasets or a waiver of the mark.

## Open questions

- How much branching and looping belongs in YAML before code should take over?
