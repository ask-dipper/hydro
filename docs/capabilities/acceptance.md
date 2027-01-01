# Acceptance evidence

[Capability index](README.md) · [Core scenarios](../architecture/core-tests.md) · [Pressure scenarios](../architecture/pressure-test-follow-up.md) · [Test strategy](../TESTING.md)

Read the original **Pass** clauses for the full test. This register answers a narrower question: what evidence can we point to now? **Regression** means direct automated coverage for the named path, **partial** means a related check with material steps missing, and **open** means no matching end-to-end proof located. None certifies a production deployment. Fixture tests count effects at a test receiver. A standalone script is separate from `pnpm test`.

## Core scenarios

| Case | Evidence | Remaining boundary |
| --- | --- | --- |
| 1. Service version | Partial: [routine pins](../../test/routine.test.ts) | Repeat with nested and code-only edits. Show the pending update while the authorized version keeps running. |
| 2. Read-only app | Partial: [turn limits](../../test/turn-access.test.ts) | Verify zero effects from every route including custom app code (BI apps live in Dipper). |
| 3. Resume after changes | Regression: [resume matrix](../../test/resume.test.ts) | Recheck new dependencies and providers as they become supported. |
| 4. Guidance lost | Regression: [retry and disclosure](../../test/context.test.ts), [blocked command](../../packages/kernel/test/context.test.ts) | Applies to terminal guidance and the test action. |
| 5. Interrupted send | Regression: [safe and uncertain sends](../../test/crash.test.ts) and [settlement](../../test/settlement.test.ts) | Real providers need their own retry and evidence contracts. |
| 5b. Duplicate business intent | Regression: [concurrent approvals](../../test/overlap.test.ts), [service](../../test/routine.test.ts), [standing grant](../../test/allowance.test.ts) | Verify the overlap key for each new action. |
| 6. Crash during publish | Partial: [local atomicity](../../test/build-recovery.test.ts) | Observe the warehouse checkpoint and exactly one triggered run after a restart. |
| 7. Old backfill finishes last | Regression: [version and day movement](../../packages/publication/test/publication.test.ts), [CLI build](../../test/build.test.ts) | Local publication only. Repeat through the warehouse. |
| 8. Partial restriction | Partial: [publication guard](../../test/publication-guards.test.ts) | Semantic/BI queries moved to Dipper; verify Hydro restriction atomicity across operations. |
| 9. Wrong total | Moved to Dipper | Semantic/Cube join proofs moved to [Dipper](https://github.com/ask-dipper/dipper). |
| 10. Restricted history | Partial: [narrowed history](../../test/turn-access.test.ts) | Verify the renamed sensitive column warning on a copied dataset and inspect the next provider request. |
| 11. Misleading ticket | Partial: [deterministic model](../../test/conversation.test.ts) and [allowances](../../test/allowance.test.ts) | Also prove service-agent denial and publication constraints for arbitrary AI functions. |
| 12. Backup restore | Partial: [external recovery](../../test/quarantine.test.ts) | Demonstrate automatic quarantine after a managed restore. |

## Follow-ups

| Case | Evidence | Remaining boundary |
| --- | --- | --- |
| 13. Restore between sends | Partial: [quarantine](../../test/quarantine.test.ts), [offline comparison](../../scripts/restore-proof.ts) | Reconcile every store and pending trigger under managed restore. No independent fencing of undeclared copies. |
| 14. Self-granted authority | Regression: [mixed changes](../../test/changes.test.ts), [delegation](../../test/delegation.test.ts), [last admin race](../../test/people.test.ts) | Separately rehearse emergency replacement on the target installation. |
| 15. Agent decides | Partial: [agent refusal](../../test/conversation.test.ts), [caller identity](../../test/delegation.test.ts) | Repeat through nested runs and all newly introduced authority-changing operations. |
| 16. Unresolved amount | Partial: [exact preview](../../test/dispatch.test.ts), [standing scope](../../test/allowance.test.ts) | Resolve multiple dynamic actions and changed stores before a scheduled firing. |
| 17. Undeclared send | Partial: [redirected read](../../test/connection.test.ts), [write binding](../../test/dispatch.test.ts) | Rejecting arbitrary code is not evidence of confinement once it runs. |
| 18. Hidden pipeline details | Partial: [build revocation](../../test/build-access.test.ts) | Exercise privileged failures and logs including restricted inputs, counts and diagnostics on a real runner. |
| 19. In-flight retry | Regression: [crash matrix](../../test/crash.test.ts), [overlap](../../test/overlap.test.ts) | Rehearse retry-key expiration for each outside provider. |
| 20. Replay after revocation | Regression: [durable receipt](../../packages/kernel/test/operation.test.ts), [scoped key](../../test/delegation.test.ts) | Extend to each additional result type and its disclosure policy. |
| 21. Combined grain | Partial: [complete versions](../../packages/publication/test/publication.test.ts) | Race disjoint warehouse partitions that jointly duplicate a key. At most one can win. |
| 22. Missing row at cutoff | Moved to Dipper | Bulk raw ingestion moved to [Dipper](https://github.com/ask-dipper/dipper). |
| 23. Incompatible producer | Partial: [publication contract](../../packages/publication/test/publication.test.ts) | Race an old producer against a changed definition. Never serve old calculations under the new label. |
| 24. Join fan-out | Moved to Dipper | Semantic/Cube join fan-out checks moved to [Dipper](https://github.com/ask-dipper/dipper). |
| 25. Merge changes decision | Regression: [edited mark](../../test/plans.test.ts) and [concurrent edits](../../test/records.test.ts) | Pending approval of an edit itself remains outside the supported flow. |
| 26. Timer writes | Open: [current rule](../architecture/pressure-test-follow-up.md#answered-so-far) differs from the proposed gesture requirement | Resolve the autosave contract before browser work. A mark on an irreversible action is not proof of a click on a save. |
| 27. Narrow mid-turn | Partial: [live turn and replay](../../test/turn-access.test.ts) | Exercise shared page versions and sharing withdrawal once supported. |
| 28. Guidance grants authority | Regression: [mixed access](../../test/context.test.ts), [agent decisions](../../test/conversation.test.ts), [standing permission](../../packages/kernel/test/context.test.ts) | Repeat on every added context delivery surface. |
| 29. Event loop | Open | Two subscribers, duplicate event, direct and indirect cycles, crash before enqueue. Count one decision per subscriber and bound follow-on work. |

## Stack proofs

The [seven architecture gates](../architecture/tool-stack.md#prove-first) require combined evidence. Do not mark them passed by adding up the rows above.

| Gate | Strongest evidence | Missing integrated proof |
| --- | --- | --- |
| 1. Agent turn | [Turn recovery](../../test/turn-recovery.test.ts) and [two-provider boundary](../../ROADMAP.md#give-the-built-in-and-external-agents-the-same-operation) | Record which trials used scripted streams. Do not infer live provider parity. |
| 2. Refund | [Receiver crash tests](../../test/crash.test.ts) | Close open cases above, including restore and the interaction contract, across an upgrade. |
| 3. Publish | [Local commit](../../test/build-recovery.test.ts) | Serve the last good warehouse version while the next build fails (dbt/Cube live in Dipper). |
| 4. Metric access | Moved to Dipper | Semantic/BI metric access moved to [Dipper](https://github.com/ask-dipper/dipper). |
| 5. Runner isolation | [Dependency rules](../architecture/dependencies.md) | Open. Demonstrate a hostile workspace model cannot read undeclared inputs, change roles or write elsewhere. Static checks alone cannot pass. |
| 6. Backfill | [Day correction](../../packages/publication/test/publication.test.ts) | Run combined partition, checkpoint, compatibility and trigger cases through the supported runner. |
| 7. Records | [Planning demo](../../scripts/plans.ts) and [record copy tests](../../test/record-copy.test.ts) | Crash during server-managed copy and compare against live saves and withdrawals. |
