# Workspaces

**A business can keep its definitions in its own Git repository and change them through reviewed, recoverable publications. Cross-kind discovery, package updates, migrations and export are still specifications.**

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Create a workspace repository](../architecture/deployment.md#create-a-workspace-repository) | 4 | [`serve init`](../../packages/server/src/init.ts) makes a private repository with one administrator. [Tests](../../packages/server/test/init.test.ts) cover races and partial failure. The [empty start](../../scripts/from-empty.ts) uses it end to end. It does not select storage, backups or providers. | Complete the full `dipper init` contract noninteractively, then repeat it without replacing keys, data or the administrator. |
| [Check definitions before installing](../concepts/kernel/definition.md#check-before-installing) | 4 | [`serve validate`](../../packages/server/src/validate.ts) reads the commit and reports file and line. [Tests](../../packages/server/test/validate.test.ts) check that values stay private. A recorded rehearsal found a wrong overlap rule at line 4. Reports one problem at a time. | Have a new author fix a seeded multi-file mistake from CLI output alone. Decide whether to report every problem at once. |
| [One workspace per installation](../concepts/kernel/workspace.md#rules) | 3 | The [schema](../../packages/kernel/src/schema.sql) holds one workspace. A [repeated install](../../test/recovery.test.ts) leaves the first intact. Separate host keys, files and sandboxes are not proven. | Run two businesses' installations on one host. Try each one's sessions, secrets, files and database login against the other. All must fail. |
| [Build a second workflow without platform edits](../concepts/kernel/workspace.md#separate-from-the-platform) | 4 | Recorded rehearsals installed nine YAML files in a separate repository with zero platform edits. The [planning fixture](../../test/support/plans.ts) and [tests](../../test/plans.test.ts) cover a similar workflow. No clean machine, warehouse or custom code. | Have an unassisted author deliver a different workflow on a clean host. Record elapsed time, blockers and platform edits. |
| [Typed definitions for supported kinds](../concepts/kernel/definition.md#rules) | 3 | [Registered schemas](../../packages/work/src/definition.ts) and [contract tests](../../packages/server/test/validate.test.ts) cover the built subset. The [loader](../../packages/server/src/version.ts) limits a workspace to 256 files and 1 MiB. Custom code, arbitrary SQL and most specified kinds are absent. | Publish the schema for each kind in a form an author can read offline. Validate one linked example workspace using every supported kind. |
| [Pin versions without touching the checkout](../concepts/kernel/definition.md#rules) | 3 | [Version storage](../../packages/server/src/version.ts) writes Git refs. [Tests](../../packages/server/test/version.test.ts) keep comments, ignore the checkout, survive garbage collection and refuse a moved ref. | Move the repository to another host and Git provider, then resume a run pinned to an old version. |
| [Propose, review and publish a change](../concepts/kernel/change.md#terminal-workflow) | 4 | [Change operations](../../packages/work/src/changes.ts) and [tests](../../test/changes.test.ts) work through the CLI. | Have two real people review and publish through their own sessions on a persistent test installation. |
| [Protect access changes](../concepts/kernel/group.md#gaining-access) | 3 | [Classification](../../packages/work/src/patch.ts) requires an administrator for anything beyond plain functions. [Tests](../../test/changes.test.ts) cover mixed drafts, self-removing policy and racing administrators. [Agents](../../test/delegation.test.ts) cannot publish authority. | Run the whole of [follow-up 14](../architecture/pressure-test-follow-up.md#14-publish-your-own-access-without-approving-anything) for every new kind, with a mutation that misclassifies it. |
| [Activate all files together](../concepts/kernel/change.md#rules) | 3 | A [test](../../test/changes.test.ts) blocks activation after the Git write, restarts and finds one version and one audit event. This covers one server and its database. | Make the metric layer refuse the switch, as in [core case 8](../architecture/core-tests.md#8-publish-a-restriction-that-only-partly-takes-effect). No route may serve the new or hidden column early. |
| [Reconcile concurrent drafts](../concepts/kernel/change.md#rules) | 3 | The implementation [refuses any stale base](../../packages/work/src/patch.ts), which [tests](../../test/changes.test.ts) confirm. This is safe, but stricter than the rule allowing unrelated edits after revalidation. | Publish two unrelated drafts without rebuilding the second, or change the spec to require a rebuild. A removed dependency must still be refused. |
| [Discard, undo or import a draft](../concepts/kernel/change.md#lifecycle) | 1 | No discard, undo or Git import operation was found. The [schema](../../packages/work/src/schema.sql) stores `declined` and `stale`, which the lifecycle omits. A manual reverse edit can be proposed as a new change. | Align the lifecycle with the stored states. Discard a draft, reverse a published change and import an external commit with the importer shown as author. |
| [Find and open any object](../concepts/kernel/object.md#discovery) | 1 | `object.get`, `object.search` and `object.links` were not found. [Context and function reads](../../packages/work/src/guidance.ts) and other per-kind operations exist. [Tests](../../test/context.test.ts) hide restricted context from search and counts. | From one search, follow an orders dataset to its app, function and recent change. A restricted person sees no name, count or changed ordering. |
| [Permanent addresses](../concepts/kernel/object.md#rules) | 1 | Not enforced for definitions. Calling the [patch code](../../packages/work/src/patch.ts) directly removed a function and then accepted the same address again. This was not tried through the server. Only [overlap contracts](../../packages/work/src/schema.sql) outlive deletion. | Delete a function, propose a different one at the same address and expect a refusal. Define how an explicit undo differs. |
| [Rename an object](../concepts/kernel/definition.md#open-questions) | 0 | The spec leaves open how links to past runs and audit events survive. | Decide between redirects and a stable internal identity. Then rename a function and follow an old run to it. |
| [Endorse a definition](../concepts/kernel/object.md#endorsement) | 1 | No endorsement operation or definition was found. Publication approval is a separate decision. | Endorse an app, change its metric and see the endorsement suspended until the same group renews it. |
| [Copy a starter as owned source](../concepts/kernel/package.md#source-ownership) | 1 | Commerce dbt/Cube starter packages moved to [Dipper](https://github.com/ask-dipper/dipper). | Add a Hydro operational package starter and verify offline copy and diff. |
| [Install a package through a change](../concepts/kernel/package.md#installing) | 1 | The [installer contract](../architecture/commerce-install.md#not-built-yet) lists requirement binding and draft creation as not built. | Bind a store and a group, review exact files and access, and publish. No load or schedule may start. |
| [Update or remove a package](../concepts/kernel/package.md#updating-and-removing) | 1 | Upstream comparison and removal are not yet built in Hydro. | Keep a local edit while accepting an upstream fix. Removal must name a dependent object. |
| [Trust an outside publisher](../concepts/kernel/package.md#open-questions) | 0 | Digests detect accidental edits, not who published the files. Package-to-package dependencies are also undecided. | Choose a publisher identity scheme, then refuse a changed package carrying the original name and version. |
| [Move definitions to a new platform format](../concepts/kernel/workspace.md#definition-compatibility) | 1 | The [server](../../packages/server/src/index.ts) validates stored definitions at startup. No validated-release record, deprecation report or `dipper migrate` was found. | Preview a deprecated field's replacement, publish it as a draft and block an upgrade that would strand a pending run. |
| [Export the whole workspace](../concepts/kernel/workspace.md#rules) | 1 | Definitions are already files in the business's Git repository. No export of people, records, runs, audit history or files was found. | Export to documented open formats. Read and count every permitted item without Dipper, and confirm that secrets are excluded. |

## Production bar

Spec requirements come from the linked concepts. Items marked **proposed** need an owner decision.

- **Ownership:** a business can build and run its published revision with the package source unavailable. A platform upgrade changes zero workspace files.
- **Onboarding:** zero platform edits for a new workflow. **Proposed:** three authors outside the build team each publish one within a working day, from documentation alone.
- **Publishing:** kill the server at each step from approval to activation. Readers see the old or the new version, never a mix, with one audit event per activation.
- **Authority:** an unprivileged person or agent gains no access through any kind, including edits, deletions and mixed drafts. No unexplained surviving mutation in this logic.
- **Identity:** a deleted address never points to different work. Old runs and audit events still open after undo, rename and restore.
- **Discovery:** zero hidden names, counts or ordering differences for a restricted caller across CLI, API and MCP.
- **Packages:** install, edit, update and remove one package while preserving every local edit and all business data.
- **Scale:** **proposed:** validate and publish a workspace at the current 256 definition limit in under 10 seconds, or choose a higher limit from a real workspace.

**Missing decisions:** rename identity, undo versus address reuse, automatic reconciliation of unrelated drafts, package publisher trust, dependencies between packages, export formats, and who owns recorded objects created by a service or agent.

## Verify

Use a trusted checkout with Node 26, pnpm, Git and Docker, and no live credentials in the environment. These commands use temporary repositories and disposable databases.

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts
node --test packages/server/test/init.test.ts packages/server/test/validate.test.ts packages/server/test/version.test.ts
node --test test/changes.test.ts test/publication-guards.test.ts test/delegation.test.ts
node --test packages/metrics/test/install.test.ts
node scripts/from-empty.ts
pnpm demo:plans
```

- All test files exit 0 with no failed or cancelled tests.
- `from-empty.ts` creates a repository, publishes a dataset and refuses a stale save.
- `demo:plans` completes in a separate workspace with one accepted test action and no warehouse.

To check a workspace repository without changing it, run `pnpm --silent serve validate /path/to/workspace`. Expect exit 0 and `"ok":true`, or exit 1 and the first problem's file and line.

No command yet verifies object search, permanent addresses, package updates, format migration or export.
