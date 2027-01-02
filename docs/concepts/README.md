# Concepts

One spec per concept: what it is, its shape, the rules it must keep, and what is undecided. Short definitions of every term are in the [glossary](../../GLOSSARY.md).

All specs are drafts. They describe intended behavior; see the [capability matrix](../capabilities/README.md) for evidence and gaps, and the [roadmap](../../ROADMAP.md) for current priorities. YAML examples show intent and are not final schemas.

See the [pressure test](../architecture/pressure-test-follow-up.md) for unresolved cases, and the [core tests](../architecture/core-tests.md) for what the first prototypes must pass. [Engineering](../architecture/engineering.md) covers how we build and check the code.

**Two projects share these concepts.** Hydro builds the kernel, work, editable records and agent parts. [Dipper](https://github.com/ask-dipper/dipper) builds [BI](#bi), [apps](#app) and bulk pipelines. Their specs stay here as shared vocabulary and do not describe features of this repository. See the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).

## A foundation to build on

The platform is the ground a business builds on. It supplies the few things that are hard to get right, so that people and agents can compose everything else freely.

- **Start anywhere. Take the result anywhere.** Reuse work across interfaces without rebuilding its logic, changing its meaning or bypassing permissions.
- **The platform supplies** access, approvals, history, safe outside actions, long-running work, trusted data and secrets. Whatever is built on it gets these without asking.
- **The business composes** apps, pipelines, functions, connectors and agents from the same parts, in its own [workspace](kernel/workspace.md#separate-from-the-platform).
- **Offer a governed path and an escape hatch.** Make common work easy with typed, validated building blocks. When those do not fit, let people replace just the part they need with custom code. Say which guarantees they now own. Custom code gets no extra authority. See [apps](app/app.md#two-ways-to-build-an-app).
- **Guardrails are few and firm.** They cover what cannot be undone or would be silently wrong. [Everything else goes ahead](#when-to-stop-someone).
- **The safe way is the easy way.** If people work around the platform to get something done, treat that as a fault in the platform.

When a feature is proposed, first ask which missing part would let a business build it for itself. Add that part instead, unless the feature needs the platform's authority.

## How they fit

Everything is an **object** with an address. People, services and agents call **operations**. **Groups** give access, and **policies** limit it or ask for **approval**. Longer work is a **function**, and each use of it is a **run**. A **routine** starts runs automatically. A function that produces a **dataset** is a **pipeline**, and each new version is a **publication**. People edit the **records** of an **editable dataset** directly. A **cube** gives a dataset agreed meaning through its **metrics** and **dimensions**. An **app** brings data in, lets people act on it, and puts data out. **Context** attaches to any object and arrives when it is relevant. **Audit events** record it all.

Work depends on the kernel. Data depends on work and the kernel. BI depends on data. Apps can use all of these. Agents can use everything, and none of them requires an agent.

## Kernel

State, authority and history. Everything else depends on it.

- [Workspace](kernel/workspace.md): One business's complete installation: its definitions, data, operational state and people.
- [Object](kernel/object.md): Anything in a workspace that has its own address.
- [Discovery and endorsement](kernel/object.md#discovery): How people and agents find trusted work they can reuse.
- [Definition](kernel/definition.md): A YAML file, or a Markdown file with YAML frontmatter, that declares one thing in a workspace.
- [Package](kernel/package.md): A versioned collection of definitions and supporting files that a business can install and edit in its own workspace.
- [Change](kernel/change.md): A proposed edit to one or more definitions that takes effect only when it is published.
- [Operation](kernel/operation.md): A built-in action of the platform, with a typed input, a typed output and a declared effect.
- [Inbox](kernel/inbox.md): A person's list of decisions, requests and suggestions they can act on across the workspace.
- [Feedback](kernel/feedback.md): A person's reaction, correction or suggestion about a specific answer, result or workspace object.
- [Observation](kernel/observation.md): An inference from permitted workspace activity, with evidence, not an established business rule.
- [Context](kernel/context.md): Written business knowledge that attaches to objects and reaches people and agents when it is relevant.
- [Secret](kernel/secret.md): A credential held by the workspace and referred to by name.
- [Audit event](kernel/audit-event.md): A permanent record that a principal attempted or completed something in the workspace.

Who can do what:

- [Person](kernel/person.md): A human who can sign in to a workspace.
- [Group](kernel/group.md): A named set of people and services that share access.
- [Service](kernel/service.md): A non-human identity for work that belongs to the workspace, not to one person.
- [Budget](kernel/budget.md): A rule for how much of a resource may be consumed over a period and what happens at each threshold.
- [Policy](kernel/policy.md): A guard that hides data, blocks something or requires a decision, whatever access people have.
- [Approval](kernel/approval.md): A person's decision on one exact action that a policy guards.
- [Confirmation](kernel/confirmation.md): A person's go-ahead for an action that an agent or app prepared for them, given once or always.

## Work

How things get done.

- [Function](work/function.md): A reusable action defined in a workspace, made of one step or several.
- [Run](work/run.md): One invocation of a function, from request to final result.
- [Test](work/test.md): A repeatable scenario that checks workspace behavior against stated expectations.
- [Input](work/input.md): A request for information from a person while a run waits.
- [Action record](work/action-record.md): The lasting record of one attempt to change something outside the workspace.
- [Event](work/event.md): A typed notice that something happened, which routines can respond to independently.
- [Webhook](work/webhook.md): An authenticated web request that carries an event into or out of the workspace.
- [Routine](work/routine.md): A standing instruction to run a function when a trigger fires.
- [Sandbox](work/sandbox.md): An isolated, disposable environment where a run executes code.

## Data

How data arrives, takes shape and stays trustworthy.

- [Connector](data/connector.md): A reusable package that teaches the platform to communicate with one outside system.
- [Connection](data/connection.md): One configured, authenticated account in an outside system.
- [Dataset](data/dataset.md): A named table of any kind, with a declared grain and known columns.
- [Raw query](data/raw-query.md): SQL sent straight to the warehouse, with full read access and no governed meaning.
- [Editable dataset](data/editable-dataset.md): A dataset whose rows people and functions create and change directly.
- [Pipeline](data/pipeline.md): A function that produces one or more datasets.
- [Publication](data/publication.md): One complete new version of some or all of a dataset, and the record of what it was built from.
- [Partition](data/partition.md): One independently rebuildable slice of a dataset, usually a period of time.
- [Backfill](data/backfill.md): A request to rebuild a chosen range of partitions.
- [Check](data/check.md): A test of whether a dataset meets an expectation.

## BI

What business numbers mean. Built in [Dipper](https://github.com/ask-dipper/dipper).

- [Query](bi/query.md): A reusable question about data, independent of its presentation and results.
- [Cube](bi/cube.md): The business meaning of one dataset: its metrics, dimensions and joins, in one file.
- [Dimension](bi/dimension.md): A governed qualitative field of a dataset, used to group or filter.
- [Metric](bi/metric.md): A governed calculation that gives one agreed meaning to a business number.

## App

Where people see data and act on it. Built in [Dipper](https://github.com/ask-dipper/dipper).

- [App](app/app.md): An interface where data comes in, people act on it, and data goes out.
- [Component](app/component.md): A reusable block that displays data, takes input or starts an action in an app or conversation.
- [Dashboard](app/dashboard.md): An app that arranges live measures, charts and controls in a typed layout.
- [Slides](app/slides.md): An app that presents a sequence of pages combining narrative with live or captured results.
- [Spreadsheet](app/spreadsheet.md): An app with a grid of cells for data, formulas and planning.
- [Analysis](app/analysis.md): A notebook app that combines executable cells, explanations and results into a repeatable investigation.
- [Driver tree](app/driver-tree.md): An app that shows how changes in contributing measures affect an outcome.
- [Custom app](app/custom-app.md): An app whose author supplies the interface in code rather than a standard layout.
- [Exploration](app/exploration.md): A temporary investigation of a result in an app or conversation without editing its source.

## Agent

How AI works in the platform. Optional.

- [Agent](agent/agent.md): A configured AI worker that pursues a goal by choosing which operations and functions to call.
- [Conversation](agent/conversation.md): A durable exchange between a person and an agent.
- [View](agent/view.md): What a person has open in the UI, shared with the built-in agent.

## When to stop someone

A guardrail that gets in the way of ordinary work makes people leave. Every rule that stops someone must fit one of the first two rows.

| Situation | The platform | Examples |
|---|---|---|
| It cannot be undone | Asks or blocks | Refunds, sending messages, giving access, erasing data |
| The result would be silently wrong | Refuses, and says how to fix it | Double counting, overwriting someone's edit, replacing new data with old |
| Anything else | Goes ahead, shows a notice and offers a way back | Undeclared reads in a draft, a failed check someone chose to override |

Showing data to the wrong person cannot be undone either, so access and `hide` policies always block. There are two accepted exceptions: [copies](kernel/policy.md#copies) of hidden data, and [raw queries](data/raw-query.md) by people given that permission.

A business can make any notice stricter with a [policy](kernel/policy.md).

For actions, [undo](kernel/operation.md#undo) decides which row applies.

## Writing a spec

- A rule that stops someone names which row above it fits, if that is not obvious.

- Cover one concept per file, and link to others instead of repeating their rules.
- State rules that can be tested.
- Keep vendor and library names out. Those belong in architecture docs, such as the [tool stack](../architecture/tool-stack.md). The [cube](bi/cube.md) spec is the exception, because people write cubes in the tool's own format.
- Put undecided behavior under **Open questions**. When one is settled, turn it into a rule.
- Add or update the term in the glossary in the same change.
