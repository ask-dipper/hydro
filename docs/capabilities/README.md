# Hydro capability audit

**Baseline: 2026-12-31.** The strongest end-to-end evidence is for a small set of headless journeys: a reviewed action and a collaborative plan. There is no production sign-off for any area. Do not infer the safety of the combined system from a successful demonstration of one part.

[Vision](../vision.md) defines the outcomes. [Concepts](../concepts/README.md) define intended behavior. This inventory connects them to implementation, evidence and remaining acceptance tests. The [roadmap](../../ROADMAP.md) sets priority. See the [case register](acceptance.md) for all core and follow-up scenarios, including 5b, and the seven stack proofs.

## Can a team build its own tool?

The [support lead in the vision](../vision.md#from-a-question-to-a-working-tool) wants to investigate rising refunds, schedule a check and turn the analysis into an approval workflow. Today a team can demonstrate **parts** of that story. Hydro can take the refund from request to approval, but the receiver is a test service. The analysis and daily check belong in Dipper, which cannot call Hydro yet.

| Product promise | Working example | What would change the verdict |
| --- | --- | --- |
| Build once, use anywhere | One [governed action](execution.md) works from the CLI, the API and [delegated MCP tools](agents.md). | Create the refund analysis in a workspace. Use the same restricted answer and action from CLI, API and MCP. |
| Ordinary path and escape hatch | [Typed records and review](records.md) work without a warehouse. | Add one custom step without granting access to unrelated data, credentials or network destinations. See [runner isolation](acceptance.md#stack-proofs). |
| Remember what matters | [Published guidance](context.md) accompanies a pending decision. | A person corrects the refund definition. After review the next scheduled analysis uses that correction and explains why, without widening permissions. |
| Keep work running | [Interrupted sends](execution.md) recover in local tests. The daily check moved to Dipper. | Delay a source update, restart, catch up once and deliver one authorized alert. Restore and reconcile it without repeating the action. |
| Business ownership | [Reviewed workspace changes](workspaces.md) keep business code separate. | Have a second team build and recover a different workflow on a clean host. Record elapsed time, new services and platform changes. Aim for zero platform edits. |

## Where the evidence stops

Counts are rows by highest evidenced level. Open an area to see its spec links, limits, next acceptance checks, production bar and verification commands. A row is a testable slice, not a unit of effort. Some slices appear under multiple lenses. Do not sum these into a completion percentage or compare areas by row count.

| Area | 0 | 1 | 2 | 3 | 4 | 5 | ? | Decision or next proof |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [Agents](agents.md) | 2 | 9 | 1 | 7 | 5 | 0 | 0 | Short corrections survive replay. Long sessions and evaluations remain open. |
| [Routines](routines.md) | 2 | 12 | 1 | 4 | 0 | 0 | 0 | Manual service routines work. BI scheduled comparisons moved to Dipper. |
| [Context and learning](context.md) | 1 | 10 | 0 | 8 | 0 | 0 | 1 | Function guidance is tested. Close the correction-to-reviewed-knowledge loop. |
| [Records and inbox](records.md) | 0 | 4 | 0 | 3 | 6 | 0 | 0 | A reviewed plan reaches a test receiver. Live erasure and automatic sync remain open. |
| [Governance](governance.md) | 1 | 7 | 0 | 12 | 10 | 0 | 0 | Group patterns/`can_undo`, conditional policies (including MCP `caller: agent`), approvals, drift-checked undo and cumulative budgets work on Shopify. |
| [Execution](execution.md) | 1 | 3 | 0 | 7 | 9 | 0 | 0 | Live Shopify actions, external overlap, eligibility, undo, plus sandboxed two-step `[code, action]` runs work end to end. General DAGs and production gVisor host remain open. |
| [Data and publication](data.md) | 0 | 5 | 0 | 11 | 0 | 0 | 0 | Connect local publication guarantees to the warehouse and reconcile after interruption. |
| [Analytics](analytics.md) | 0 | 5 | 0 | 0 | 0 | 0 | 0 | Semantic modeling (Cube), dbt, and BI metrics moved to Dipper. |
| [Integrations](integrations.md) | 0 | 9 | 0 | 3 | 4 | 0 | 0 | Bulk raw ELT loaders moved to Dipper; Hydro keeps operational connectors. |
| [Apps](apps.md) | 0 | 9 | 0 | 0 | 0 | 0 | 0 | Visual BI and custom analytics apps moved to Dipper; Hydro stays headless. |
| [Workspaces](workspaces.md) | 2 | 9 | 0 | 6 | 4 | 0 | 0 | Workspace changes work. Resolve address reuse and operational package upgrades. |
| [Operations](operations.md) | 0 | 9 | 2 | 4 | 5 | 0 | 0 | Rehearse managed recovery, upgrades and sustained load on a clean supported host. |

## Evidence scale

| Level | Meaning | Minimum evidence |
| --- | --- | --- |
| 0 | Unspecified | A decision is missing. Record the question and an observable example. This is not automatically a product commitment. |
| 1 | Specified | A draft describes the outcome. No working implementation for this scope established. A test proving refusal does not prove the refused feature. |
| 2 | Implemented | An identifiable path exists. A passing test of the claimed behavior has not been established. |
| 3 | Verified | Automated assertions pass for this scope. State the fixture, mock or adapter boundary. |
| 4 | Integrated | A real entry point or operator workflow has exercised the scoped behavior end to end, with recorded outcomes. A local CLI, a test receiver and a production provider prove different things. Name the boundary. |
| 5 | Production-ready | The scoped workflow meets the production bar below and on its area page, with operating evidence for the target release and environment. |
| ? | Unresolved | Evidence conflicts or is insufficient to assign a level. Investigate before relying on it. |

A broad capability can have a verified subset and an unbuilt general form. For example, scheduling one comparison is integrated. Triggering arbitrary work on dataset changes is not. A passing synthetic scenario never establishes live provider compatibility. The inventory covers every current concept, not every possible future requirement or every clause of a draft.

## What counts as complete

For a release, explicitly name the supported workflows, surfaces, scale, providers and exclusions. Resolve open design choices for that scope. Label proposed thresholds until adopted. Treat an area as ready only when **every in-scope row** meets level 5, its production bar and applicable cross-cutting gates. A missing mandatory control blocks release even if all other rows pass. Keep deferred scope visible, including visual interfaces under the [headless-first rule](../PRODUCT.md).

1. **Correctness:** run the documented user journey and a plausible failure through every supported entry point. Check independent outcomes, versions, freshness and downstream effects. Demonstrate a second workspace without platform edits.
2. **Authority:** test restrictions, revocation, approvals, audit and leakage across results, errors, tools, logs and cached copies. Apply [security](../SECURITY.md) and [safety testing](../TESTING.md), including targeted sabotage.
3. **Continuity:** interrupt work before and after commit, replay and recover. Reconcile outside effects. Demonstrate [recovery targets](../architecture/backups.md#recovery-profiles), upgrades and rollback on the supported installation.
4. **Operation:** measure the agreed workload against latency, resource and spending limits. Verify monitoring, alert ownership, safe degradation and the operator procedure. An unmeasured target is open.
5. **Release evidence:** record date, exact revision, configuration without secrets, workload, command or report, observed outcomes and unresolved risks. An unrelated green test or old demo is not release evidence. Recheck after relevant changes.

## Verification

The table below is the original 2026-12-31 baseline. Ingestion, commerce models and `packages/metrics` have since moved to Dipper, so `check:raw`, `check:models`, the two `packages/metrics` proofs and `demo:analysis` no longer run here. Four rows that relied on removed demos are now level 3. Each area page lists the commands that work today.

This review used the local `feat/headless` working tree at `af7bf5e` **plus uncommitted changes**, including the commerce starter. The commit alone does not reproduce that tree. The reviewed implementation snapshot is Git tree `9929a7915063e7c6029bcd12e01616df32d4f735` (local reference, not a published release). Independent area reviews were reconciled against source, tests and [recorded journeys](../../ROADMAP.md#completed). No live credentials or business data were required for this audit.

| Command run for the baseline | Observed | Does not prove |
| --- | --- | --- |
| `pnpm test` | 551 passed, none skipped, before adding the matrix check. About 175 seconds under concurrent work. | A pass within the separate 100-second check budget. |
| `pnpm check:raw` | 385 ingestion tests passed, Ruff checks passed. | Live provider behavior. |
| `pnpm check:models` | dbt parse, layer checks and five layer regressions passed. | Warehouse execution. |
| `node packages/metrics/test/prove-joins.ts` | 14 checks passed with disposable Postgres and Cube. | General server joins or production access control. |
| `node packages/metrics/test/prove-commerce.ts` | Installed dbt and edited Cube source passed the synthetic proof including denied contact reads. | Governed deployment or reconciliation against a live store. |

`pnpm check` failed at the 100-second test budget. Packages, formatting, docs, lint and types passed. The two flagged files (`test/recovery.test.ts` and `packages/durable/test/durable.test.ts`) passed 21/21 in isolation. The matrix test passed and rejected both a missing concept and a stale count in isolated copies. The full gate remains red.

A separate reviewer also ran `pnpm demo:analysis` successfully with synthetic data. Other demo and provider results refer to previously recorded runs, not fresh live checks. See [engineering](../architecture/engineering.md#fast-checks) for the independent CI budget.

## Maintaining this audit

Change the affected rows with their spec and code. Split rows when the evidence covers only part of the promise. Cite the implementation, the test or recorded run, what it actually demonstrated and a falsifiable next check. Downgrade stale claims or mark them unresolved. Update [case evidence](acceptance.md) and the [roadmap](../../ROADMAP.md#keeping-this-current) when the blocker changes. Run `node --test test/tooling/capabilities.test.ts` to check counts and concept coverage, and `node scripts/docs.ts` for links. These checks cannot grade evidence quality.
