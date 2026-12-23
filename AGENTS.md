# Working on Dipper

Read [README.md](README.md) and the Principles tab of [the roadmap](docs/map/index.html) first. The roadmap is the single plan. Use Progress to choose the job and the Build guide for its next demonstrable step. Proposed commands are not implemented features.

Refer to roadmap work by job, then stage and item number as shown on the Progress tab. For example, "Hide a sold-out product, 4.8" is stage 4, item 8: "Who may say yes?". Item numbers run on across a job's stages. Build guide steps are numbered separately, so call them "Build guide step 7".

## Design rules

- Make every operation available to people and agents through an understandable CLI. Put results on stdout, errors and usage on stderr, and exit non-zero on failure.
- Keep jobs and business definitions in plain, owner-controlled files. Keep service details in connectors and the engine independent of any business, tool, model or database.
- AI is optional and untrusted. Never give agents credentials or let a proposer authorise its own change, except within a permission a person granted in advance. Agents cannot create or widen a permission. Enforce limits and permissions in trusted code, including at execution time.
- Record the evidence, decision and outcome of consequential actions. If the outcome is unknown, say so. Verify or ask; never retry blindly.
- Build only what the current job needs. Map labels are not package names. Prefer the Go standard library and justify new dependencies. Do not inherit architecture or compatibility obligations from archived implementations.

## Work safely

This repository is public. Keep credentials, customer data, private findings and internal discussion out of Git. Use invented data in tests and examples. Local access notes are private and ignored. Never infer write access from permission to read. Use isolated practice systems for writes. Do not run models, publish or release without permission.

- Run `just setup` once per clone. Never bypass the hook. If it blocks a commit, remove the secret.
- Prefer end-to-end CLI tests in temporary directories. Test failure and recovery as well as success. Use unit tests for cases hard to reach from the CLI.
- Run `just fmt` for Go formatting and `just check` before calling work done. Fix lint findings rather than hiding them.
- Record user-visible changes under Unreleased in [CHANGELOG.md](CHANGELOG.md). When a job advances, update [progress.js](docs/map/progress.js) with the date and evidence. Done requires a passing test. Keep examples, agent trials and demonstrated business value distinct.
