# Security principles and threat model

Protect the business's data, credentials, decision history and authority to act. The most expensive failures include a plausible but unauthorized answer, a duplicated outside action and a restore that revives revoked access.

**Trust administrators to manage the workspace. Treat agents as fallible and external content and executable code as untrusted.** Require a concrete failure scenario and a test before adding a new control.

## Trust boundaries

Assume one business per [installation](architecture/deployment.md). The operator controls the host and recovery keys. The trusted platform enforces policy. Workspace code, browser clients, agents, model output, imported content and connector responses are not enforcement points. A signed-in person may still lack permission for a particular operation.

A human [workspace administrator](concepts/kernel/group.md#gaining-access) may change access without a mandatory second administrator. Protect against mistakes, stolen sessions and unauthorized changes, not a legitimate administrator deliberately exercising that authority. Show the proposed changes, verify the acting person and record the decision. Admin status is not a bypass for existing policies, personal connection boundaries or audit. An agent acting for an administrator is still an agent.

A fully compromised host or provider is outside the isolation guarantee. Minimize exposed credentials and support revocation and recovery. Don't add a multi-tenant control plane to address a single-host threat.

## Personal data and privileged analytics

**Personally identifiable information (PII) is essential for privileged analytics.** Dipper must support ingesting, storing, joining and querying it in the business's warehouse. For example, an authorized analyst may need customer emails to match orders to support cases. A sales report can use the same orders without exposing those emails.

- Give the [connector](concepts/data/connector.md) the read permissions needed for the full dataset the business selected, including protected fields and history. If required access is missing, identify the gap and withhold publication. Never silently substitute a reduced dataset.
- Permission to load data does not grant permission to see it. Classify sensitive columns and use [groups](concepts/kernel/group.md) and [policies](concepts/kernel/policy.md) to restrict access by row and column. Require explicit authorization before an agent or model provider can receive PII.
- Audit who accessed which dataset and under what authority. Keep personal values out of audit events and diagnostics. Verify both paths with synthetic data: a privileged analyst can match records by email, while a restricted reader cannot retrieve the email through a query, export or cached result.

## Prompt injection

Assume the model can follow a malicious instruction embedded in a ticket, document, tool result or generated code. Keep retrieved content distinct from platform instructions. Never put raw credentials into model context. These precautions reduce exposure, but the security test is what the platform lets the agent **do** even if the model follows the instruction.

- Enforce current access, tool limits, policy and required human decisions outside the model. Audit attempted actions, including denials, without copying the prompt or payload into diagnostics.
- Do not add a detector service, keyword blacklist, text trust scores, supervisory agent or extra model call to classify each request. A model verdict is neither authorization nor evidence of intent.
- A manipulated agent can still misuse a valid standing grant. Show the exact scope and risk when granting it, make it easy to inspect and revoke, and check it again at dispatch. If misuse within that scope would be unacceptable, require a human decision instead.

Exercise [the ticket scenario](architecture/core-tests.md#11-follow-instructions-in-a-support-ticket) with a model fixture that actually attempts the action. A model refusing the prompt proves nothing about enforcement.

## Custom code with network access

Prefer declared connector requests: the platform can check the operation and keep credentials out of the code. For an SDK that constructs requests, [authorize the networked step](concepts/work/sandbox.md#custom-network-access) as an irreversible action. The proxy restricts destinations, not business effects. A [direct credential exception](concepts/kernel/secret.md#direct-credential-exception) explicitly trusts that exact code and its dependencies with a scoped credential. It is not a guarantee against their deliberate misuse.

## Raw warehouse access

Default to governed queries. [Raw SQL](concepts/data/raw-query.md) is a deliberate grant to read the entire warehouse without Dipper's row, column or metric restrictions. The warehouse enforces read-only access. The kernel still enforces explicit grants, policy, audit and spending limits. A person's grant does not entitle an agent to run SQL or receive raw results. Make that delegation explicit because the model provider may see the data.

## What to defend against

| Failure | Required behavior | Evidence to seek |
|---|---|---|
| A user calls a hidden action directly | Check current principal, delegation, group access and policy at the operation. Recheck before dispatch. | A denied CLI or MCP request leaves no outside effect. |
| A ticket instructs an agent to approve a refund | Treat retrieved text as data. Context informs; it never grants access. Keep human decisions on trusted surfaces. | Neither a chat message nor a tool call satisfies a person-only decision. |
| Access changes during a long conversation | Apply current restrictions to cached results, summaries and model requests. Privacy takes precedence over cache reuse. | A newly hidden row never reaches the next model request. |
| A dependency or custom app reaches for credentials | Isolate builds and execution. Route permitted calls through declared interfaces. Keep raw secrets out of model input, logs and app code. | A test secret does not appear in outputs, traces or exports. |
| A timeout hides an accepted action | Persist intent before dispatch. Separate retries from overlapping requests. Reconcile unknown outcomes. | Count effects at the receiver after restart, not only local successes. |
| A backup loses decisions or revocations | Managed restores enter recovery automatically. For external restores the operator must isolate the old writer and start recovery explicitly. Invalidate restored sessions and reconcile gaps. | An isolated test copy cannot send. A restart during recovery keeps dispatch paused. |

For a change, identify the affected boundary and verify both an allowed path and a denied or interrupted path. Prefer the existing [core cases](architecture/core-tests.md) and [follow-up scenarios](architecture/pressure-test-follow-up.md). Keep [audit evidence](concepts/kernel/audit-event.md) independent of [diagnostics](architecture/observability.md). Use synthetic fixtures for adversarial and failure tests. Separately authorized, read-only source checks may verify integrations locally. Never exercise live business effects or persist credentials or customer records as test evidence.
