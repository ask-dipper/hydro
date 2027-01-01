---
concept: definition
area: kernel
status: draft
summary: "A YAML file, or a Markdown file with YAML frontmatter, that declares one thing in a workspace."
---

# Definition

A YAML file, or a Markdown file with YAML frontmatter, that declares one thing in a workspace.

## Shape

```yaml
kind: app
type: dashboard
name: weekly_sales
title: Weekly sales
description: Net revenue by channel for the last seven days.
owner: group/finance
# fields specific to the kind follow
```

## Rules

- One file declares one [object](object.md). `kind` and `name` form its address, such as `app/weekly_sales`. Metrics and dimensions are the exception: they are declared inside their [cube](../bi/cube.md).
- Cube files use their tool's own format, so they have no `kind` field. Every other YAML file uses ours.
- Names are lowercase `snake_case` and unique within a kind.
- Every kind has a published schema. An invalid file cannot be [published](change.md).
- Code and SQL sit in their own files, and the definition points to them.
- Definitions never contain secret values, personal contact details, or operational state such as run status.
- Git is the version history. A run records the commit it used. The local installer takes a repository root, reads committed YAML blobs under `definitions/` and pins the starting commit at `refs/dipper/versions/<commit>`. Keep these refs when backing up or moving the repository. Installation and publication leave the current branch, index and checkout alone.

## Check before installing

`pnpm --silent serve validate REPO` checks a repository before installation, with the installer's own validators and the definitions committed at `HEAD`. It ignores uncommitted work, needs no database, settings or network, and writes nothing, not even the version ref. It requires at least one person in `group/admins`. Exit 0 or 1 gives one JSON object. Wrong usage prints instructions and exits 2.

- Success (0): `{"ok":true,"revision":"<commit>","definitions":7}`.
- Failure (1): `{"ok":false,"revision":"<commit>","problem":{"code":"shape","message":"Unexpected property","file":"definitions/orders.yaml","line":3}}`. Fix the first problem and check again. `code` is `repository`, `yaml`, `shape` (one file does not match its schema) or `contract` (definitions disagree, such as an `acts_on` overlap). `revision` is null when there is no readable commit. `file`, `line`, `column`, `yaml` and `other` appear when known.
- Messages state platform rules. They omit definition values, Git output and the repository path. Keep sensitive information out of filenames.
- Validation does not check accounts, live connections or an existing database. Installation still needs a provisioned administrator.

## Open questions

- How does a rename keep links to past runs and audit events?
