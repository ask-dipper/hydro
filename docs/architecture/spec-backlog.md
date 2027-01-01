# Spec backlog

All 32 decisions from the [six-layer overview](README.md) are specified in draft. The [roadmap](../../ROADMAP.md) separates the first implementation from later work.

**Extend an existing concept first.** Add a new one only when the existing concepts cannot express the behavior cleanly. The file names below are candidates, not commitments to new object kinds.

Check an item off when the decision is recorded, link to the spec or rationale, and include a concrete example that would catch a broken implementation. A checked box means specified, not shipped.

## Round 1: Business model

Use one example throughout: an agent looks up order 1042, follows it to the customer and payment, and finds that $120 of $180 is refundable but cancellation is no longer possible. An app and the CLI should give the same answers for the same person.

- [x] **Identity.** [Dataset grain](../concepts/data/dataset.md#row-identity) identifies a row. Two stores with order 1042 need a composite key. Pipelines resolve cross-system matches.
- [x] **Entities.** Use [dataset rows](../concepts/data/dataset.md#row-identity), not a new object kind. A deleted order must not redirect an old run to another order.
- [x] **Relationships.** [Cube joins](../concepts/bi/cube.md#joins) support navigation. Listing a customer's orders cannot expose hidden orders or authorize reverse metric joins.
- [x] **Available actions.** [Typed row inputs](../concepts/work/function.md#discovering-functions) let a table and CLI discover the same refund function without starting it.
- [x] **Eligibility.** An optional [read-only function](../concepts/work/function.md#eligibility) checks business conditions independently of permissions. A lower balance while waiting can stop an approved refund.

## Round 2: Knowledge and intelligence

Follow a correction from a private conversation to reviewed knowledge and a repeatable test. Example: retail revenue excludes wholesale orders. The calculation belongs in the metric, not just in instructions.

- [x] **Learning** [Observations](../concepts/kernel/observation.md) can inform an answer before review. A recurring discrepancy can reach the [inbox](../concepts/kernel/inbox.md) without changing a metric.
- [x] **Authority and conflicts.** [Explicit guidance outranks inference](../concepts/kernel/observation.md#using-observations). Surface conflicting definitions rather than voting by popularity.
- [x] **Memory.** [Reuse workspace state](../concepts/agent/agent.md#memory). A recurring investigation survives restarts and provider changes without a hidden agent store.
- [x] **Privacy.** [Evidence access](../concepts/kernel/observation.md#access-and-forgetting) applies even to counts. Private corrections cannot change a shared suggestion.
- [x] **Feedback.** [Record corrections](../concepts/kernel/feedback.md) and link them to resolutions without sharing private conversations.
- [x] **Evaluations.** [Agent evaluations](../concepts/work/test.md#evaluating-an-agent) compare actual calls and answers with expectations. A good rubric score cannot excuse a wrong total.

## Round 3: Building inside a workspace

### Interfaces

- [x] **Discovery.** [Search and endorsement](../concepts/kernel/object.md#discovery) favor trusted work. A hidden dashboard cannot affect ordering or counts.
- [x] **Exploration.** [Investigate inline or in any app](../concepts/app/exploration.md) without editing the original. A repeatable notebook is an [analysis](../concepts/app/analysis.md).
- [x] **Saving and sharing.** [Link, copy or capture](../concepts/app/exploration.md#saving-and-sharing). A linked chart follows edits; a frozen deck keeps its figures but still checks access.
- [x] **Generated interfaces.** [Render typed inputs and outputs](../concepts/app/component.md#generated-interfaces) across surfaces. Bypassing a form cannot bypass the refund limit.

### Composition

- [x] **Human input** A [typed input step](../concepts/work/input.md) waits for one eligible answer. A corrected address cannot authorize sending a replacement.
- [x] **Events.** [Routines subscribe](../concepts/work/event.md) independently. [Inbound and outbound webhooks](../concepts/work/webhook.md) cover duplicate delivery, loops and lost acknowledgments.
- [x] **Cooldowns.** [Routines](../concepts/work/routine.md#cooldowns) can keep the latest update per key across restarts. [Action steps](../concepts/work/function.md#action-cooldowns) can limit notifications without stopping investigation.
- [x] **Reusable components.** [Standard, composite and custom components](../concepts/app/component.md#composition) share typed bindings and package distribution.
- [x] **Progressive customization.** [Replace one picker](../concepts/app/component.md#progressive-customization) without rebuilding the dashboard or trusting custom code.
- [x] **Workspace tests.** [Shared scenarios](../concepts/work/test.md) use isolated fixtures. A missing simulated shop must never send a real refund.

### Kernel

- [x] **Budgets.** [Reserve and reconcile usage](../concepts/kernel/budget.md#concurrent-work) across concurrent jobs. Five $5 requests cannot spend the same $10.
- [x] **Concurrency.** [Exclusive row references](../concepts/work/function.md#exclusive-resources) coordinate conflicting actions. A pending approval holds no lock; an uncertain refund blocks cancellation across restart.
- [x] **Priority.** [Schedule per resource](../concepts/work/run.md#execution-priority) and verify interactive responsiveness and background progress under the [mixed workload](engineering.md#250-people).
- [x] **Simulation.** [Inspect, dry-run or preview](../concepts/kernel/operation.md#simulation) without acting. A changed recipient list needs a fresh decision even if its size stays the same.

## Infrastructure follow-up

Keep these in architecture docs unless a decision changes what workspace users can do.

- [x] [Installation and deployment](deployment.md): one workspace per installation. Boot without a warehouse or AI provider and connect them later.
- [x] [Authentication and SSO](authentication.md): embedded sign-in and revocable agent access. Verify independent revocation and immediate workspace suspension.
- [x] [Backups and disaster recovery](backups.md): verify isolated restores and reconcile lost work without repeating a refund.
- [x] [Observability](observability.md): trace work across retries, measure latency, cost and queue health, and preserve audit evidence when diagnostics expire.
- [x] [Resource management](resources.md): protect core operations, enforce sandbox limits and measure recovery from sustained overload on three host sizes.
- [x] [Upgrades and migrations](releases.md#upgrade-procedure): verify format compatibility, pending work and recovery from interrupted migrations.
- [x] [Extension and dependency isolation](dependencies.md): run incompatible library versions side by side and resume pending work on its original artifact.
