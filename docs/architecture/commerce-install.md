# Commerce starter installation

> **Historical reference.** The installer and its source were removed from Hydro when commerce modeling moved to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). The commands below no longer run here. The rules remain useful for designing a general [package](../concepts/kernel/package.md) installer.

Copies the [commerce models](shopify-model.md) into a [workspace](../concepts/kernel/workspace.md) as source the business owns and edits. This is the first, offline slice of a [package](../concepts/kernel/package.md). It writes uncommitted files. It does not open a [change](../concepts/kernel/change.md), run dbt, start Cube, read credentials or connect to anything.

## How it was used

```sh
node packages/metrics/commerce/install.ts install /path/to/workspace
node packages/metrics/commerce/install.ts status /path/to/workspace
node packages/metrics/commerce/install.ts diff /path/to/workspace
```

Add a name after the workspace to use a directory other than `commerce`. `install` and `status` print one line of JSON. `diff` prints text for reading, not a patch to apply. Exit codes: 0 for success, including when local edits exist, 1 for a problem and 2 for wrong usage. Code can call the exported `install`, `status` and `diff` functions. `install` returns the paths of the dbt project and the Cube model.

| Installed path | Contents |
|---|---|
| `transformations/` | The dbt project: models, macros, data tests and the two read-only audits |
| `cube/model.yml` | The Cube definitions |
| `dipper-package.json` | Name, version, content digest and the original text and SHA-256 of each file |

## Rules

- The file list is explicit.
- The workspace must be the physical root of a Git repository. The destination is one new directory inside it. An existing directory, file or link is refused, even if empty. `definitions/` is refused because it accepts [definition files](../concepts/kernel/definition.md) only.
- All source is read before anything is written. Directories and files are created exclusively and the manifest is written last. An interrupted copy has no manifest, so `status` rejects it. The installer never deletes it. A person inspects and removes it.
- `status` and `diff` compare the workspace with its own baseline and work without the original package source. They never follow links. Added files are listed by path, and their contents are never printed. dbt output directories are ignored.
- Commit the manifest with the files. Editing installed files is expected. Editing the manifest is not: a mismatch between its contents and digests is an error. The digests detect accidents, not a deliberate rewrite. They do not identify the publisher.

These checks assume no hostile process is changing the workspace during the copy. Node offers no directory-relative writes to close that gap.

## Not built yet

- Binding required connections, and opening a draft change with the exact files, access and outside actions.
- Updates, upstream comparison and removal. The baseline is stored for them.
- Publishing or running the installed source. It needs a dbt profile named `dipper_commerce`, which the starter does not supply. Permissions and the sandbox must come first.
- Fixed versions. The `0.1.0-draft` contents can still change, so use the digest to identify them.
