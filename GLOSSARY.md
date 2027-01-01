# Business operating system

The shared language for a platform that holds a business's current state, its history and the guardrails around acting on it. Behavior is specified in [docs/concepts](docs/concepts/README.md).

## Kernel

**Workspace**:
One business's complete installation, including its **Definitions**, data, history and people.
_Avoid_: Tenant, organization, account, project

**Object**:
Anything in a **Workspace** that has its own **Address**.
_Avoid_: Entity, resource, item, asset

**Endorsement**:
A **Group**'s statement that it stands behind a particular version of a **Definition**.
_Avoid_: Permission, approval, popularity

**Address**:
The permanent identifier of an **Object**, made of its kind and name, such as `metric/orders.net_revenue`.
_Avoid_: ID, path, URN, slug

**Definition**:
A text file that declares an **Object**.
_Avoid_: Config, resource, manifest

**Package**:
A versioned collection of **Definitions** and their supporting files that a business can install and edit in its own **Workspace**.
_Avoid_: Plugin, extension, template

**Change**:
A proposed edit to one or more **Definitions** that takes effect only when published.
_Avoid_: Revision, pull request

**Operation**:
A built-in action of the platform, as opposed to a **Function**, which a **Workspace** defines.
_Avoid_: Command, endpoint, API call

**Eligibility**:
Whether current business conditions allow a **Function** to run for a given input, independently of who may run it.
_Avoid_: Permission, approval, authorization

**Effect**:
The reach of an **Operation**, **Function** or **Action**: it reads, changes the **Workspace**, or changes something outside it.
_Avoid_: Side effect, risk level

**Undo**:
The **Action** or **Operation** that fully reverses another. Some have none.
_Avoid_: Rollback, revert, compensation

**Principal**:
An identity that can act in a **Workspace**: a **Person**, an **Agent** or a **Service**.
_Avoid_: User, actor, account

**Person**:
A human who can sign in to a **Workspace**.
_Avoid_: User, member (except of a **Group**), account

**Service**:
A non-human identity for work that belongs to the **Workspace**, not to one **Person**.
_Avoid_: Bot, service account, system user

**Group**:
A named set of people and **Services** that share access.
_Avoid_: Team, role

**Budget**:
A rule for how much of a resource may be consumed over a period and what happens at each threshold.
_Avoid_: Execution limit, usage

**Policy**:
A guard that hides data, blocks something or requires **Approval** or **Confirmation**. It limits access and never gives it.
_Avoid_: Permission, guardrail, ACL

**Approval**:
A person's decision on one exact proposed action.
_Avoid_: Sign-off, review

**Confirmation**:
A **Person**'s go-ahead for an action that an **Agent** or **App** prepared for them, given once or always.
_Avoid_: Approval, consent, prompt

**Recovery**:
The state of a **Workspace** after a backup is restored, when routines, pipelines and outside actions are paused.
_Avoid_: Safe mode, maintenance mode

**Inbox**:
A person's list of decisions, requests and suggestions they can act on across a **Workspace**.
_Avoid_: Activity feed, notification log

**Feedback**:
A person's reaction, correction or suggestion about a specific answer, result or **Object**.
_Avoid_: Ticket, review

**Observation**:
An inference from permitted **Workspace** activity, supported by evidence but not established as a business rule.
_Avoid_: Fact, instruction, hidden memory

**Context**:
Written business knowledge that attaches to **Objects** and informs the people and **Agents** using them.
_Avoid_: Memory, knowledge base, docs, note

**Secret**:
A credential held by a **Workspace** and referred to by name.
_Avoid_: Key, password, token

**Audit event**:
A permanent record that a **Principal** attempted or completed something.
_Avoid_: Log, activity, history item

## Work

**Function**:
A reusable action defined in a **Workspace**, made of one or more **Steps**.
_Avoid_: Workflow, task, job, capability

**Step**:
One unit of work inside a **Function**.
_Avoid_: Task, node, stage

**Action**:
Something a **Connector** or an **App** offers to do, with typed input and a known **Effect**.
_Avoid_: Task, command, button

**Run**:
One invocation of a **Function**.
_Avoid_: Job, execution, task

**Test**:
A repeatable scenario that checks **Workspace** behavior against stated expectations.
_Avoid_: Platform test, check

**Evaluation**:
A **Test** of an **Agent**'s answers or behavior.
_Avoid_: Rating, feedback

**Input**:
A request for information from a person while a **Run** waits.
_Avoid_: Approval, confirmation

**Action record**:
The lasting record of one attempt to change something outside the **Workspace**.
_Avoid_: Intent, outbox entry

**Routine**:
A standing instruction to start a **Run** of a **Function** whenever its **Trigger** fires.
_Avoid_: Schedule, cron job, automation

**Event**:
A typed notice that something happened, which **Routines** can respond to independently.
_Avoid_: Audit event, command

**Webhook**:
An authenticated web request that carries an **Event** into or out of a **Workspace**.
_Avoid_: Trigger, subscription

**Cooldown**:
A period during which a **Routine** or action step suppresses repeated work, optionally for one combination of input values.
_Avoid_: Retry delay, concurrency limit, deduplication

**Trigger**:
A condition that starts a **Routine**, such as a schedule or a matching **Event**.
_Avoid_: Sensor, hook

**Sandbox**:
An isolated, disposable environment where a **Run** executes code.
_Avoid_: Container, VM, worker

## Data

**Connector**:
A reusable package for communicating with one kind of outside system, such as Shopify.
_Avoid_: Integration, plugin, source

**Connection**:
One authenticated account reached through a **Connector**, such as Acme's Shopify store.
_Avoid_: Connector, credential, integration

**Personal connection**:
A **Connection** to one **Person**'s own account, which only they can share.
_Avoid_: Private connection, linked account

**Stream**:
A set of records a **Connector** can read into a **Dataset**.
_Avoid_: Source, feed, resource

**Dataset**:
A named table of any kind, with a **Grain** and known columns.
_Avoid_: Model, source, bare "table"

**Raw query**:
SQL sent straight to the warehouse, with full read access and no **Governed** meaning.
_Avoid_: Direct access, ad hoc SQL

**Editable dataset**:
A **Dataset** whose rows people and **Functions** create and change directly.
_Avoid_: Table, form data, app database

**Record**:
One row of an **Editable dataset**.
_Avoid_: Entry, item, document

**Publication**:
One complete new version of some or all of a **Dataset**.
_Avoid_: Snapshot, release, materialization

**Grain**:
What one row of a **Dataset** represents.
_Avoid_: Granularity, level

**Pipeline**:
A **Function** that produces one or more **Datasets**.
_Avoid_: DAG, ETL job, flow

**Partition**:
One independently rebuildable slice of a **Dataset**.
_Avoid_: Chunk, segment, shard

**Backfill**:
A request to rebuild a chosen range of **Partitions**.
_Avoid_: Replay, reload, historical sync

**Check**:
A test of whether a **Dataset** meets an expectation.
_Avoid_: Test, validation, monitor

**Lineage**:
The path from outside systems through **Datasets** to everything that uses them.
_Avoid_: Dependency tree, provenance

## BI

**Query**:
A reusable question about data, independent of its presentation and results.
_Avoid_: Metric, dataset

**Snapshot**:
A result or set of results captured at a particular time, with its sources and versions.
_Avoid_: Publication, live query

**Cube**:
The business meaning of one **Dataset**: its **Metrics**, **Dimensions** and joins.
_Avoid_: Semantic model, data model, explore

**Dimension**:
A governed qualitative field of a **Cube**, used to group or filter.
_Avoid_: Attribute, property, category

**Metric**:
A governed calculation, owned by a **Cube**, that gives one agreed meaning to a business number.
_Avoid_: Measure, KPI, value field

**Governed**:
Defined once in the **Workspace** and used with the same meaning everywhere.
_Avoid_: Official, trusted, certified

## App

**App**:
An interface where data comes in, people act on it, and data goes out. A dashboard is an **App** that mostly shows data.
_Avoid_: Dashboard (as a separate thing), report, site, tool

**Dashboard**:
An **App** that arranges live measures, charts and controls in a typed layout.
_Avoid_: Report (as a separate kind)

**Slides**:
An **App** that presents a sequence of pages combining narrative with live or captured results.
_Avoid_: Presentation (as a separate kind)

**Spreadsheet**:
An **App** with a grid of cells for data, formulas and planning.
_Avoid_: Worksheet (for the whole app)

**Analysis**:
A notebook **App** that combines executable cells, explanations and results into a repeatable investigation.
_Avoid_: Notebook (as a separate kind)

**Driver tree**:
An **App** that shows how changes in contributing measures affect an outcome.
_Avoid_: Metric tree, KPI tree

**Custom app**:
An **App** whose author supplies the interface in code rather than a standard layout.
_Avoid_: Plugin

**Exploration**:
A temporary investigation of a result in an app or conversation without editing its source.
_Avoid_: Analysis (for temporary exploration)

**Component**:
A reusable block that displays data, takes input or starts an action in an **App** or **Conversation**.
_Avoid_: Widget, tile, card

## Agent

**Agent**:
A configured AI worker that pursues a goal by choosing which **Operations** and **Functions** to call.
_Avoid_: Bot, assistant, copilot

**Conversation**:
A durable exchange between a **Person** and an **Agent**.
_Avoid_: Chat, session, thread

**Turn**:
One stretch of an **Agent**'s work in a **Conversation**, from a message to its answer.
_Avoid_: Run, response, cycle

**View**:
What a **Person** has open in the UI, shared with the built-in **Agent**.
_Avoid_: Screen state, page context, session
