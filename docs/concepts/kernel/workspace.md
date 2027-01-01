---
concept: workspace
area: kernel
status: draft
summary: "One business's complete installation: its definitions, data, operational state and people."
---

# Workspace

One business's complete installation: its definitions, data, operational state and people.

## Rules

- A workspace is the boundary for data, secrets, policies and audit history. Nothing is shared across it.
- Each installation serves exactly one workspace, with its own repository, operational store, files, encryption keys and sandbox environment.
- Its state lives in these places:

| Place | Holds | Answers |
|---|---|---|
| Git repository | [Definitions](definition.md), SQL models, tests and supporting source files | What should be true? |
| Operational store | [People](person.md), [records](../data/editable-dataset.md), [runs](../work/run.md), [approvals](approval.md), [audit events](audit-event.md), conversations, encrypted secrets | What happened, and what is waiting? |
| Warehouse (optional) | Rows of [datasets](../data/dataset.md) and their [publications](../data/publication.md) | What do we know? |

- The business owns its stores and can export their contents in open formats.
- A workspace starts without a warehouse. Apps, live records, functions, routines and approvals work without one unless their dependencies need it. Warehouse-backed work explains what to connect rather than returning empty results.
- Data and BI features work with no AI provider configured.

## Separate from the platform

The platform is the same software for every business. Everything particular to one business lives in its workspace.

| | Platform | Workspace |
|---|---|---|
| Holds | The kernel, built-in operations, the web UI, the CLI and the schemas for each kind | Apps, pipelines, functions, connectors, cubes, groups, policies and agents |
| Repository | One, open source | One for each workspace, owned by the business |
| Changed by | Contributors to the project | People and agents in the business, through [changes](change.md) |
| Safeguards | The project's own tests and code review | [Groups](group.md), [policies](policy.md), validation and [approvals](approval.md) |
| Updated by | Installing a new release | Publishing |

- [Packages install editable source](package.md#source-ownership). The business owns the resulting files, including dbt models and Cube definitions. Installed and hand-written files follow the same rules.
- Nobody needs to edit platform code to build something in a workspace. If they do, the platform is missing a feature.
- Nothing in a workspace can change the platform or loosen its rules. Workspace code runs in a [sandbox](../work/sandbox.md) and reaches the platform only through [operations](operation.md).
- The platform contains nothing about a particular business, including names, metrics or special cases.
- The workspace repository works with any Git host, or none. Approvals happen in the platform, so they do not depend on a host's review features or on anyone having an account there.
- The workspace records which platform release it was last validated against. An upgrade validates every definition first, and stops with a list of problems if any would break.

## Restoring a backup

A restored operational store has forgotten recent work, but refunds sent since the backup still happened.

- Platform-managed restores enter **recovery** before work resumes. Routines, pipelines and outside actions stay paused across restarts. People can read once access is verified and edit records once recovery has caught up.
- A separately restored store cannot reliably identify itself. Before starting it, an administrator must isolate the previous writer and explicitly select recovery. Ordinary restarts do not ask a restore question.
- Show the potential loss window and known affected connections. Reconcile publications if a warehouse is connected. The restored store alone cannot list everything that happened after the backup.
- Invalidate restored sessions and delegated grants. Review access changes and revoked credentials that may have been lost. Show unresolved outcomes in the administrator's [inbox](inbox.md).
- An administrator ends recovery after checking those outside systems. The decision is recorded.
- Ending recovery sends nothing by itself. Actions that were waiting or being sent become `unknown`, open approvals must be asked for again, and missed routines are listed for someone to choose.
- Test copies must start isolated in recovery without live credentials or outside delivery.

### Headless recovery

The [external procedure](../../architecture/backups.md#reviewing-an-external-restore) is for test actions. The host declares the restore before starting any listener. All sign-ins, device requests, tokens, agent grants, standing allowances and open draft authorizations end. Only the designated active administrator can sign in to review. Their review session is scoped to that incident. They can inspect the window, known accounts and active people, suspend someone else, check the inbox and record findings under ordinary access and policy checks. No MCP access in recovery.

Treat every unresolved action as `unknown` **on entry**. Withdraw pending inputs and prior approval of unfinished actions. Retain the last recorded state and attempts: zero is possible if the actual send was after the recovery point. More than one waiting request may share the same overlap key. Each needs its own evidence. Require all findings before the administrator releases the pause, rather than allowing a new send while an older outcome is unknown. A new action needs a new request and all current decisions. A verified previous effect still counts toward overlap.

## Definition compatibility

- Patch and minor releases keep existing definitions working. Only a major release may remove a deprecated format, after advance notice and a documented migration path.
- Validation identifies deprecated syntax separately from errors. Preview the proposed edits, then create a draft [change](change.md) for review, testing and publication. Installing a release never rewrites workspace files.
- Block an upgrade that cannot safely continue pending work. Identify the affected runs, decisions or conversations and explain what must change before retrying.
