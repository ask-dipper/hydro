# Hydro

**Hydro is the headless runtime for work that has consequences.** It lets people and agents ask for a real action, such as a refund, gets the right person's approval, sends it once and keeps a record of what happened.

Hydro is the operational half of [`ask-dipper`](https://github.com/ask-dipper). [Dipper](https://github.com/ask-dipper/dipper) is the other half.

| | Owns |
|---|---|
| **Hydro** | Identity, permissions, policies, approvals, outside actions, editable records, durable work, routines, audit and agent access |
| **Dipper** | Data pipelines, dbt, metrics, dashboards, visual UI and custom analytics apps |

The [architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md) says which project a change belongs in. The two are not connected yet. That is the [current milestone](ROADMAP.md#now).

## Status

**Not ready for production.** Hydro runs on one machine, listens only on the loopback address and sends actions only to a test receiver. Use synthetic data. Expect breaking changes.

| Works in tests and demos | Not built yet |
|---|---|
| Preview, confirm, approve and send one test action | Actions against a real provider |
| Recovery after a crash, without repeating a send that can't be repeated safely | Functions with several steps, and isolated custom code |
| Typed records with versions, conflicts and history | Automatic sync of records to a warehouse |
| Routines a person starts as a service | Routines that start on a schedule or event |
| Scoped, revocable agent access over MCP | Delegated access for Dipper apps |
| Workspace changes that are reviewed, then published | An installer, packaged releases and managed backups |

The [capability audit](docs/capabilities/README.md) has the evidence and limits behind each claim.

## Try it

You need Node 26, pnpm, Git and a running local Docker.

```sh
pnpm install --frozen-lockfile
docker pull postgres:18.7
pnpm demo
```

`pnpm demo` asks for a $50 refund, kills the server while it waits for approval, restarts it, approves the refund and checks that the test shop accepted exactly one. Each demo makes its own temporary workspace and database, then removes them. None needs an account or a key.

| Command | Shows |
|---|---|
| `pnpm demo` | One approved refund across a crash and a retry |
| `pnpm demo:plans` | Two people edit one plan, resolve a conflict and act on the version they reviewed |
| `pnpm demo:mcp` | An outside agent gets limited access, asks for an action and loses access |
| `pnpm demo:chat` | The built-in agent takes a correction mid-conversation, using a scripted model |
| `pnpm demo:restore` | A restored copy is quarantined and checked before work resumes |
| `node scripts/from-empty.ts` | A new workspace from nothing to a saved, restored record |

To run your own test workspace, follow [installation](docs/architecture/deployment.md#create-a-workspace-repository).

## How it works

A business keeps its definitions (people, groups, policies, functions, connections and datasets) as YAML in its own Git repository, called a [workspace](docs/concepts/kernel/workspace.md). Hydro reads a published commit of it and keeps live state in Postgres.

Every request takes the same path, whether it comes from the CLI, the HTTP API or MCP:

1. Hydro checks who is asking and what they may do. An agent never gets more access than the person who delegated it.
2. The request is saved as a [run](docs/concepts/work/run.md), which can wait for [input](docs/concepts/work/input.md), [confirmation](docs/concepts/kernel/confirmation.md) or [approval](docs/concepts/kernel/approval.md).
3. Permission is checked again just before sending. The intent is saved first, so a crash can't hide an attempt.
4. If the outcome is unknown, Hydro retries only when the receiver can recognize a repeat. Otherwise it [asks a person](docs/concepts/work/action-record.md#settling-the-unknown).

| Package | Role |
|---|---|
| [`kernel`](packages/kernel) | Operations, permissions, policies, audit and database access |
| [`work`](packages/work) | Runs, approvals, actions, records, routines and workspace changes |
| [`server`](packages/server) | HTTP API, startup, workers and recovery |
| [`cli`](packages/cli) | The terminal client |
| [`mcp`](packages/mcp) | The MCP server for outside agents |
| [`identity`](packages/identity) | Sign-in and sessions, with Better Auth |
| [`durable`](packages/durable) | Resumes interrupted work, with DBOS |
| [`conversation`](packages/conversation), [`model`](packages/model) | The optional built-in agent and its model calls |
| [`connectors`](packages/connectors), [`data`](packages/data) | Limited reads from outside systems and Snowflake |
| [`publication`](packages/publication), [`calendar`](packages/calendar) | Test dataset publishing, and dates in a named timezone |

**Names:** Hydro was split out of a project called Dipper. Packages use the `@hydro/*` scope; the command is still `dipper` and settings still start with `DIPPER_`. In this repository those names mean Hydro.

## Work on Hydro

`pnpm check` runs formatting, lint, types, package boundaries, docs and tests. It needs Docker. `pnpm fix` corrects formatting and simple lint problems.

- [AGENTS.md](AGENTS.md): rules for changing this repository
- [Roadmap](ROADMAP.md): what is being built now and next
- [Concepts](docs/concepts/README.md) and [glossary](GLOSSARY.md): what each part must do
- [Architecture](docs/architecture/README.md) and [engineering](docs/architecture/engineering.md): how it is built and checked
- [Security](docs/SECURITY.md) and [testing](docs/TESTING.md): the rules for risky changes

## License

[MIT](https://github.com/ask-dipper/hydro/blob/main/LICENSE)
