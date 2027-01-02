---
concept: sandbox
area: work
status: draft
summary: "An isolated, disposable environment where a run executes code."
---

# Sandbox

An isolated, disposable environment where a run executes code.

## Rules

- All workspace code and agent-written code runs in a sandbox, never in the platform's own process.
- Each code step starts clean, including during agent development. Keep edits in a draft and reusable results in declared outputs or a [dataset](../data/dataset.md), not a persistent agent machine.
- Enforce limits on CPU, memory, temporary storage, elapsed time, process count and output size. Report which limit was reached and release resources when the step ends.
- Outbound network access is off by default. When allowed, it goes through a proxy that enforces destinations.
- Prefer a [declared connector request](../data/connector.md#requests). The platform checks each request and adds the credential outside the sandbox. For an ordinary library that needs to construct its own requests, use [custom network access](#custom-network-access).
- Code reaches the platform by calling [operations](../kernel/operation.md) with short-lived access tied to its run. It gets no more access than the run's principal, and can change only what its step lists in `uses`.
- The run records its immutable environment and pinned dependencies. Resuming uses the same artifact or stops explicitly. Identical environments may share read-only build artifacts, never writable state or credentials.
- Isolation technology can be swapped. Any implementation must keep these rules, or say clearly that it is for local development only.

## Custom network access

A code step may name exact destinations under `network` and use an ordinary client library without declaring every path, page or request body. This is broader authority than calling a connector action. It requires explicit permission, not just permission to use the connection or publish code.

- Treat the entire networked step as `external` with no undo. A destination may support both reads and writes. Reject it in read-only work, refreshes, previews and connection tests. The same resource limits and isolation apply as for offline code.
- Show the code version, approved destinations, account and credential scope before authorization. Enforce destinations outside the sandbox on every connection and redirect. No direct network fallback. A destination does not prove which account or operation a request uses.
- Prefer platform authentication. If a library must hold a credential, require the separate [direct credential exception](../kernel/secret.md#direct-credential-exception). Network access alone grants no secrets.
- Record one [action](action-record.md#before-sending) and a durable `code_step_attempt` marker before enabling outbound access. Require explicit `network.egress` permission on the function (and evaluate `network.egress` policies). Link each outbound attempt in `code_step.egress` with safe metadata: destination host, method, status, outcome and duration. Never record headers, full addresses or payloads. Do not claim to audit individual business effects inside an opaque library.
- Disable automatic retries of unsafe requests, including library retries. If a step may have partially succeeded, stop for reconciliation. A restart must not repeat the step. Use declared actions when separate approvals, overlap checks or safe retries are needed for individual effects.

## Open questions

None for now.
