---
spec: deployment
status: draft
summary: "Install one workspace on infrastructure the business owns, with optional warehouse and AI connections."
---

# Installation and deployment

One installation serves one [workspace](../concepts/kernel/workspace.md). Each has its own configuration, Git repository, Postgres database, encryption keys, file storage and sandbox environment. A host running several businesses must provision separate installations, not switch workspaces inside one server.

## Deployment profiles

These are configurations of the same software, not editions. Docker Compose and prebuilt, versioned container images are the default. Follow a [release channel](releases.md) or pin an immutable build. No hosted control plane, licensing server or remote Git host is required.

| | Local evaluation | Self-hosted production | Scaled production |
|---|---|---|---|
| Host | macOS or Linux | One Linux server | Separate Linux machines |
| Postgres | Container | Local or managed, with backups | Managed with failover |
| Files | Local directory | Local or S3-compatible storage | S3-compatible storage |
| Sandboxes | Docker for trusted development | gVisor | Dedicated gVisor workers |
| Server | One active process | One active process | One active process with a [standby](engineering.md#when-a-server-dies) after failover is proven |

Use [automatic resource sizing](resources.md) unless an administrator overrides it. Only the sandbox service can control the container runtime. Production must not silently fall back to development isolation. For a database restored outside Dipper, follow the [manual recovery procedure](backups.md#restoring-production) before starting the server. An ordinary restart cannot detect a restored copy.

## Try it from the source checkout

Use Node 26, pnpm, Git, a POSIX shell and local Docker. Run in a trusted checkout with synthetic data only. The test installation copies two fixed, secret-free files into the Cube container. They must be readable there even from a private checkout. The source permissions never change.

```sh
pnpm install --frozen-lockfile
docker pull postgres:18.7
docker pull cubejs/cube:v1.8.50
pnpm try
```

Leave that terminal open. In a second terminal, paste the printed commands from `cd` through the last `pnpm` line. They select the temporary server and signed-in CLI profiles for this run only. They include `status`, `query run`, `app run`, `run list`, `query explain` and `audit list`. The [explanation](../concepts/bi/query.md#trace-an-answer) uses the trace of the startup read. Both days should point to the listed load. The saved question and the app should agree: web only, $70 against $100; with point of sale, $120 against $120. The test shop and orders are fixtures. The CLI, server, Git repository, Postgres and Cube are real. The publication is a test installation on Postgres. No warehouse, remote shop or model is required.

To inspect a notification, start with `pnpm try --alert` instead. The fixture signs in as its test administrator, enables [one daily check](../concepts/work/routine.md#scheduled-comparison-on-a-test-installation), advances the test clock from 07:59 to 08:00 Denver, checks one receipt and pauses the schedule before printing the commands. No AI or external destination. The service sees web only. Look for `paused` in `routine list`, `requested` and the 30% drop in `routine history`, then `happened` and one attempt in `run show`. Match the run ID to the `service/monitor` audit event. Only the routine and day went to the loopback receiver.

To try chat instead, pipe a key from a secret manager to `node scripts/try.ts --openai-stdin` in place of `pnpm try`. OpenAI gpt-4.1-mini receives your prompts, the demo instructions and tool results and bills your key. Keep all input synthetic. The shop is disconnected after loading. The accounts are for exploration only. You don't have their passwords for fresh decisions.

Press Ctrl+C in the first terminal and wait for `Cleaned up.` The playground stops after four hours. Start over if midnight passes in Denver or a container dies. A forced kill of the playground itself can leave an empty Docker network and temporary files behind. This does not install or update a persistent workspace.

## Create a workspace repository

```sh
pnpm --silent serve init "/path/to/new workspace" maya_chen
```

This is the first piece of [`dipper init`](#setup). It creates the directory, readable only by you, and a Git repository whose one commit defines `group/admins` with that person. It needs no database, settings or network. It creates no account and starts nothing. Next, follow [first start](#first-start-from-an-existing-workspace) and include an account with the same `name`.

- `DIRECTORY` must be an absolute path that doesn't exist yet, in an existing parent. Use the physical path outside the platform repository (`pwd -P` in the parent). No symlinks, `..` components or `.git` destinations. An existing file, link or directory is refused, even when empty.
- Only you or root may own the parents or write to them, at every level. Shared sticky directories are allowed. On macOS use `/private/tmp`, since `/tmp` is a link. Access control lists are not checked.
- `ADMIN_NAME` is lowercase `snake_case`, at most 63 characters. It is a workspace name, not an email address.
- Your Git settings, templates, hooks and environment are ignored. The commit's author is Dipper.
- The result and exit codes match [the preflight](../concepts/kernel/definition.md#check-before-installing): exit 0 with `{"ok":true,"revision":"<commit>","definitions":1}`, 1 with a `problem`, or 2 for wrong usage. Messages omit the path, the name and Git output.
- If setup fails partway, the incomplete directory stays for you to inspect. Dipper never deletes it or resumes in it. Run the command again with a new directory.

To exercise the whole sequence on disposable data, run [`node scripts/from-empty.ts`](../../scripts/from-empty.ts). It checks the new repository, installs and signs in, publishes a table through the CLI, refuses a stale save, restarts, checks the saved row, edits it, restores the original title and checks the audit trail. It then removes the test installation.

## First start from an existing workspace

A host with a **new, disposable Postgres 18 database** and a Git repository can install once and start immediately. Use only test accounts, synthetic records and loopback test receivers. No automatic backups, production isolation or remote access.

1. Check out the platform and install dependencies as above. [Create a workspace repository](#create-a-workspace-repository), or commit the workspace YAML under `definitions/` in a separate local Git repository. Include `group/admins` with a person as a member. Run [the preflight](../concepts/kernel/definition.md#check-before-installing): `pnpm --silent serve validate /path/to/workspace`. It checks the commit, not staged files.
2. Set `DIPPER_WORKSPACE` to that repository root. Supply a fresh database URL in `DIPPER_DATABASE_URL` and a stable, random signing secret of at least 32 characters in `DIPPER_AUTH_SECRET` through the host's secret manager. The database login needs to own an empty database. Keep these settings out of the repository. The default listener is `127.0.0.1:4780`. Set `DIPPER_PORT` to select another local port.
3. Pipe the initial accounts from a private source into `pnpm --silent serve first`. One JSON array of objects with `name`, `email` and `password` (8–128 characters). Include at least one person in the administrator group. Use a pipe, never a command argument, terminal input or committed file.
4. Look for two JSON lines. `installed` reports the committed revision and number of people. It does not mean the service is up. Wait for `url` and the same `revision`. In another terminal, set `DIPPER_URL` to that address and run `export DIPPER_HOME="$(mktemp -d)"`. The CLI refuses a directory that other users can read, which plain `mkdir` usually creates. Run `pnpm dipper login EMAIL`, `pnpm dipper whoami` and `pnpm dipper status`.
5. Stop with Ctrl+C. The server prints `Stopping.` once, takes no new connections and gives work in progress up to 10 seconds. It interrupts idle polling delays, not an active poll or send. Pressing Ctrl+C again does not cut that short. If time runs out it exits with an error, and unfinished runs continue or ask for review after the next start. Restart with **`pnpm serve`**, no accounts on stdin. Use the same database, repository, port and signing secret. `first` refuses an existing workspace, even if the listener failed after installation. Never use either start command on a restored copy: [quarantine it](backups.md#reviewing-an-external-restore).

To install without starting, pipe the same accounts into `pnpm --silent serve install /path/to/workspace`. With either command, [interrupted enrollment](authentication.md#people) may already have saved a credential. Check for an existing installation and use the same account details if you need to finish one. No command replaces a password or an installed administrator.

## Setup

The following is the intended CLI contract, not a working installer yet.

1. `dipper init` creates or connects the business's repository, selects storage, prepares the first administrator and configures [backups and restore verification](backups.md). Offer optional Snowflake, AI provider and [package](../concepts/kernel/package.md) setup. Verify the administrator before exposing the workspace. Package installation opens drafts, not live schedules.
2. `dipper up` starts the required [processes](tool-stack.md#processes), verifies configuration and reports readiness, including which optional capabilities are unavailable. Repeating setup must not replace keys, erase data or create another administrator.
3. `dipper doctor` checks connectivity, permissions, storage, pending migrations, isolation, restore safety and backup health. Distinguish a deliberately omitted service from a failed configured one. Report fixes without revealing credentials.

Every setup step also supports noninteractive configuration. Deployment settings live outside the workspace repository. Resolve secret references at runtime; never commit credentials or put them in command arguments.

```yaml
workspace:
  repository: /srv/dipper/workspace
server:
  url: https://dipper.example.com
database:
  url: ${DATABASE_URL}
storage:
  type: s3
  bucket: example-dipper
sandbox:
  runtime: gvisor
updates:
  channel: stable
```

`dipper status`, `dipper logs` and `dipper version` inspect the installation. `dipper down` stops it without deleting state. `dipper backup`, `dipper restore` and `dipper upgrade` operate on the installation, not the platform source checkout.

## Optional services

- **No warehouse:** run functions, routines, connector actions, approvals and apps backed by editable records. Warehouse pipelines, publications, metrics and analytical queries require the business's Snowflake account. Support Standard edition. Postgres is not a fallback analytics engine.
- **No AI provider:** ordinary operations, apps and configured data features still work. Model calls require an authorized provider. An external agent can use permitted MCP operations without a built-in provider.
- Identify missing dependencies before starting affected work. Do not silently skip steps, fabricate empty data or mark failed services as healthy. Losing an existing warehouse connection must not be mistaken for a workspace that never had one, especially during recovery.

## Acceptance scenario

On a clean machine, start without a warehouse, AI provider or remote Git host. Create a record, display it in an app and restart. The record survives. A metric query explains how to connect Snowflake. Connect it without reinstalling, publish the record copy and query the metric. Stop the warehouse connection and verify that the live record remains available and the failed dependency is visible in diagnostics.
