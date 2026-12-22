# Releasing

## Versions

We use [Semantic Versioning](https://semver.org). For `vMAJOR.MINOR.PATCH`:

- **Major:** something people rely on breaks.
- **Minor:** something new.
- **Patch:** only fixes.

Before `v1.0.0`, a breaking change raises the minor version instead. "Something people rely on" covers commands, flags, output meant for scripts, exit codes and file formats.

## Stable

1. In a pull request, rename "Unreleased" in [CHANGELOG.md](../CHANGELOG.md) to the version and date, such as `## [0.1.0] - 2026-01-31`. Add a new, empty "Unreleased" section above it, and update the links at the bottom.
2. Once it's merged, tag that commit on `main`:

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

The [release workflow](../.github/workflows/release.yml) runs CI, builds the archives and publishes them with that changelog section as the notes. It stops if the tag isn't on `main` or the changelog has no notes for it.

For a trial version, use a tag such as `v0.2.0-rc.1`, with its own changelog section. GitHub marks it as a pre-release.

Never move or reuse a published version tag. If a release is bad, ship a new patch.

## Nightly

The [nightly workflow](../.github/workflows/nightly.yml) runs every night at 07:17 UTC and does nothing if `main` hasn't changed. It runs CI, then replaces the files on the single `nightly` pre-release. You can also start it from the Actions tab.

Nightly versions look like `0.1.1-nightly.20260131071700`, using the build time. They sort after the last stable version and before the next one.
