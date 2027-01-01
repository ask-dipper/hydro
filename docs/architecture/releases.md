---
spec: releases
status: draft
summary: "Build Dipper once and promote the same build through beta, nightly and stable."
---

# Releases

A release updates the platform. A business [publishes changes](../concepts/kernel/change.md) to its workspace independently. Building an app, adding a connector or changing a policy never needs a platform release.

## Channels

| Tag | When it moves | What it points to |
|---|---|---|
| `stable` (default) | At most once every seven days, with maintainer approval. Skip the week if nothing is ready. | A nightly that passed upgrade and recovery tests and has reviewed release notes |
| `nightly` | Once per night, after the overnight suite passes | The beta selected at the start of that night's tests |
| `beta` (bleeding edge) | As soon as a newer build on `main` passes | The newest commit in main's history with a successful build and all required pull request and post-merge checks |

Beta is the fastest channel, not a preview branch for the next stable version. A failed build leaves the previous tag in place. A slow older build cannot overtake a newer one just because it finished last.

For example, beta points to A at midnight. B passes at 01:00 and becomes beta. At 04:00 the overnight tests for A pass. Nightly gets A, not B. Stable stays where it is until a maintainer promotes a tested nightly.

## Tags and artifacts

- Give each build an immutable identifier, `sha-<full commit SHA>`. Record its artifact digests and test results in a release manifest. Never replace a published build.
- `beta`, `nightly` and `stable` are moving distribution tags, not branches. Promote the exact tested artifacts by digest. Do not rebuild them for a different channel.
- Each stable release also gets a permanent Git tag `vMAJOR.MINOR.PATCH` and release notes. List the changes since the previous stable, required migrations, compatibility and recovery instructions.
- Serialize promotions and recheck eligibility before moving a tag. An interrupted promotion must be safe to repeat. Only the release job can publish, never a pull request job.
- Publish nothing if the build or required checks are missing. Do not cut a new release for an unchanged build.

## Checks

- **Beta:** run the [engineering checks](engineering.md#fast-checks) and post-merge integrations against the exact commit, including real Snowflake, Cube and sandbox tests.
- **Nightly:** run the safety, load and memory suites against one pinned candidate. The experimental Bun run is informational. A safety failure blocks promotion of affected builds on every channel.
- **Stable:** upgrade from the previous stable with representative workspaces and pending runs. Confirm that definitions still validate, waiting work resumes and no outside action repeats. Exercise recovery, then require a person to review the results and notes.

## Installation and recovery

- An installation follows one channel or pins an immutable version. Resolve the channel once per upgrade and show the installed and proposed versions. Moving a tag does not restart a business's server.
- Validate [the workspace](../concepts/kernel/workspace.md#separate-from-the-platform) before upgrading. Do not rewrite its repository as part of installing platform code.
- Keep the previous build available. If a release is faulty, withdraw it from affected channels and point them back to a known good build. This stops new installs of the bad version; it does not roll back an existing database.
- Only downgrade an installation if the old code can read its current state and resume pending work. Otherwise ship a fix or follow [restore recovery](../concepts/kernel/workspace.md#restoring-a-backup). Never silently restore a database to roll back code.

## Upgrade procedure

Notify administrators when a release is available. Upgrades are administrator-triggered initially, even on beta and nightly. Expose the same checks and decisions through the CLI and administrator UI.

1. **Plan.** `dipper upgrade --check` resolves and verifies the candidate without changing live state. Report installed and proposed builds, definition and package compatibility, pending work, database migrations, required disk and memory, backup readiness and whether the previous build can run afterward. Give a downtime estimate when supported by measurements. Name blockers and how to resolve them.
2. **Prepare.** `dipper upgrade` verifies the downloaded artifact, checks for a [recoverable backup](backups.md) and takes an exclusive upgrade lock. Pause new starts and publication. Drain active execution to durable boundaries, not until every human responds. Recheck the plan against the paused state. Never interrupt a dispatch and assume it failed.
3. **Migrate.** Record the exact build, phase and migration checkpoints durably. Apply ordered migrations once. After interruption, inspect committed state and resume the same plan under the lock. Stop for review if the outcome is ambiguous. Keep workers and outside delivery paused.
4. **Verify.** Start the new build with dispatch disabled. Check database and workspace compatibility, dependencies, pinned histories and service health before resuming work. Record the result. On failure, keep work paused and offer only safe recovery paths.

### Compatibility and recovery

Do not downgrade a workspace with a pinned [`unique_when` rule](../concepts/data/editable-dataset.md#one-marked-record-per-combination). An older writer cannot enforce it. Keep older releases offline once a rule is in use.

- **Database:** expand before contracting. Add compatible structures first, backfill in resumable batches outside the downtime window and verify completeness before switching reads. Maintain compatible writes while old code is supported. Remove old structures only when no supported build or pending work needs them. Require human review of database migrations.
- **Workspace:** follow [definition compatibility](../concepts/kernel/workspace.md#definition-compatibility). `dipper validate` reports deprecations. `dipper migrate --preview` shows edits. `dipper migrate` creates a draft, not a database migration or an automatic publication.
- **Pending work:** check pinned definitions, completed step results, decision bindings, action identities and idempotency keys against the new code. Test DBOS workflow patches against existing histories. Preserve conversation versions, exact saved messages and stable prompt prefixes. Do not restart a conversation or replay completed effects to make an upgrade pass. Recheck live permissions on resumption.
- **Rollback:** `dipper rollback` checks the actual schema, data and pending histories against the previous build. If incompatible, explain why and require a corrective release or explicit [restore and reconciliation](backups.md#restoring-production). Never infer downgrade safety from a failed startup.

### Stable upgrade test

Seed the previous stable installation with packages, edited records, audit history, an active conversation, running work and a refund waiting for approval. Interrupt the upgrade during migration and again before health checks finish. Resume each time. Verify unchanged workspace source and conversation prefix, readable history, intact records and one refund after approval. Exercise both a compatible rollback and a refused downgrade. An incompatible pending history must block the upgrade before migration.

## Implementation status

Run [the disposable upgrade proof](../../scripts/upgrade.ts) with `node scripts/upgrade.ts` after a frozen install. It needs Docker, commits `7051e36` and `97558f0` in Git history and their dependencies available offline. The first installation keeps a waiting approval. The second has [a manual settlement](../concepts/work/action-record.md#settling-the-unknown) the older server missed on a waiting duplicate. The first start of this build asks for release even if the old approval is granted. The test declines, restarts with a new request and checks that only the new one reaches the receiver. It also checks that three versions of a record saved before the upgrade are unchanged, then [restores the fields](../concepts/data/editable-dataset.md#restore-earlier-values) of a marked version without copying the decision. This does not exercise the full release process.

The repository has a check workflow only. Before the first release, choose the artifact registry and signing method, add the integration and overnight suites, and test promotion, withdrawal and upgrade on a disposable installation. Passing the tooling tests alone does not make a release.
