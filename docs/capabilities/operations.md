# Operations

**A technical operator can install, run, inspect and recover a disposable single-host test installation. No packaged deployment, scheduled backup, release or live operating record exists, so no business data should depend on it yet.**

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Install once and start from source](../architecture/deployment.md#first-start-from-an-existing-workspace) | 4 | [Server entry point](../../packages/server/src/index.ts), [installer](../../packages/server/src/install.ts), [recovery tests](../../test/recovery.test.ts) and the recorded [empty start](../../scripts/from-empty.ts). Covers wrong credentials, interrupted enrollment and repeated setup. Listens on loopback only and needs the source checkout. | Repeat on a clean Linux host with an operator who did not build it. Record elapsed time and every manual step. |
| [Start without a warehouse or AI provider](../architecture/deployment.md#optional-services) | 4 | The [empty start](../../scripts/from-empty.ts) reports `not_configured` and edits records without either service. The [planning demo](../../scripts/plans.ts) completes a workflow without them. | Connect Snowflake to that same installation without reinstalling, publish a record copy, query it, then cut the connection and keep live records available. |
| [Packaged deployment](../architecture/deployment.md#deployment-profiles) | 1 | The Compose profile, images, `dipper up`, `dipper down` and `dipper doctor` are described as intended. The only Compose file belongs to the [refund prototype](../../prototypes/refund/compose.yaml). | Install a pinned image on one Linux server, reach it over HTTPS, reboot the host and sign in again. `doctor` must name one deliberately broken dependency. |
| [One active server with a clean stop](../architecture/engineering.md#when-a-server-dies) | 3 | The [server](../../packages/server/src/index.ts) holds a Postgres lock. A [second start](../../test/recovery.test.ts) exits while one is serving. [Repeated stop signals](../../test/crash.test.ts) let a request and a send finish. This protects one database, not copies of it. | Cut the active server's database connection during a send while a replacement starts. Count one accepted action at the receiver. |
| [Replace a failed host](../architecture/engineering.md#when-a-server-dies) | 1 | The spec requires a measured manual replacement. Standby failover is deferred. No replacement script or run was found. | Destroy a disposable host, reconnect or restore its state elsewhere and report downtime separately from process restart. |
| [Scheduled backups and point-in-time recovery](../architecture/backups.md#recovery-profiles) | 1 | `dipper backup`, retention, encryption, overdue alerts and log archiving are specified. The [proof helper](../../test/support/restore.ts) writes unencrypted temporary files and is not a backup service. | Run the production profile for 30 days, restore to a chosen minute and meet the 5 minute loss and 30 minute recovery targets. |
| [Verify a restored copy offline](../architecture/backups.md#disposable-restore-check) | 3 | [Comparison tests](../../test/restore-checks.test.ts) name missing, added and changed evidence. The [full restore](../../scripts/restore-proof.ts) is a separately recorded operator run with 62 tables and three Git refs. It excludes files, keys and the warehouse. | Restore a scheduled, encrypted backup with files and separately held keys, without using the original host. |
| [Quarantine and review an external restore](../architecture/backups.md#reviewing-an-external-restore) | 4 | [Recovery mode](../../packages/work/src/recovery.ts), [pin verification](../../packages/server/src/restore.ts), [tests](../../test/quarantine.test.ts) and the recorded [drill](../../scripts/restore.ts). Both databases share one Postgres instance. Writer isolation is a human attestation. | Complete [core case 12](../architecture/core-tests.md#12-restore-last-nights-backup) across two isolated hosts, including a refund absent from the copy. Receiver count must stay unchanged. |
| [Reconcile data after a restore](../architecture/backups.md#restoring-production) | 1 | A workspace with a dataset [cannot leave recovery](../../test/quarantine.test.ts). That refusal is tested. Reconciling records, services or publications is not implemented. | Restore an installation with records and a published dataset, resolve each difference and resume without reviving erased rows. |
| [Readiness status](../architecture/observability.md#first-local-implementation) | 4 | [`status`](../../packages/server/src/http.ts) reports workspace, worker, warehouse and dropped diagnostics. [Tested](../../test/history.test.ts) through the CLI. It omits disk, backups and queue age, and requires sign-in. | Specify an external health check, then stop Postgres and the worker separately. An outside monitor must distinguish both failures. |
| [Trace work apart from audit evidence](../architecture/observability.md#follow-one-request) | 3 | [Diagnostics](../../packages/kernel/src/diagnostic.ts) keep up to 4,096 summaries in Postgres. [Tests](../../test/history.test.ts) follow both send attempts, scan for private values, then delete timings without losing audit history. | Follow one slow agent call through a tool and warehouse query, with queue, model and execution time shown separately. |
| [Metrics, export and alerts](../architecture/observability.md#what-to-measure) | 1 | No OpenTelemetry dependency, Prometheus endpoint, `dipper health`, `dipper logs` or `dipper usage` was found in the packages. | Disconnect an exporter under sustained load. Work continues, storage stays bounded, drops are visible and one inbox request opens per condition. |
| [Bounded sign-in and request size](../architecture/resources.md#under-pressure) | 2 | The [limiter](../../packages/server/src/limiter.ts) allows four concurrent password checks and 30 a minute. The [API](../../packages/server/src/http.ts) caps bodies at 64 KiB. No test of either server limit was found. These are fixed limits, not pressure control. | Exceed each limit over HTTP. Expect 429 and 413 without an effect, while an existing session can still decide an approval. |
| [Resource sizing and graceful overload](../architecture/resources.md#automatic-sizing) | 1 | Host detection, reservations, bounded work queues and `dipper resources` are specified. The YAML values are illustrations. | Run the mixed workload on all three host sizes. Record saturation, refused work, approval latency and recovery. |
| [Upgrade with work still waiting](../architecture/releases.md#implementation-status) | 4 | The [upgrade proof](../../scripts/upgrade.ts) starts this build on two older disposable installations and keeps sessions, decisions and record versions. It is run by hand and needs local history. It does not interrupt a migration. | Kill the process during migration and again before health checks. Resume both times with one refund accepted. |
| [Governed upgrade and rollback](../architecture/releases.md#upgrade-procedure) | 1 | `dipper upgrade`, `--check`, `dipper rollback`, migration checkpoints and the backup gate were not found. The server applies schema changes at [startup](../../packages/server/src/index.ts). | Show a plan without changing state, refuse an incompatible pending run, complete one compatible rollback and refuse one unsafe downgrade. |
| [Release channels and artifacts](../architecture/releases.md#channels) | 1 | The repository has a [check workflow](../../.github/workflows/check.yml) only. No image, signature, manifest or promotion job exists. | Choose the registry and signing method. Promote and withdraw one build by digest without rebuilding it. |
| [Required checks on a change](../architecture/engineering.md#fast-checks) | 2 | The [check runner](../../scripts/check.ts) enforces time budgets and [CI](../../.github/workflows/check.yml) calls it. No automated test covers the runner itself. CI timing is recorded as unmeasured. | Link a passing CI run for the release commit, plus one where a seeded failure and a hung check both block it. |
| [Platform dependency boundaries](../architecture/dependencies.md#separate-dependency-trees) | 3 | The [boundary check](../../scripts/packages.ts) limits who may use Snowflake, DBOS, model and MCP libraries. [Tests](../../test/tooling/packages.test.ts) seed violations. It does not scan vulnerabilities or licenses. | Produce a dependency inventory for a release artifact and block a seeded vulnerable or disallowed package. |
| [Isolated workspace dependencies](../architecture/dependencies.md#adding-a-library) | 1 | Custom workspace code is refused, not isolated. No dependency build, digest cache or production sandbox was found. | Run two incompatible library versions, pause one run across an update and resume it on its original artifact. |

## Production bar

Spec targets come from the linked architecture pages. Items marked **proposed** need an owner decision.

- **Install:** a clean supported host reaches a verified administrator sign-in from a pinned artifact, with no source checkout. **Proposed:** under 30 minutes, by someone outside the build team, three times in a row.
- **Recover:** meet the [production profile](../architecture/backups.md#recovery-profiles): at most 5 minutes of data loss and 30 minutes to safe service. **Proposed:** pass two consecutive monthly restore drills on a separate host.
- **Act once:** core case 12 and [follow-up 13](../architecture/pressure-test-follow-up.md#13-restore-between-two-dispatches) add zero unrequested effects at the receiver, including after a restart during recovery.
- **Upgrade:** interrupt the previous stable release's upgrade at every migration checkpoint. Lose zero records and repeat zero actions.
- **Stay responsive:** publish measured saturation for 2 core / 4 GB, 4 core / 8 GB and 8 core / 16 GB hosts. Approvals stay available throughout overload. **Proposed:** 95th percentile approval latency under 2 seconds.
- **Notice failure:** **proposed:** an external monitor reports a dead server, failed backup or full disk within 5 minutes.
- **Operate:** **proposed:** 30 consecutive days on one non-critical installation, with every incident, restart and manual step recorded.

**Missing decisions:** remote access and TLS termination, backup engine and destination, recovery-key custody, artifact registry and signing, external health contract, alert delivery when the server is down, supported host sizes, and who is on call.

## Verify

Use a trusted checkout with Node 26, pnpm, Git and Docker, and no live credentials in the environment. These commands create disposable containers and loopback receivers, then clean up after themselves.

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts
node --test test/recovery.test.ts test/quarantine.test.ts test/restore-checks.test.ts
node --test test/crash.test.ts test/history.test.ts test/tooling/packages.test.ts
node scripts/from-empty.ts
node scripts/restore-proof.ts
pnpm demo:restore
node scripts/upgrade.ts
```

- All test files exit 0 with no failed or cancelled tests.
- `from-empty.ts` signs in, refuses a stale save and finds the saved row after a restart.
- `restore-proof.ts` finds the payment missing from the backup. This is the expected result, not a failed restore.
- `demo:restore` leaves the receiver count unchanged after release and restart.
- `upgrade.ts` needs commits `7051e36` and `97558f0` and their cached packages. Without them it cannot run, which is not evidence of an upgrade failure.

None of these commands shows production readiness. There is no command yet to verify backups, releases, metrics or resource pressure.
