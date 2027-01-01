---
spec: observability
status: draft
summary: "Trace work across the platform, measure every attempt and keep audit evidence independent of diagnostic logs."
---

# Observability

Instrument every operation from the start, including fast successes, denials and retries. An administrator should be able to explain a slowdown, a cost increase or a failed action without installing another service. Record what happened and how long it took, not the contents of the work.

## Follow one request

- Assign an internal correlation ID at entry. Emit structured start and finish records for each operation and step attempt, with timestamp, operation type, release, parent, attempt number, duration, outcome and safe error code. Distinguish blocked, cancelled, timed out, retried, skipped and unknown outcomes. An absent finish is not evidence of failure or permission to retry.
- Link traces through agent turns, tool calls, runs, child work, queued jobs, callbacks and deliveries. Persist links across restarts and long waits. Start linked traces on resumption rather than keeping spans open for days. Distinguish retry attempts from distinct business actions and simulated work from live work.
- Keep opaque references to the relevant run, conversation, decision and [audit event](../concepts/kernel/audit-event.md) locally. Check permissions again when following a link. Never use a trace ID to authorize access or deduplicate actions.
- Record successful, denied, repeated and failed attempts in the audit trail independently of diagnostic sampling. Required audit writes retain their existing transaction and dispatch guarantees. Diagnostic logs may expire or be dropped; they never substitute for audit evidence.

## What to measure

Count every attempt before sampling detailed traces. Keep distributions, counts and rates by release and operation type so administrators can compare periods, see median and tail latency and separate increased traffic from slower work. Count completed business actions separately from attempts.

| Area | Signals |
|---|---|
| Installation | Readiness, restarts, CPU, memory, disk, database pool waits, storage growth, dependency health, last recoverable point and verified restore |
| Work | Queue depth and oldest age by priority, active workers, sandbox startup and limits, execution time, retries, cancellations, stalled work, time waiting for people |
| Data and apps | Data freshness, pipeline lag, query compilation, warehouse queue and execution time, cache hits, transfer size and rendering time |
| Agents | Provider and model, context retrieval, time to first token, total latency, input, cached input and output tokens, tool calls, failures, corrections, feedback and evaluation outcomes |
| Usage | Cost per turn, task, conversation and workload, including retries. Keep provider-reported charges distinct from estimates, reservations and missing prices. |

Report unavailable measurements as unknown, not zero. Calculate cached input share from total cached tokens divided by total eligible input tokens, not the average of per-call percentages. Do not count a child charge again when aggregating a parent.

## Small installation defaults

- Use OpenTelemetry for spans and metrics, Pino for structured logs and Postgres for bounded recent summaries. Keep recent correlated diagnostics available locally. Do not require a collector, tracing database or dashboard service.
- Capture full detail by default within configured time and storage limits. Rotate logs, expire detailed traces before aggregates and bound buffers. Under pressure, favor failures and slow traces over routine successes. Expose dropped records, sampling, oldest available data and export failures. Keep high-cardinality IDs out of metric labels.
- Offer targeted, time-limited verbose logging for a run or subsystem. Audit who enabled it and when it expires. The same field restrictions apply at every verbosity.
- Support optional OpenTelemetry export and a protected Prometheus-compatible endpoint for existing monitoring tools such as Grafana. Send nothing to Dipper developers by default. A slow or unavailable exporter must not stall business work or exhaust disk or memory.

## Privacy and access

Allowlist fields at emission, before local persistence or export. Exclude credentials, headers, raw URLs, prompts, completions, SQL text, inputs, results, business records and unfiltered exception messages. Treat connector responses and sandbox output as untrusted. Use stable error codes, safe stack locations and sizes instead. Keep raw workspace identifiers out of exports. Test automatic instrumentation as well as application logs.

Expose health, logs, traces and usage through the same governed operations in the UI, CLI, API and agent tools. Apply access before aggregation and search. Audit diagnostic access and exports without recursively tracing the logger. The built-in agent can explain permitted evidence but cannot bypass a hidden trace or infer certainty from missing spans.

## Operating the installation

`dipper status` summarizes readiness. `dipper health` shows dependencies, queues, backups and resource pressure. `dipper doctor` diagnoses configuration. `dipper logs` filters structured records, `dipper trace run/1042` follows linked work and `dipper usage` breaks down cost. The administrator dashboard uses the same data. Critical conditions create an actionable [inbox](../concepts/kernel/inbox.md) request, not a new request on every poll. Resolve it when health returns. External monitoring can detect a server too unhealthy to report its own outage.

## First local implementation

With the server running, sign in and use `dipper status`. This checks the workspace and database and shows whether the worker has polled successfully in the last five seconds without a restart warning. It does not prove the next job will succeed. The initial installation has no warehouse. The drop count is for the current process.

Use `dipper trace run/<id>` for the last 100 available operation and workflow timings, including the ordinal of each outside attempt. It checks current run access. Match the trace ID with `dipper audit list --input '{"run":"<id>"}'`. Pino emits start and finish records locally. A separate best-effort Postgres ring retains at most 4,096 recent summaries. It can lose data during an outage or restart. It never substitutes for the audit trail; deleting it does not change a decision. Full metrics, exporter and deployment health checks remain future work.

## Acceptance scenarios

- Trace a slow agent response through a tool to a warehouse query. Show queue time separately from execution and model time. Compare the same workload before and after a release.
- Interrupt a run, restart and retry. Find both attempts, the original authorization and one completed outside action. Delete expired traces and confirm the audit history still explains the decision.
- Put distinctive test values in a prompt, query, secret and connector exception. Check local diagnostics and exports for leaks. Verify that a caller without access cannot retrieve the trace by ID.
- Disconnect the exporter under sustained load and exhaust the diagnostic quota. Verify bounded storage, visible drops, continued execution and complete required audit records.
