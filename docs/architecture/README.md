# Hydro architecture

See the [vision](../vision.md), the [design decisions](spec-backlog.md) and the [implementation roadmap](../../ROADMAP.md).

Hydro supplies the infrastructure and guardrails for operational work. Each business keeps its definitions and knowledge in a [workspace](../concepts/kernel/workspace.md).

```text
┌───────────────────────────────────────────────────┐
│                    Interfaces                     │
│      Agent · Inbox · Apps · CLI · MCP · API       │
├───────────────────────────────────────────────────┤
│                  Business model                   │
│   Customers · Orders · Products · Relationships   │
│     Metrics · Definitions · Available actions     │
├───────────────────────────────────────────────────┤
│                     Knowledge                     │
│   Explicit context · Learned context · Examples   │
│          Feedback · Evaluations · Memory          │
├───────────────────────────────────────────────────┤
│                    Composition                    │
│     Functions · Pipelines · Apps · Connectors     │
│           Agents · Routines · Packages            │
├───────────────────────────────────────────────────┤
│                      Kernel                       │
│    Identity · Permissions · Policies · History    │
│      Approvals · Durable execution · Secrets      │
├───────────────────────────────────────────────────┤
│                  Infrastructure                   │
│      Postgres · Snowflake · Sandboxes · Git       │
└───────────────────────────────────────────────────┘
```

This is a picture of the intended product across Hydro and Dipper, not six services to deploy. Hydro owns the kernel, functions, routines, agents, editable records and operational connectors. [Dipper](https://github.com/ask-dipper/dipper) owns bulk pipelines, metrics, dashboards and apps, and calls Hydro for governed actions. See the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). [Dataset rows](../concepts/data/dataset.md#row-identity) represent business things. [Learning](learning.md) can suggest changes through the [inbox](../concepts/kernel/inbox.md). The [concept specs](../concepts/README.md) describe the rules agreed so far.

## Build or borrow

**Borrow mature infrastructure. Build the distinctive product.**

Use existing tools for problems they already solve well. Build the parts that let people and agents compose business software under the same rules, whichever interface they use.

For example, DBOS resumes interrupted work. Hydro decides who may ask for it, who must approve it and whether it is safe to send again, and applies the same rules to a CLI user, an API caller and an agent. Before replacing a tool, show which requirement it cannot meet and test whether a narrower integration would solve the problem.

See the [tool stack](tool-stack.md) for individual decisions and the [engineering guide](engineering.md) for how we check them.
