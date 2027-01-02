# Execution capabilities

Hydro can carry one declared test action through preview, input, approval, a crash and settlement without hiding doubt. It cannot yet run workspace code, multi-step functions or a real provider write.

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Single-action run](../concepts/work/run.md#single-action-runs) | 4 | [Requests](../../packages/work/src/requests.ts) and [advance](../../packages/work/src/advance.ts). `pnpm demo` killed the server while an approval waited, then counted one $50 refund. [Shopify action tests](../../test/shopify-action.test.ts) and live dev-store runs executed both `shopify.add_tag` and `shopify.refund` (with Shopify `@idempotent(key)`), reading back exact tags and refund totals from Shopify. | Verify crash-and-retry recovery against a live provider's idempotency window, including key expiry. |
| [Cancel and rerun](../concepts/work/run.md#rules) | 3 | [Crash tests](../../test/crash.test.ts) cancel and rerun during a send through the CLI. The new run is linked and held by the original. A prompted or record-bound run [refuses rerun](../../packages/work/src/requests.ts). | Cancel a parent with two active child runs, one uncertain. The parent must stay in `needs_review`. Child runs do not exist yet. |
| [Recheck authority on resume](../concepts/work/run.md#resuming) | 3 | [Authority check](../../packages/work/src/action-authority.ts). Tests change the [requester, group or connection](../../test/resume.test.ts) and [remove then restore access](../../test/approver-membership.test.ts) before a send. Covers declared actions and builds only. | Repeat the matrix between two steps of one function, including a changed eligibility result. |
| [Wait from the terminal](../concepts/work/run.md#waiting-from-the-terminal) | 3 | [CLI wait](../../packages/cli/src/wait.ts) with [timeouts, held runs, lost replies and Ctrl+C](../../packages/cli/test/wait.test.ts). The [input test](../../test/input.test.ts) uses it against a real server. | None for the current single-action scope. Extend with queue reason and elapsed wait once capacity limits exist. |
| [Run steps, logs and cost](../concepts/work/run.md#rules) | 3 | `run.show` exposes intent, decisions, state, attempts and durable `code_step` outputs/duration/limits to permitted readers while refusing restricted readers. Verified in [code-step](../../test/code-step.test.ts) and [history](../../test/history.test.ts) tests. Does not yet expose step logs or run cost. | Add step log capture and total run cost to `run.show` with the same reader restrictions. |
| [Run log retention](../concepts/work/run.md#open-questions) | 0 | The spec leaves the duration open. No limit is chosen for step outputs either. | Decide durations and what erasure removes. Then show expired data is gone while the audit trail remains. |
| [Concurrency caps and priority](../concepts/work/run.md#execution-priority) | 1 | No cap, class or fair queue found in `packages/*/src`. The [function schema](../../packages/work/src/definition.ts) has no `concurrency` field. | With `max_runs: 3`, start ten runs: never more than three active. Run the [load scenario](../concepts/work/run.md#load-scenario) and show each wait reason. |
| [Function with one declared action](../concepts/work/function.md#shape) | 4 | Typed [definitions](../../packages/work/src/definition.ts) allow `test.*` actions, `shopify.add_tag` and `shopify.refund`, optionally after one input step. `pnpm demo`, [Shopify action tests](../../test/shopify-action.test.ts) and live Shopify dev-store runs previewed and executed them. [Validation](../../packages/work/test/preview.test.ts) refuses weaker effects. | Add a second outside provider beyond Shopify without platform-core changes. |
| [Multi-step and child functions](../concepts/work/function.md#step-types) | 3 | Two-step `[code, action]` and `[input, action]` functions run in `@hydro/sandbox` ([advance](../../packages/work/src/advance.ts)), validate typed `output` schemas, recheck policy on the merged payload, and survive server crashes between steps without re-running step 1 ([code-step tests](../../test/code-step.test.ts)). General `needs` graphs, `ai`, `emit`, `operation` and child `function` steps are not yet accepted. | Run three dependent steps and child functions, kill after each and count each effect once; enforce child effect limits. |
| [Exclusive resources](../concepts/work/function.md#exclusive-resources) | 1 | Same-action [overlap holds](../../packages/work/src/advance.ts) exist, but no shared key across different actions. | Run the [refund and cancellation scenario](../concepts/work/function.md#concurrency-scenario) across a restart. |
| [Eligibility and custom preview](../concepts/work/function.md#eligibility) | 4 | [Definitions](../../packages/work/src/definition.ts), [Shopify preflight](../../packages/server/src/connectors.ts) and [advance](../../packages/work/src/advance.ts) enforce `eligible_when: shopify.refundable_balance` both at invocation and immediately before sending after approval. Verified in [Shopify action tests](../../test/shopify-action.test.ts) (`$120` → `$80` while `$110` waits stops with zero sends and exact explanation) and live on Shopify dev-store order `#1004` (`$70` → `$40` while `$60` waited). | Support general read-only `eligible_when` and custom `preview` functions once multi-step functions exist. |
| [Act on one reviewed record version](../concepts/work/function.md#acting-on-one-reviewed-version) | 4 | [Record source](../../packages/work/src/record-source.ts) pins the version. `pnpm demo:plans` delivered the reviewed version after a restart. [Plan tests](../../test/plans.test.ts) stop change-back and hidden columns. | Apply the same rule to a dataset derived from an editable one, using lineage. |
| [Terminal input](../concepts/work/input.md#terminal-input) | 4 | [Input step](../../packages/work/src/input.ts). `pnpm demo:plans` resumed after a third person answered. [Tests](../../test/input.test.ts) cover routing, racing answers, expiry and restart. One form, no secrets or files. | Decide whether one run can gather several independent answers. Then test a partial set expiring. |
| [Safe retry after a crash](../concepts/work/action-record.md#after-a-crash) | 3 | The demo that exercised this end to end was removed with Cube. [Crash tests](../../test/crash.test.ts) kill on both sides of acceptance and expire the key. Deduplication comes from the test receiver. | Repeat against a provider test account with its documented key retention, including expiry. |
| [Uncertain outcome and settlement](../concepts/work/action-record.md#settling-the-unknown) | 4 | [Settlement and lookup](../../packages/work/src/settlement.ts) require their own grant, fresh proof and evidence. [Settlement](../../test/settlement.test.ts) and [Shopify action](../../test/shopify-action.test.ts) tests cover dropped tag and refund writes, `action.lookup` matching `hydro:<outside_key>` and human settlement; `action.lookup` also read live Shopify dev-store tags and refund totals. | Exercise retry-key expiry and live network interruption against a real provider account. |
| [Overlapping actions](../concepts/work/action-record.md#overlapping-actions) | 4 | [Overlap tests](../../test/overlap.test.ts) cover later and simultaneous Hydro refunds; [preflight](../../packages/work/src/advance.ts) and [Shopify action tests](../../test/shopify-action.test.ts) also detect out-of-band Shopify Admin refunds via `external_prior`, forcing confirmation and invalidating stale approvals. Verified live on Shopify dev-store order `#1004`. | Decide whether `look_up` is mandatory for all future write connectors without search APIs. |
| [Undo an outside action](../concepts/work/action-record.md#undoing) | 4 | [action.undo](../../packages/work/src/settlement.ts) and [Shopify actions](../../packages/connectors/src/shopify.ts) reverse `shopify.add_tag` via `shopify.remove_tag`. Verified in [Shopify action tests](../../test/shopify-action.test.ts) and live against a Shopify dev-store order: stops with a diff on outside tag drift and removes the tag cleanly when unchanged. | Support `within` expiry windows and connection-level `cannot_undo` overrides. |
| [Sandboxed code](../concepts/work/sandbox.md) | 4 | [Sandbox driver](../../packages/sandbox/src/driver.ts), [advance](../../packages/work/src/advance.ts), [isolation tests](../../packages/sandbox/test/sandbox.test.ts) and [end-to-end code-step tests](../../test/code-step.test.ts) run sandboxed `[code, action]` steps through the real Hydro server and CLI with `--network=none`, read-only rootfs, zero host secrets, CPU/memory/disk/time/process/output limits, and production refusal when gVisor (`runsc`) is absent. | Repeat the full limit and escape suite on a production host with gVisor or a separate-kernel microVM. |
| [Custom network access](../concepts/work/sandbox.md#custom-network-access) | 4 | [Host egress proxy](../../packages/sandbox/src/egress.ts), [definitions](../../packages/work/src/definition.ts), [advance](../../packages/work/src/advance.ts), [escape tests](../../packages/sandbox/test/egress.test.ts) and [code-step tests](../../test/code-step.test.ts) enforce default-deny allowlists outside `--network=none` containers, require explicit `network.egress` grants, show `network` and `undo: none` in preview, record durable `code_step_attempt` no-retry guards and safe `egress` metadata, and block unapproved hosts, redirects, raw IPs, metadata addresses and DNS rebinding. | Exercise live HTTPS egress through the Unix-socket proxy from inside a gVisor/microVM sandbox on a production Linux host. |
| [Workspace tests and evaluations](../concepts/work/test.md) | 1 | No `test` definition kind in the [schema](../../packages/work/src/definition.ts). Repository tests check the platform, not workspace behavior. | Run the [$80 versus $100 scenario](../concepts/work/test.md#acceptance-scenario) from the CLI. A missing simulated shop must error and contact nothing. |

## Production bar

All conditions are open. Items marked *proposed* are suggestions from this audit, not decisions in the specs.

- **Effects:** Zero duplicate provider-side effects with a kill before send, after acceptance and before the answer is saved. *Proposed:* 100 trials per point, each compared with the provider's own count.
- **Uncertainty:** Every `unknown` action reaches someone who can settle it, or its owner learns that nobody can. *Proposed:* visible within 60 seconds of recovery.
- **Isolation:** Production refuses code if its isolation is missing. The [spec](../architecture/deployment.md) names gVisor. Every sandbox limit and network escape test above passes on the release host.
- **Capacity:** Run the [resource scenarios](../architecture/resources.md#acceptance-scenarios) on all three host sizes. Approvals stay available, accepted work drains and none is lost. *Proposed:* choose a maximum approval latency and queue age before the run.
- **Upgrade:** Waiting, sending and unknown runs survive the previous supported release. [One local upgrade proof](../../scripts/upgrade.ts) exists. Interrupted migration and rollback do not.
- **Operation:** *Proposed:* a 14-day soak on a non-production host with a daily restart and no unexplained action state.

Decisions needed first:

1. Retention of logs and step outputs.
2. Which branching and looping belong in YAML.
3. Whether overlap requires a provider lookup.
4. The first provider and reversible test action.
5. The sandbox's numeric defaults. The [published values](../architecture/resources.md#automatic-sizing) are illustrations, not tested defaults.

The status line in [core tests](../architecture/core-tests.md) says only tests 3 and 5 passed in a prototype. The roadmap records later regressions, including 5b. Reconcile them before using either as a release gate. [Follow-ups 17, 19 and 20](../architecture/pressure-test-follow-up.md) need the same update.

## Verify

Needs Node 26, Docker and a cached `postgres:18.7` image. These commands use disposable state and a loopback receiver. They need no account or credential.

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts
node --test test/request.test.ts test/input.test.ts packages/cli/test/wait.test.ts
node --test test/crash.test.ts test/settlement.test.ts test/overlap.test.ts
node --test test/resume.test.ts test/approver-membership.test.ts test/plans.test.ts
node --test test/dispatch.test.ts
pnpm demo
pnpm demo:plans
```

- Every test command exits 0 with no failed, skipped or canceled tests.
- The dispatch suite refuses code, browser and network definitions and records zero receiver attempts for them.
- `pnpm demo` restarts while finance is deciding and ends with exactly one accepted $50 refund.
- `pnpm demo:plans` delivers one test action for the reviewed version.

None of these prove sandbox isolation, a real provider write or behavior under load.
