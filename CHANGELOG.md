# Changelog

## [Unreleased]

- Start fresh with a Go template and an [interactive roadmap](docs/map/index.html). The previous CLI and examples are no longer included.
- Add `dipper init` to create a versioned `dipper.json` without replacing an existing one, and `dipper validate` to name its invalid fields.
- Add `dipper run JOB --preview` to show which sold-out products a job would remove from a collection and why the others stay. The rule lives in `jobs/JOB.json`, which `dipper validate` also checks.
- Add `dipper serve` to keep a Shopify token in its owner's process and answer read-only requests for one collection. `dipper inspect store` and `dipper read stock` show what it allows and what it read.
- Add `just demo` to preview the job against an invented store.
