---
spec: backups
status: draft
summary: "Protect workspace state, verify backups by restoring them and reconcile outside actions before resuming work."
---

# Backups and disaster recovery

During [installation](deployment.md), the administrator chooses a separate backup destination and a recovery profile. Dipper coordinates scheduling, retention, health checks and recovery. Use managed Postgres backups where available. Evaluate pgBackRest for self-hosted Postgres rather than building a backup engine.

## Recovery profiles

| Profile | Postgres protection | Retention | Target maximum data loss | Target time to restore service |
|---|---|---|---|---|
| Simple | Daily backup to separate storage | 7 daily backups | 24 hours | 1 hour |
| Production (recommended) | Base backups and continuous log archiving for point-in-time recovery | 30 days | 5 minutes | 30 minutes |

These are targets to verify with the actual installation, not guarantees. Measure time to safe service in recovery mode separately from time to reconcile outside systems. Neither includes [replacing a failed host](engineering.md#when-a-server-dies). Do not advertise point-in-time recovery without a complete, tested backup chain.

## What to protect

- **Postgres:** include operational records, editable data, conversations, audit history, encrypted credentials, pending deliveries and durable execution state. Restore the kernel and execution engine to a consistent point.
- **Workspace repository:** keep an independent copy of Git history, including versions pinned by waiting runs. A working checkout is not a backup.
- **Files:** back up local files or retain independently recoverable object versions, including snapshots and run outputs. Keep a recovery manifest with the database recovery point, platform version, required commits and file versions. Report gaps rather than silently substituting today's files.
- **Keys:** encrypt backups and restrict access. Protect the recovery keys separately from the backup destination. Verify the administrator can recover them without relying on the installation being restored.
- **Warehouse:** the business owns Snowflake recovery and retention. When connected, reconcile publications against the warehouse rather than assuming it rolled back with Postgres.

## Administration and verification

```sh
dipper backup
dipper backup list
dipper backup verify
dipper restore --to 2026-12-29T14:30:00Z
```

The CLI and administrator UI show the latest successful backup, latest recoverable point, last verified restore, retention, storage used and recovery gaps. Report failed or overdue backups, broken archive chains and failed verification in the administrator's [inbox](../concepts/kernel/inbox.md). Expose health independently to external monitoring because the installation itself may be down.

A successful upload is not a verified backup. Periodically restore into an isolated environment with production network access, live credentials, workers, triggers and outside delivery disabled. Check database integrity, pinned definitions, file availability and a sample of records. Measure recovery time and record the result before destroying the copy.

## Disposable restore check

Run `node scripts/restore-proof.ts` with Git, Docker and the local Postgres test image. This backs up a synthetic installation under a repeatable-read snapshot while a refund waits. It saves its database and Git refs, approves one refund at a loopback shop, then stops the original server. It restores into an isolated container without networking, checks row counts and fingerprints, verifies the pinned definitions and compares the shop's receipts with the recovered state. A payment after the snapshot is missing from the copy. Neither an intact dump nor a waiting approval proves that an action was never sent.

This is an operator exercise, not a backup destination. It creates unencrypted temporary files and destroys its own copies. It does not start the restored service, fence a different host, verify sequences, implement point-in-time recovery or cover files and warehouse data. Do not use business data.

## Reviewing an external restore

`pnpm demo:restore` exercises the server procedure with a **separate cold database copy**, a Git mirror and a loopback test receiver. This is independent of the offline dump check. Both databases use the same disposable Postgres instance. The server lock protects one database, not two copies.

For this release, use this procedure only for a disposable installation with test actions. Do not use a business backup, real credentials or an older server binary. A release that predates quarantine does not know to stop. No worker, device endpoint, model or connector runs in review mode.

1. Disable automatic startup. Stop and isolate the previous writer, including its credentials, queue and ability to reconnect. Independently verify the backup, Git pins and the administrator's identity and password. Keep the replacement on an isolated host. Do not start a listener until the next command succeeds.
2. Set only the replacement's `DIPPER_DATABASE_URL`, a strong new `DIPPER_AUTH_SECRET` and `DIPPER_WORKSPACE` (the restored repository). Remove **all** provider, model and test connection settings. On the host, run `pnpm serve quarantine ADMIN REVISION SNAPSHOT_UTC`. Supply the administrator's person name, full active commit and the earliest possible recovery point in UTC, for example `2026-12-30T10:00:00Z`. The server cannot verify the operator's timestamp against the original. If interrupted, repeat this command. Run it for **every new restore**, including a backup taken during recovery. That records a new review ID, extends the window to include the previous one, ends sessions again and retains settlements.
3. Run `pnpm serve review`. It verifies the active definitions and the pins of action versions. In a second terminal use a new private `DIPPER_HOME` and the printed loopback `DIPPER_URL`. Run `pnpm dipper login EMAIL`, then `pnpm dipper recovery show`. Compare active accounts and groups against independent records. Suspend a person with `pnpm dipper person suspend --input '{"person":"NAME"}'` before allowing ordinary sign-in. If the reviewer may have lost authority, stop here. No reactivation, group editing or self-suspension is available during review.
4. Check **all** outside accounts for the entire loss window, including accounts and actions absent from the copy. `pnpm dipper inbox list --input '{"section":"settlements"}'` lists visible uncertainties. Use `pnpm dipper action show --input '{"run":"RUN_ID"}'` to match the outside key, account, payload and receipt. Use [action.settle](../concepts/work/action-record.md#settling-the-unknown) with fresh proof, the actual outcome and an evidence reference. No invented dispatch time or attempt. If the outcome is unknown, there are missing requests, access is uncertain or any blocker remains, stay in recovery. After an ordinary review crash, run `pnpm serve review` again.
5. Only when reconciled, run `pnpm dipper recovery resume --input '{"recovery":"REVIEW_ID","evidence":"sandbox/reconciliation-1","writer_isolated":true,"access_reviewed":true,"no_missing_requests":true}' --key REVIEW_KEY` with the actual review ID, evidence reference and a new key. Inspect the summary and give fresh proof. These are human attestations. Dipper cannot verify an outside writer is fenced. The command releases the pause without starting workers. Inspect `audit list`, stop review, then restart separately with `pnpm serve` and the checked test connections. Sign in again. Use `action show` and `run show` to verify settled work.

This does not reconcile warehouse, record or service work, a pending administrator replacement, or saved conversations. Those installations remain blocked from resuming. Managed backup, automatic restore entry, cross-host fencing, password reset, handling requests absent from the copy and production recovery are still open.

## Restoring production

**A restore outside Dipper is not automatically detected.** Before restoring with database or hosting tools, disable automatic startup and isolate the previous writer, including its ability to reconnect or send. Start the replacement explicitly in recovery, never as an ordinary restart. A database lock cannot coordinate independent copies. If the previous writer cannot be isolated, do not enable dispatch on the replacement.

1. Show available recovery points, the selected backup and the potential loss window. Require explicit administrator confirmation. Stop the previous writer and restore into a separate target before switching over.
2. `dipper restore` must set [recovery mode](../concepts/kernel/workspace.md#restoring-a-backup) before enabling workers or live credentials. For an external restore, the administrator must set it explicitly. Preserve the pause across interrupted restores and restarts.
3. Compare definitions, files, record edits, pending events and decisions with surviving evidence. Reconcile warehouse publications if configured. Use outside records to check the entire potential loss window, including actions absent from the backup. List what remains unknown and direct administrators to check outside systems.
4. Invalidate restored sessions and delegated grants. Review access changes and credential revocations that the restore may have undone. Do not reuse stale approvals.
5. Surface unresolved outcomes in the inbox and require a recorded administrator decision to resume. Resuming never automatically replays uncertain actions or missed routines.

## Acceptance scenario

Back up at 10:00, issue a refund at 10:15, and restore to 10:00. The shop still shows one refund. Before any retry, the administrator sees the gap and can reconcile it. Verify that a restored test copy cannot send, the old production writer cannot resume sending and the shop count stays at one. Repeat without a warehouse and with an administrator explicitly starting recovery after an external restore.
