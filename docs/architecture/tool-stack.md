---
spec: tool-stack
status: draft
verified: 2026-12-30
summary: "The tools the platform is built on, what each one owns, and what must be proven before we commit."
---

# Tool stack

The tools the platform is built on, what each one owns, and what must be proven before we commit.

Behavior is defined in the [concept specs](../concepts/README.md). If a tool cannot keep a concept's rules, change the tool, not the rule.

**Dipper owns part of this stack.** Loading (dlt), SQL models (dbt), metrics (Cube), the web UI and charts belong in [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). None of them is in this repository. Their rows and sections remain as the reasoning behind the original choice. Dipper decides what it uses now.

## Principles

**[Borrow mature infrastructure. Build the distinctive product.](README.md#build-or-borrow)**

1. **Small to host.** One server should run everything except Snowflake. Add a service only when a library cannot do the job.
2. **The kernel owns authority.** Tools execute work. They do not decide who may do it, and their own permissions and history are not the record.
3. **Tools stay replaceable.** Tool names and tool-specific settings do not appear in [definitions](../concepts/kernel/definition.md), CLI output or operation schemas. There are two exceptions, where the tool's format is the authoring format: SQL models in dbt SQL, and [cubes](../concepts/bi/cube.md) in Cube YAML. Replacing either tool means rewriting those files.
4. **Permissive licenses only.** The project is MIT. Code we ship or depend on must be MIT, Apache-2.0, BSD or similar. Snowflake is the one required commercial service, and the business holds its own account.
5. **AI is optional.** Data and BI work with no AI provider.

## The stack

| Need | Tool | License | It owns | It does not own |
|---|---|---|---|---|
| Kernel, API, CLI | TypeScript on Node 26 LTS | Apache-2.0 / MIT | Operations, policy, approvals, audit | |
| [Authentication](authentication.md) | Better Auth | MIT | Sign-in, credentials and sessions | Workspace permissions and approvals |
| [Observability](observability.md) | OpenTelemetry and Pino | Apache-2.0 and MIT | Traces, metrics and structured logging | Safe fields, correlation, health summaries and audit evidence |
| HTTP | Hono | MIT | Routing | Rules of any kind |
| MCP, as server and client | Official MCP SDK in [packages/mcp](../../packages/mcp/src/index.ts) | MIT | The protocol | Which operations exist, what an outside tool may do |
| Schemas | JSON Schema, checked with Ajv | MIT | Input, output and definition validation | |
| Operational store | Postgres 18 | PostgreSQL | People, records, runs, action records, approvals, audit events, encrypted secrets | Definitions, large data |
| Definitions | Git | GPL-2.0, called as a program | Published versions and history | Drafts, operational state |
| Runs and agent turns | DBOS Transact | MIT | Step recovery, queues, timers, waiting, live streams | The run and conversation records people see |
| AI providers | `@earendil-works/pi-ai` in [packages/model](../../packages/model/src/index.ts) | MIT | One interface to many providers, tool calls, token and cost counts | The agent loop, model choice, spending limits |
| Warehouse | Snowflake, through `snowflake-sdk` | Commercial service; client is Apache-2.0 | Tables, query compute, transactions | The record of who may see what |
| Files | A local folder, or S3-compatible storage | Varies | Staged loads, run outputs, app bundles | Datasets |
| Loading | dlt, or plain Python | Apache-2.0 | Extraction, incremental state, schema changes | Scheduling |
| SQL models | dbt Core with `dbt-snowflake` | Apache-2.0 | Model compilation and ordering | Scheduling, published lineage |
| Metrics | Cube Core | Apache-2.0 | The format of cubes, metrics, dimensions and joins; metric SQL, caching, applying row and column rules | Publishing, the source of access rules |
| Sandboxes | Docker for development, gVisor in production | Apache-2.0 | Isolation and limits | Permissions, secrets |
| Web UI | React and Vite | MIT | Pages | Rules of any kind |
| Charts | Vega-Lite | BSD-3-Clause | Rendering | Metric calculation |

Node packages use pnpm and Python packages use uv. Both commit lockfiles. Keep [workspace dependencies](dependencies.md) separate from the platform. [Engineering](engineering.md) covers the tools for checking code, tests, CI, memory and scale.

## Processes

| Process | Runs | Required |
|---|---|---|
| Server | API, web UI, MCP, kernel, DBOS, conversations | Yes |
| Postgres | Operational store | Yes |
| Sandbox service | Starts sandboxes and the outbound proxy | Yes |
| Cube | Metric queries, on a private network | When metrics are used |
| Data runner | Loads files and builds SQL models | When warehouse pipelines are used |

[Installation](deployment.md) requires neither Snowflake nor an AI provider. Snowflake is the only supported warehouse.

Only the sandbox service can reach the container runtime, since that access amounts to control of the host.

The first version supports one active server process per workspace.

## How the pieces meet

### Operations

Each [operation](../concepts/kernel/operation.md) is declared once in TypeScript. The CLI, HTTP API, MCP tools and reference docs are generated from it.

### Discovery

Start [object search](../concepts/kernel/object.md#discovery) with Postgres full-text search, exact and fuzzy name matching, published descriptions, permitted context, object links and usage statistics. The global command palette (⌘K or Ctrl+K) uses the same operation as the CLI and MCP. Measure missed matches on real workspace questions before adding embeddings.

### Runs

- One generic DBOS workflow reads a [function](../concepts/work/function.md) definition and executes its steps. Workspace functions are never registered as DBOS workflows, so adding one needs no restart.
- Each run stores the Git commit of its definitions.
- The kernel writes its own run record. DBOS tables are private and nothing else reads them.
- The kernel saves each start or wake-up for DBOS in the same transaction as the change that caused it, then delivers it. Each has a fixed ID, so delivering it twice is harmless.
- The [durable adapter](../../packages/durable/src/index.ts) receives opaque run and turn IDs. Persist only progress and deadlines in workflow steps, not customer data or exception text. A step that cannot read or save its state retries with bounded backoff. A failure of the engine itself pauses the workflow for a restart, with an operator warning; it must not mark an interrupted run complete. Ordinary restarts must not exhaust a waiting run's recovery limit.
- Canceling is a kernel rule. DBOS's own cancel is not used, because it would leave an outside action marked `sending` with nobody to classify it.
- DBOS keeps completed steps from repeating. It cannot tell whether an interrupted outside call went through, so the kernel keeps an [action record](../concepts/work/action-record.md) and never resends an unknown one.
- An operation that changes only Postgres saves its edit, result, idempotency key and audit event in one transaction. Publishing a change also writes to Git, so the commit carries the change's ID and a restart can tell whether it was made.
- Actions with a declared [request](../concepts/data/connector.md#requests) are built and sent by the server. Connector code runs in a sandbox and reads through a proxy that compares each request with the declaration.
- Requests are compared by method, path and body template. GraphQL systems such as Shopify send reads and changes to one address, so only the exact query text is accepted.
- For Python or TypeScript SDKs that construct their own requests, enforce [custom network access](../concepts/work/sandbox.md#custom-network-access) at the sandbox boundary. Use the outbound proxy for approved destinations, not a second request-description language. If the SDK signs requests itself, apply the [credential exception](../concepts/kernel/secret.md#direct-credential-exception). Never load SDK code in the server.
- Effect limits and `uses` travel in the short-lived token each sandbox receives. The kernel checks them on every call.

### Events and webhooks

Use Postgres for [events](../concepts/work/event.md), unique delivery keys and pending dispatches. Save them transactionally with their cause. Use the same fixed-ID DBOS delivery path as other starts, independently per subscription. Verify incoming [webhooks](../concepts/work/webhook.md) before accepting them and send outgoing ones through the connector action path. Load-test bursts, duplicate deliveries and recovery before considering a separate broker.

### Conversations

- The [agent loop](../../packages/conversation/src/steps.ts) advances one [turn](../concepts/agent/conversation.md#turns) per DBOS workflow. A step can generate one reply, invoke one tool or check whether a wait is over.
- The kernel keeps the conversation in its own Postgres tables, as the exact messages passed to `pi-ai`. A turn loads them, adds to them and holds nothing in memory afterwards.
- Save a platform ID for each tool request before dispatch. Use it as the idempotency key. Commit the result, receipt, audit event and any new run in one transaction. Replay loads that result instead of making a second call.
- Incoming messages and run completions wake the turn through DBOS. The wake carries no content. The CLI streams changes by polling the owner's protected conversation record. A partial response is provisional until its step commits.
- Keep the initial instructions and tools fixed. Append instruction edits in the next message. Set reasoning effort once for the entire conversation. A per-message effort marker in the provider request can move when the user interrupts a reply, breaking the cached prefix.
- Each request carries the conversation's ID as `sessionId`, which `pi-ai` uses to help providers find the cache.
- The provider adapter makes one attempt, rejects redirects and reports usage without including provider error bodies. It requests at most 4,096 output tokens where supported. It preserves provider-native replies as private strings, never as an object that a database might reorder. OpenAI, Anthropic and Google use API keys rather than personal subscription tokens.
- Record cached and uncached input tokens separately. A restart can repeat an interrupted inference and incur another charge. The trace lists both attempts. Alerts on a falling cached share are still planned.

### Data

- Snowflake is the only supported warehouse. Data can be loaded from other databases, such as BigQuery, through [connector streams](../concepts/data/connector.md#databases). In Snowflake, a "warehouse" means compute. In our docs it means where datasets live, so say "Snowflake compute" for the other.
- Sandboxed loaders write files to a private staging area. They get no Snowflake credentials. Loads from other databases run in the data runner instead, because a proxy cannot add the credential for every database protocol.
- A trusted data runner loads staged files and runs SQL models. Each build uses a Snowflake role granted only the inputs and outputs the [pipeline](../concepts/data/pipeline.md) declared.
- New data is built in a staging schema, checked, then published by copying rows in one transaction. Table changes cannot be part of it, because Snowflake commits each DDL statement on its own.
- The platform signs in with key pairs, using separate Snowflake users for the kernel, the data runner and Cube.
- The [Snowflake adapter](../../packages/data/src/session.ts) signs in to an exact host, disables secondary roles and verifies the account, user, role, compute and empty secondary roles before a read. The platform supplies a fixed query, plain bound values, a row limit and a deadline. Fetch numbers as strings. The role, not the SQL prefix check, must prevent writes.
- The [driver boundary](../../packages/data/src/driver.ts) disables metadata probes, logging and environment proxies. It reaches into the pinned SDK's HTTP client to disable redirects and cap retries. Recheck those internal hooks and [loading tests](../../packages/data/test/driver.test.ts) on upgrade. Refuse partial reads. Cancellation can be unconfirmed. The warehouse timeout must still apply if the client dies.
- Every query carries a tag with its run or conversation ID, so Snowflake cost can be traced to its cause.
- For the [temporary staging proof](../../packages/data/test/stage.ts), run `verifyStage(options, database)` only on an operator-verified disposable development destination. It accepts test names, verifies the live session, writes four synthetic rows to a new session-private temporary table and requires sign-out. Snowflake [does not require permanent table creation rights](https://docs.snowflake.com/en/user-guide/tables-temp-transient) for this. The proof is not exposed as a read or a workspace tool.
- To exercise [publication across sessions](../../packages/data/test/publish.ts), use `verifyPublication(options, database)` only with a verified test user, role, database and compute. It needs schema creation on that database. Allow up to ten minutes per session. It creates a random transient schema with a separate ownership marker and removes only the matching schema after the run. Check the reported name if cleanup cannot be confirmed. A local [driver model](../../packages/data/test/warehouse.ts) tests failure handling without an account.
- The same transaction writes a row to a publications table in Snowflake. The kernel reads that table after a restart to catch up. Each publishing transaction first updates the dataset's row in a control table, which makes a second publisher wait. It then checks the grain and the version being replaced. A lock in Postgres alone would not be enough, because it can be lost while Snowflake is still working.
- dlt keeps its own load position. It must start from the [publication's](../concepts/data/publication.md) checkpoint and not from its last attempt.
- [Records](../concepts/data/editable-dataset.md) live in Postgres. The data runner copies changed ones to Snowflake through staged files, so analysis never queries Postgres.
- The notice about [copies](../concepts/kernel/policy.md#copies) starts simple: it lists hidden input columns and output columns with matching names. Tracing columns through SQL can improve it later.
- The kernel owns [partition](../concepts/data/partition.md) state and decides what to rebuild. dbt orders models within a build.

### Metrics

**Use Cube Core rather than building a semantic query engine.** Storing names, measures and relationships is the small part. Without Cube we would also own SQL generation for grouped measures, filters, time buckets and joins, a SQL interface for analysts, cache isolation and enforcement of access rules across those paths. We already author in Cube YAML. A replacement would need to preserve the supported subset or migrate every workspace and [package](../concepts/kernel/package.md).

Dipper still owns validation, access decisions, safe join directions and versioned publishing. Test the division of work in proofs 3 and 4 [below](#prove-first). Reconsider Cube only with evidence:

- A permitted query gives wrong results or leaks data on Snowflake Standard, and restricting the query or moving enforcement to secure views cannot preserve the promised behavior.
- Running Cube fails the [mixed workload test](engineering.md#250-people) within an agreed resource budget, and measurements isolate Cube as the cause. Measure its processes separately from the platform server.
- Required capabilities become unavailable under a license we can ship.

First try a narrower integration or another existing engine. Build only if those options fail and a prototype passes the same correctness, access and operating tests at lower total cost, including migration and maintenance. A simpler metadata store alone is not a reason to switch.

- [Cubes](../concepts/bi/cube.md) are Cube YAML files in Git. They are the only source for [metrics](../concepts/bi/metric.md), [dimensions](../concepts/bi/dimension.md) and joins.
- Publishing resolves each `sql_table` to its dataset's table and adds the access policy. Nobody edits that output.
- Validation accepts a subset of Cube's format. It refuses JavaScript, Python, Jinja, `sql` in place of `sql_table`, queries inside a member's `sql`, written access policies, and any key it does not know.
- Validation works out which columns each member reads, following references to other members. If it cannot tell, publishing fails, because a `hide` policy could miss that member.
- Every query goes through the kernel, which signs the [principal's](../concepts/kernel/operation.md#who-can-call) identity and groups into Cube's security context.

- A [change](../concepts/kernel/change.md) goes live in Cube as a new version beside the old one. The kernel switches to it only after it compiles and answers a test query. Cached results are kept per version.
- [Joins](../concepts/bi/cube.md#joins) must be `many_to_one` and match the joined dataset's grain. No other kind passes validation.
- Cube itself can answer a query that groups a metric across a join in the wrong direction. The kernel refuses it first, on every route.
- Join aliases need Cube's Tesseract SQL planner. Cube's SQL API reaches aliased members only through views, so publishing generates a view for each cube.

### Restoring

One active server holds a Postgres lock. It coordinates processes using the same database, not independently restored copies. Follow the [restore procedure](backups.md#restoring-production) before reactivating a replacement. Defer the independent restore witness and automatic detection across copies. Neither separate object storage for dispatch nor administrator intervention on ordinary restarts is required.

### Row and column access

Snowflake Standard edition is supported, so nothing may depend on Snowflake's row access or masking policies. Four routes lead to data:

| Route | Who | Enforced by |
|---|---|---|
| Metrics and dimensions | Anyone with access | Cube access policies |
| Ad hoc SQL over modeled data | Anyone with access | The same policies, through Cube's SQL API |
| Dataset reads and data runner builds | Callers with full access to the requested datasets or builds with declared inputs | Scoped Snowflake role grants, not a general SQL endpoint |
| [Raw queries](../concepts/data/raw-query.md) | People explicitly granted `warehouse.query` and separately authorized agents | The kernel, then a dedicated read-only Snowflake role |

- [Groups](../concepts/kernel/group.md) and [policies](../concepts/kernel/policy.md) stay the source of truth. They are compiled into Cube access policies, which can filter rows and hide members.
- Every cube and generated view gets an access policy, and publishing fails without one. Forgetting a rule must not expose data.
- Cube Core matches groups only through its `context_to_groups` setting, which the platform supplies.
- Raw queries go from the kernel to Snowflake and skip Cube, whose SQL API reads only modeled cubes and views. The kernel writes the audit event either way. Use a separate Snowflake identity with only the read role and required compute access, no write-capable secondary roles or side-effecting procedures. Enforce timeouts and spending limits. Do not parse or rewrite arbitrary SQL to simulate row policies, build another permission engine or expose a SQL proxy.
- Raw queries use their own Snowflake user. Its role can read every table and has no right to write or to call procedures, and secondary roles are off. The role keeps them read-only, not a check of the SQL text.
- Cube is never reachable except through the kernel.
- Sandboxes and agents use these same routes. They have no other.

### Custom app code

The [governed path](../concepts/app/app.md#two-ways-to-build-an-app) renders a typed layout. The escape hatch supports a full React app built with Vite from workspace source, not a plugin installed in the platform. Both use the same declared data and actions.

Build custom React components from workspace source as isolated entry points. The SDK mounts them through the same typed bridge as a custom page, never by importing workspace code into the trusted host. Validate messages against the sending frame, declared bindings and current permissions.

Custom pages and embedded custom components run in sandboxed frames on a separate origin. A content security policy blocks other sites, including images, forms and navigation. The page talks to the platform only through messages, which the kernel checks like any other call. How well browsers enforce this has to be tested in proof 2.

## Known constraints

- **Warehouse features require Snowflake.** Only contributors exercising those features need an account. Real warehouse integration tests use a dedicated account with a spending limit.
- **Agents can spend money by querying.** Set statement timeouts and Snowflake resource monitors, and keep agent, routine and app work on separate compute.
- **Cube protects only what goes through Cube.** Tables that are not modeled, and SQL sent straight to Snowflake, get dataset-level access only. Someone with partial access must use modeled data, unless they are given raw queries.
- **Access to a dimension means access to its values.** Cube's SQL API allows any aggregation over a visible dimension, so sensitive columns must be hidden or masked, not merely left out of metrics.
- **Postgres now holds business data.** Losing it loses records people entered, not only history. Backups are part of installation, not an optional extra.
- **Hidden data can be copied.** Someone who can see a hidden column can publish a dataset that exposes it. The platform points this out and does not stop it.
- **Publishing several tables at once has limits.** Row changes can share a transaction. Column changes and table replacements cannot.
- **The agent loop is ours to maintain.** Summarizing, stopping and mid-turn messages take real iteration to get right. Budget for it, and test with saved conversations.
- **An upgrade can break prompt caching.** A new `pi-ai` version, or a reworded instruction of ours, can change what is sent. Pin versions and run the cache replay test before upgrading.
- **Runs and conversations both depend on DBOS.** Keep it behind one internal module.
- **DBOS recovery depends on code versions.** By default a workflow resumes only on the application version that started it. A run or turn may wait days for approval, so we pin one application version and mark each change to a workflow's steps with a DBOS patch. DBOS can move old work automatically, but that is a paid Enterprise feature, so we cannot rely on it.
- **A waiting workflow stays in the server's memory.** Unloading it while it waits is also an Enterprise feature. In the refund prototype, 5,000 waiting runs brought the server to about 200 MB, and about 300 MB after a restart ([measurements](engineering.md#measurements)). Real runs hold more, so measure again with several steps and agent turns.
- **DBOS cannot be bundled.** Ship it as a normal dependency of the server.
- **More than one server needs extra work.** Without DBOS's separate Conductor service, the platform must detect a dead server and recover its runs and turns.
- **The data runner executes SQL written by agents.** Its Snowflake role grants are a security boundary and need their own tests.

## Prove first

Each proof is a small prototype. A failure changes this spec before the tool is adopted. Cases 1–12 are in [core tests](core-tests.md). Cases 13–29 are in the [follow-up review](pressure-test-follow-up.md#where-to-run-these-tests).

| # | Proof | Passes when | If it fails |
|---|---|---|---|
| 1 | Agent turn | A turn streams a reply, starts a run, takes a correction and waits for approval. Killing the server at every step loses nothing and starts no run twice, a lost reply never bypasses confirmation or approval, and the conversation [acceptance scenario](../concepts/agent/conversation.md#acceptance-scenario) passes on two AI providers | Use pi-durable for conversations |
| 2 | Refund | Against a test system that counts accepted refunds, pressure test cases 1–5, 11–20 and 26 pass, including on a server upgraded while a run waits | Build runs on Postgres directly |
| 3 | Load, check, publish | During a load, dbt build and failed check, app queries through Cube only ever see the last good data. Pressure test cases 6, 8, 21–23 and 29 pass at every restart | Publish through views that point at the current version |
| 4 | Metric access rules | Hidden rows and columns stay hidden through metrics, joins, Cube's SQL API, error messages and cached results, on Snowflake Standard. Pressure test cases 9, 10, 18, 23, 24 and 27 pass | Enforce policy in Snowflake secure views |
| 5 | Data runner limits | A hostile SQL model cannot read undeclared datasets, write elsewhere or change its own role | Run each build in a database holding only its inputs |
| 6 | Backfill | The [acceptance scenario](../concepts/data/backfill.md#acceptance-scenario) and pressure test cases 7, 21–23 and 29 pass | Put Dagster behind the data module |
| 7 | Editable records | The [acceptance scenario](../concepts/data/editable-dataset.md#acceptance-scenario) passes, and the warehouse copy matches after a crash | Keep records in an outside system for the first version |

## Left out

| Tool | Why | Reconsider when |
|---|---|---|
| DuckLake, DuckDB | One warehouse is simpler to build and test | Self-hosting without a paid service becomes a goal |
| BigQuery, Databricks, Redshift as the warehouse | Same reason. Data can still be loaded from them | Real users ask, after the first version works end to end |
| A scratch schema in Snowflake | [Editable datasets](../concepts/data/editable-dataset.md) cover tables people make, with checks and history | Developers often need to save large results between queries |
| Dagster, Airflow | Bring a second set of runs, schedules and history | Proof 6 fails, or as a connector for companies already using one |
| Temporal | Adds a server for what a library can do | Runs outgrow one Postgres database |
| Kubernetes | Too much to ask of a small self-hosted install | Offered later as one deployment option |
| Kafka | Batch loads and events fit in Postgres | A real streaming need appears |
| Vector database | Postgres text search is enough for early [context](../concepts/kernel/context.md) | Search quality is measured and falls short |
| pi-durable | Adds a second durable engine, a second store, and one process that must own it. Its README calls it experimental | Proof 1 fails, or forks and subagents become central |
| LangGraph, Mastra | Not evaluated. Likely to bring their own state and workflow model | Our loop costs more than it saves |
| Bun for the server | It works and uses less memory, but DBOS and Snowflake name Node as their requirement. See [Node and Bun](engineering.md#node-and-bun) | Both support it officially |
| Redis | Postgres and DBOS cover queues and state | Measured load requires it |

Keep Snowflake calls inside the data module. Don't build a general warehouse interface until a second warehouse is chosen.

## Open questions

- Does the platform create its own Snowflake database, roles and users, or does an administrator run a setup script?
- Are drafts stored in Postgres or on Git branches?
- Where does the master key that encrypts secrets live on a self-hosted server?
- Can a browser frame reliably tell the platform that a person has clicked or typed inside it?

## Sources

- [`pi-ai`](https://www.npmjs.com/package/@earendil-works/pi-ai), and why we considered [pi-durable](https://github.com/earendil-works/website/blob/main/posts/pi-durable.md)
- Prompt caching: [Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching)
- DBOS: [messages and streams](https://docs.dbos.dev/typescript/tutorials/workflow-communication), [recovery](https://docs.dbos.dev/production/workflow-recovery), [versioning](https://docs.dbos.dev/typescript/tutorials/upgrading-workflows), [bundling](https://github.com/dbos-inc/dbos-docs/blob/main/docs/typescript/integrating-dbos.md)
- Snowflake: [transactions and DDL](https://docs.snowflake.com/en/sql-reference/transactions), [features by edition](https://docs.snowflake.com/en/user-guide/intro-supported-features)
- Cube: [Snowflake](https://docs.cube.dev/admin/connect-to-data/data-sources/snowflake), [security context and access policies](https://docs.cube.dev/docs/data-modeling/access-control/context), [join aliases](https://docs.cube.dev/reference/data-modeling/joins), [security of SQL pushdown](https://cube.dev/blog/query-push-down-in-cubes-semantic-layer)
