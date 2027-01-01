# Product principles

[Dipper's purpose](vision.md) is to make building and operating software practical for a small business. Use these decisions when a spec leaves room for interpretation. [ROADMAP.md](../ROADMAP.md) decides what to build now.

- **Prove the workflow, then generalize.** A support refund is a workspace example. The platform supplies typed actions, durable work, permissions and history. If the next business needs a platform fork, revisit the boundary.
- **Build the whole product headless before the UI.** A person must be able to install, build, run, approve and recover from a terminal. Expose the same capabilities as structured operations, with MCP respecting delegated authority. Browser interfaces come last and never add exclusive business capabilities.
- **Let people stop at any step.** An analysis is useful without a dashboard. A dashboard is useful without automation. Editable records work without a warehouse. Normal operations work without AI.
- **Make the agent useful without making it mandatory.** Give it the person's current view and permitted context. Expose the same [operations](concepts/kernel/operation.md) through CLI, API and external agents. Don't build a separate privileged path for chat.
- **Start with a governed default.** Generate a form before requiring custom code. Allow a [custom app](concepts/app/custom-app.md) when the form is insufficient, under the same authority and audit rules.
- **Interrupt for consequences.** Prefer undo for reversible work. Refuse silently wrong results with a concrete fix. For irreversible actions apply the declared confirmation and approval rules. Let people answer later in the [inbox](concepts/kernel/inbox.md).
- **Keep the business in control.** Workspace files, data, infrastructure and provider choices belong to the business. Borrow mature infrastructure before building a replacement.

Before adding a feature, name the person, the task they can now complete and the evidence that it worked. Then try the same capability in a second workflow.
