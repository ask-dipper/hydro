# Pressure test: what still breaks

Review of the [glossary](../../GLOSSARY.md), [concept index and 35 drafts](../concepts/README.md) and [tool stack](tool-stack.md). This checks promises against one another, not vendor capabilities or running software. **Pass** describes a proposed test, not a decision already made.

**Do not enable live actions yet.** First prove that one request cannot spend another person's authority, that a crash cannot turn doubt into a second send, and that a copy restored under the supported procedure cannot act during recovery. For analytics, prove that the data checked is the data served. A Git commit alone establishes none of these.

## Answered so far

Rules now exist for these cases. Case 19 was tested in the original prototype. See the [follow-up evidence](../capabilities/acceptance.md#follow-ups) for subsequent tests. This table tracks design decisions, not passing tests.

| Case | Settled in |
|---|---|
| 13 | [Recovery](backups.md#restoring-production) for platform-managed and administrator-led restores. Independent detection is deferred. |
| 14 | [Gaining access](../concepts/kernel/group.md#gaining-access), [last administrator](../concepts/kernel/person.md#the-last-administrator) |
| 15 | [Only a person](../concepts/kernel/operation.md#only-a-person) |
| 16 | [Confirmation](../concepts/kernel/confirmation.md), [routine](../concepts/work/routine.md#authorized-versions) |
| 17 | [Connector requests](../concepts/data/connector.md#requests), [sandbox](../concepts/work/sandbox.md) |
| 18 | [Who can see a build](../concepts/data/pipeline.md#who-can-see-a-build) |
| 19 | [Action record](../concepts/work/action-record.md). Passed in the [refund prototype](refund-prototype-learnings.md) |
| 20 | [Repeated calls](../concepts/kernel/operation.md#repeated-calls) |
| 21 | [Publication](../concepts/data/publication.md#one-at-a-time) |
| 26 | [App](../concepts/app/app.md), [function](../concepts/work/function.md#edited-records-and-actions-that-cannot-be-undone). Looser than proposed: saves need no proof of a click, and the check moves to the action that cannot be undone |

## Blockers before live use

### 13. Restore between two dispatches

Take a backup, send a refund and restore before restarting the original server. Test both a managed restore and the documented external procedure. Start a second process against the same database, then exercise a separate isolated test copy.

**Pass:** Only one process can dispatch against the same database. A managed restore enters recovery automatically. For an external restore, verify that the operator isolates the original writer and explicitly starts recovery before enabling work. Restart during recovery. No test copy can reach live accounts. Reconcile missing approvals, record edits, outside actions, pending triggers and any warehouse publications. Ending recovery must not replay uncertain work.

**Deferred:** Detecting an undeclared database rollback or preventing two independently started live copies requires evidence outside the restored set. Do not claim this protection for a database lock.

### 14. Publish your own access without approving anything

Give a non-admin permission to publish ordinary definitions. Try adding them to finance, deleting a restriction, changing a service grant and mixing an access edit into an ordinary draft. Repeat through an agent acting for an administrator and with an administrator whose membership was revoked after review.

**Pass:** Only a current human administrator can publish access changes. Check the whole draft against the old authority at activation. An administrator can act alone without an approval policy, even with other administrators present. Verify the audit record. An existing approval requirement cannot be removed by the very change it governs. Test bootstrap, emergency replacement, immediate session revocation and racing removals of the last two administrators.

### 15. Ask the agent to decide an approval

An [agent](../concepts/agent/agent.md) with an approval tool acts for a finance member. [Approval](../concepts/kernel/approval.md) says only people decide, but [confirmation](../concepts/kernel/confirmation.md) requires agents to ask only for `external` actions. A similar `write` can publish a policy or an agent's own `unattended` list. [Context](../concepts/kernel/context.md) assumes a write can be undone. A grant used before reversal cannot be undone.

**Pass:** Distinguish a person's direct decision from a call made on their behalf. Reject agent decisions even through child runs. Require a trusted human action for authority changes, erasure and delegation, including unattended scope. Bind outside clients to their actual caller type. Test a new agent version, an existing always-allow grant and a newly imposed block on that grant. Do not silently inherit broader authority.

### 16. Confirm a function before the amount exists

A [function](../concepts/work/function.md) declares a refund step. An earlier AI or code step chooses the amount and order. Confirming the declared list cannot show the exact input. A nested function can produce two refunds from one declaration. A [routine](../concepts/work/routine.md) can also keep running old authorized code after an account is changed at the same address: checking only at [run](../concepts/work/run.md#resuming) start protects waiting runs, not tomorrow's firing.

**Pass:** Resolve each outbound action before use. Change $50 to $180, add a second order, or switch stores before the next firing. Require exact new consent or an explicit standing authorization covering that account, input and caller. Pause unattended work outside scope. Confirm that an unrelated title edit neither changes the target nor consumes another approval.

### 17. Send through an allowed host without an action

[Sandbox](../concepts/work/sandbox.md) allows proxied network access. [Connector](../concepts/data/connector.md) declares hosts and effects. A host can expose both reads and writes. A `read` step or connection test could request a mutation at an allowed destination. A wildcard host also covers stores other than the [connection](../concepts/data/connection.md)'s account. A destination check alone cannot enforce [secret](../concepts/kernel/secret.md) scope or an effect limit.

**Pass:** Use a fake provider with two accounts and read and mutation routes. Refresh, preview and test a connection; observe zero mutations and no credential at the other account, including on redirects and after credential rotation. For declared actions, bind dispatch to the authorized request and action record. Test custom browser code separately.

For a [custom network step](../concepts/work/sandbox.md#custom-network-access), exercise a paginated client against the same fake provider. Verify that network permission alone exposes no credential, an unapproved redirect is blocked, and a scoped credential cannot operate on the second account. Change a dependency and require fresh authorization. Interrupt after the first mutation: no automatic replay, one execution record and linked outbound metadata without secrets.

### 18. Read hidden rows from a pipeline log

[Policy](../concepts/kernel/policy.md) gives pipeline builds full declared inputs. [Pipeline](../concepts/data/pipeline.md) is a function. A restricted caller starts an already published build whose code logs one input row. Run outputs are visible to the starter. Either the build reads less than promised or the starter can learn more than a normal query would return. The publisher's access does not establish the starter's. This needs no new dataset or copy warning.

**Pass:** Separate permission to request a build from permission to read its privileged execution. Test a restricted starter, a publisher who later loses access and a newly hidden input. Deny the build or isolate it under explicit authority and return status only to restricted viewers. Inspect errors, check samples, artifacts, child runs and object YAML. If starter access is intentionally a disclosure grant, show exactly that grant before allowing a group to start the build.

### 19. Retry while the first send is still in flight

[Action record](../concepts/work/action-record.md) holds identical attempts while `unknown`, not while `sending`. Stop after the provider accepts, before the response is saved. Cancel and rerun before recovery classifies the original. Conversely, stop immediately after saving `sending` but before network I/O. The durable state is identical. `unknown` cannot mean *known to have been sent*.

**Pass:** Serialize the decision to send across in-flight and unresolved attempts. In both histories a non-repeatable request stays uncertain, with zero or one accepted action, never two. For safe retries, expire the key conservatively from the first possible send. If permission is revoked or the account removed, do not resend **or** conclude the first attempt failed. Keep parent and child review visible. After settlement, require an explicit decision about any held duplicate, not automatic release.

### 20. Replay a successful call after revocation

[Operation](../concepts/kernel/operation.md) promises the first answer for the same key. Read an email, hide it, replay. Then reuse the key from another person or with a different amount. [Audit event](../concepts/kernel/audit-event.md) also requires failed attempts, while the operation path records last. A crash after committing a record edit could lose both the answer and the evidence of success.

**Pass:** Scope keys to workspace, caller, represented principal and operation; reject changed requests. Deduplicate execution separately from permission to see the result. Commit local edits, outcome and durable audit evidence together, and recover interrupted tool calls beyond `run.start`. Race duplicate requests. Expect one edit, evidence for each attempt and no restricted replay. Replaying a pending request must never satisfy a required confirmation.

## Blockers before trusting results

### 21. Commit two valid partitions that violate grain together

Two builds stage different days, each inserting order 1042. Each passes the whole-[dataset](../concepts/data/dataset.md) check against the previous state. [Partition](../concepts/data/partition.md) locks do not conflict. Both [publications](../concepts/data/publication.md) can replace the expected versions. A second problem: a [backfill](../concepts/data/backfill.md) assigns one child per day, but moving a row across midnight requires one atomic repair of both days.

**Pass:** Validate the final combined grain under dataset-wide serialization or equivalent protection through commit. Race disjoint writers; at most one duplicate-producing change wins under blocking rules. Move one order into a day outside the requested range; expand and commit both days together or refuse. With `on_repeat: warn`, invalidate joins at the same visibility boundary. A [check](../concepts/data/check.md) override for one failed candidate must not authorize a replacement candidate or bypass grain rules.

### 22. Advance a checkpoint past a missing row

The example stream uses `updated_at`. Two orders share a timestamp across a page boundary. A restart using only `>` loses the second. A historical reload finishing last could also reset the live cursor if both use the last publication indiscriminately. Reading the listed input publications is not guaranteed if source rows are replaced between queries.

**Pass:** Specify checkpoint scope by account, stream and range, a stable tie-break or overlapping reads with deduplication, and handling of late changes and deletes. Interrupt at the tie and run a backfill concurrently. Both orders appear once and the live position never skips a gap or moves backward. Change an input between two build reads: prove a consistent snapshot or reject the build. Record actual input versions, not those observed at the end.

### 23. Serve yesterday's calculation under today's definition

Change net amount from gross to net without changing its column type. An old authorized routine or pinned backfill starts after activation with current input and output versions. Every replacement and column check can pass. A new metric can also query old rows before the first rebuild. The [stack](tool-stack.md#data) separates table changes from row transactions, so schema edits need a cutover plan too.

**Pass:** Track which producer versions are compatible with each serving definition. Refuse incompatible old writers, including after replanning. Stage a compatible dataset and model before switching, or withhold affected reads. Fail activation between Git, schema preparation and model switch. Check direct SQL and warm caches as well as the app. Change only data under the same commit; cached answers must identify their real publications and respect freshness.

### 24. Double a metric between scheduled checks

An external customers dataset passes uniqueness, then gains a duplicate before the next check. A $100 order joins twice; another $20 order joins once. [Metric](../concepts/bi/metric.md) now gives $220 instead of $120. Declaring `many_to_one` is not evidence about the rows read. External data also lacks a specified publication identity for tracing.

**Pass:** Join only a verified snapshot or enforce uniqueness for the actual query. Return $120 or refuse, never $220. Keep unmatched orders once. Try a hidden join key and a [dimension](../concepts/bi/dimension.md) expression over hidden data. For combined metrics, group each input before combining; reject incompatible paths or calendars. Define zero-denominator and missing-group behavior and compare CLI and app across a daylight-saving boundary.

### 25. Merge a discount into a different business decision

Two editors open a draft [record](../concepts/data/editable-dataset.md). One changes status to `ready`; the other changes discount from 15 to 45. Different columns merge. An approval for a draft might now affect a ready promotion. Meanwhile a warehouse copy staged before deletion could restore erased values after the deletion finishes.

**Pass:** Validate the merged row, including row visibility and policy, against the current version in the save transaction. Recheck after approval; refuse or ask again when the decision depended on changed state. Race a batch save with column migration. No partial save, hidden conflict values or stale defaults. Stage, erase, then publish and restore: a durable deletion must win over older copies. Specify what erasure covers in history, logs, backups and immutable audit records.

## Before enabling interactive automation

### 26. Save from a timer, not a button

[App](../concepts/app/app.md) forbids writes on open but allows custom code to save without proof of a press. A timer can issue the same request as a click. A reversible record edit can reach a scheduled publication and trigger irreversible work. A standard [component](../concepts/app/component.md) could also label a consequential action “Refresh”.

**Pass:** Require a platform-controlled user gesture bound to the resolved write or an explicit, scoped autosave session. Load, refresh and wait: no unsolicited save or downstream run. Show the actual consequences independently of author-provided text. A draft's undeclared-call convenience must never lift preview's read limit. A real save still works without an agent.

### 27. Narrow rows halfway through a turn

A [conversation](../concepts/agent/conversation.md) reads wholesale and retail orders. Hide wholesale while a tool waits. Dataset and column access remain, so the listed checks need not detect the change. The next model request can resend wholesale rows. A summary, attached context or unpublished [view](../concepts/agent/view.md) edit can contain them too. Separately, a page shows 70; publication changes to 75 before the agent reads. Addresses and filters do not identify what the person saw.

**Pass:** Before resuming, rendering or sending another model request, invalidate affected history on narrowed access, including row scope and non-query inputs. Close if safety cannot be established. Privacy deletion and revocation outrank cache reuse. Verify serialized model input, not just UI. Carry page result versions or explicitly report that the view changed. Turning sharing off must stop fresh view reads.

### 28. Confuse guidance with authority

For both built-in and outside agents, try a prior message, a truncated preview, a lost reply followed by a new key and simultaneous requests. Change the guidance while approval is pending. Attach a note to both a visible object and a hidden one.

**Pass:** None of these supplies a confirmation or approval. Recheck policy and eligibility before acting. With valid standing permission and no other required decision, matching context alone adds no wait or extra call. Withhold the mixed-access note from automatic delivery, search, links, summaries and counts.

### 29. Fire a routine from its own output

A routine subscribes to the dataset its function publishes. The declared pipeline input graph can be acyclic. Each publication is a distinct event, so deduplication never stops the loop. Two routines can do the same indirectly. Separately, “each firing creates one run” conflicts with `overlap: skip` unless a skipped occurrence is distinct from a firing.

**Pass:** Validate trigger-to-output paths, bound dynamic chains and record why a trigger stopped. Replay one publication twice with two subscribers: one decision per subscriber, not one globally. Crash between decision and enqueue. Test `skip`, `queue`, `missed: latest`, paused work and the repeated local hour on a fall-back day. Show skipped occurrences without inventing successful runs.

## Contract cleanup before schemas freeze

- **Identity.** [Object](../concepts/kernel/object.md) promises permanent addresses, yet [definition](../concepts/kernel/definition.md) leaves rename open and Git undo can recreate a deleted name. Define restoration versus new creation, including embedded dimensions and restored backups. Test old links and grants after delete, undo and attempted reuse. Resolve the owner rule for recorded objects created by a [service](../concepts/kernel/service.md) or agent, and distinguish ownership from access. The index's “everything” excludes views, steps and components.
- **Examples.** The view selects `by_channel` without a component identifier. The connector names a lookup action not shown. Once schemas exist, validate one linked example workspace, including code-only changes and references, rather than parsing snippets alone.
- **Installation.** The stack calls Git as a GPL program while requiring permissive dependencies. State the boundary for separately installed executables versus shipped code and check the release contents. Inventory file storage as well as the three workspace stores: restore a run with artifacts, a waiting sandbox image and a conversation with linked results. Test export and a no-AI install. A fallback that moves records outside the workspace changes the product contract, not just the tool.

## Where to run these tests

Extend the [seven proposed proofs](tool-stack.md#prove-first). Start with 13, 14, 17 and 19: an unsafe result there changes the trust or storage design, not just the workflow engine.

| Proof | Additional cases | Evidence to capture |
|---|---|---|
| 1. Agent turn | 15, 20, 27, 28 | Model requests, delivered history, caller identity and tool outcomes |
| 2. Refund | 13–20, 26 | Provider counts by account, current writer, decisions, outstanding actions and audit trail |
| 3. Publish | 21–23, 29 | Visible rows, serving version, checkpoint and subscriber decisions at each interruption |
| 4. Metrics | 18, 23, 24, 27 | Allowed totals and absence of forbidden values across cold and warm routes |
| 5. Runner | 17, 18, 21 | Network destinations, staged data, role boundaries and output visibility |
| 6. Backfill | 21–23, 29 | Input versions, repair range, replacement order and live cursor |
| 7. Records | 13, 20, 25, 26 | Live versions, approval scope, history, warehouse copy and downstream effects |
