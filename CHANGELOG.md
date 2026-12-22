# Changelog

Changes a user would notice. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- A file in `routines/` becomes a `dipper` command that suggests ad budget changes. It can't make them yet. Try it in [examples/ad-budgets](examples/ad-budgets/README.md).
- Limits on ad budget changes: `max_change` and `never`. Set them on a connection for every routine, and tighten them in a routine.
- `dipper help` lists the routines in the current folder.
- `dipper version` prints the version.

[Unreleased]: https://github.com/ask-dipper/dipper/commits/main
