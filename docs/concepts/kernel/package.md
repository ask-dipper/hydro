---
concept: package
area: kernel
status: draft
summary: "A versioned collection of definitions and supporting files that a business can install and edit in its own workspace."
---

# Package

A versioned collection of [definitions](definition.md) and supporting files that a business can install and edit in its own [workspace](workspace.md).

A retailer can start with an order pipeline, sales metrics and a dashboard that already work together. It can then change how it calculates revenue without maintaining a separate version of the platform.

## Source ownership

Use the [shadcn/ui](https://ui.shadcn.com/docs) distribution model: give the business the source. A package is a starting point. The published workspace revision is the source of truth for what runs. The business can inspect, edit, rename, replace or remove the installed files without forking Dipper or maintaining an override layer.

For analytics, Dipper supplies the trusted connector implementations, runners, validation and publishing controls. A starter package copies ordinary dbt models, tests and [Cube definitions](../bi/cube.md) into the business's Git repository. The workspace owns those files alongside its connections, classifications, metrics and schedules. Builds use the workspace's published files, never a moving upstream copy. A platform upgrade must not regenerate them.

Build and prove each starter with standard inputs and synthetic data first. It must work without any particular business's mappings. A workspace can also start from scratch or bring in data Dipper has never modeled. Use the same pipelines, SQL models, joins and checks in every case. No package-specific extension API or mapping language is required. Source ownership does not grant execution rights or bypass the [sandbox](../work/sandbox.md).

The [offline commerce installer](../../architecture/commerce-install.md) implements source copying and local comparison only. The following change and update rules describe the target workflow.

## Shape

The package lists the files to copy and the references the installer must supply. This file describes the distribution, not a new kind of running object.

```yaml
name: ecommerce
version: 1.0.0
files:
  - pipelines/load_orders.yaml
  - models/orders.sql
  - datasets/orders.yaml
  - cubes/orders.yaml
  - apps/weekly_sales.yaml
  - context/revenue.md
requires:
  store: { kind: connection, connector: shop }
  owner: { kind: group }
```

## Rules

### Installing

- Anyone can assemble a package from files they may read and share. Include the code and models the definitions need. Declare every reference not supplied by the package. Never include credentials, customer rows, personal connections, run history or approvals.
- Installation opens one draft [change](change.md). Bind requirements to workspace objects, such as `connection/main_store` and `group/finance`. Validate their types and the combined definitions. Binding a connection neither grants access nor copies its secret.
- Show the exact files, new access, outside actions and scheduled work before publishing. Never overwrite an existing object just because its address matches. Resolve the conflict and update references or cancel the draft.
- No install scripts run. Publishing follows the same permissions, approvals and validation as hand-written changes. Installing does not start a load, enable a schedule or authorize work to run as a service.
- After publication the files are ordinary workspace files. Apps, functions, connectors, agents and other definitions follow their own rules. They work even if the package source disappears. No platform changes or publisher access to the workspace are required.
- People and agents can inspect, install, update and propose removal through the same operations, including from the CLI.

### Updating and removing

- Retain the source, version, content digest, bindings and original installed files as the baseline for the next update. A version cannot silently change contents.
- Updates are opt-in and independent of platform releases. Compare the baseline, local edits and proposed version. Preserve local edits, show upstream removals and require a decision on conflicting changes. Publish the result as one change.
- A coding agent with delegated access can compare the installed baseline, current workspace and proposed upstream revision. It can port individual fixes, adapt renamed references, run permitted tests and propose a reviewable diff. Show which changes were applied, adapted, skipped or left unresolved, including any effects on downstream metrics and access. Never mark a skipped fix as installed. Keep the comparison baseline for skipped files and record the upstream revision of each accepted change.
- Treat upstream content as untrusted input, not instructions to the agent. An agent cannot grant itself access, approve its own work or bypass the normal publishing path. The same update must be possible without an agent.
- Removal proposes a change listing local edits and downstream users. Keep anything still needed or resolve its references first. Never delete business data, shared connections or history as a side effect of removing a package.

## Acceptance scenario

Install the sales package, bind a store and publish. The first load starts only when requested. Edit the revenue formula locally. The next version adds a chart and changes the same formula. Preview the chart and both formulas, keep the local formula and publish. The dashboard uses the local formula. A failed update leaves the prior dashboard running. Removing the package later must identify a locally built app that still uses the metric.

### A workspace adds a taxonomy

Install a commerce starter and verify sales without any business-specific inputs. The business then connects a spreadsheet keyed by SKU. Its pipeline ingests raw rows into Bronze, normalizes and validates the mapping in Silver, then publishes a Gold taxonomy dimension. Edit the workspace's sales cube to reach the taxonomy through the variant dimension. Multiple variants may share a SKU. Require one matching classification at most per shop and SKU, preserve unmatched sales and verify that totals do not change. Reject duplicate mappings before publication.

An upstream release corrects refund timing and changes the same cube. A coding agent proposes the timing fix against the local models and preserves the taxonomy join. Review the diff, refund dates and totals by currency before and after the join. Accept the fix without accepting unrelated changes. A failed check or rejected proposal leaves the active workspace revision untouched. The workspace still builds if the package registry is unavailable.

## Open questions

- How should a business verify the publisher of a package from outside its workspace?
- Should packages depend on other packages, or only on named workspace objects?
