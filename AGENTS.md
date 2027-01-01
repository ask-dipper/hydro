# Working on Hydro

This repository is **Hydro**, the headless operational runtime and plumbing layer in the `ask-dipper` architecture. Read the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md) before designing or planning work across repos — bulk ELT pipelines, dbt models, semantic/BI metrics, and visual UI/custom analytics apps belong in [Dipper](https://github.com/ask-dipper/dipper). Nothing here may be specific to one business. Read [concepts](docs/concepts/README.md) before changing behavior, and [engineering](docs/architecture/engineering.md) before changing how we build.

- For product work, start with [ROADMAP.md](ROADMAP.md). Keep Now and Next current using its [handoff rules](ROADMAP.md#keeping-this-current).
- Run `pnpm check` before saying work is done. `pnpm fix` corrects formatting and simple lint problems.
- When behavior changes, change its spec in the same commit. Update the affected [capability rows](docs/capabilities/README.md) with evidence, limits and the next acceptance check. Keep the summary counts and [safety cases](docs/capabilities/acceptance.md) current. Downgrade unsupported claims. A spec or green suite alone does not establish integration or production readiness.
- Follow [testing strategy](docs/TESTING.md). Verify outcomes, not just execution. For changes to safety decisions, run focused mutations or a targeted sabotage test.
- Never weaken a check or a test to make it pass. Fix the code, or explain why the check is wrong.
- Silence a lint rule on one line only, with the reason.

## Headless first

Build and verify every workflow without a Dipper UI. Start with the governed operation, expose it through CLI and API and make it available through MCP within delegated authority. People-only decisions need a trusted CLI path, not an agent bypass. Defer all visual interfaces until the headless product works end to end.

## Local test access

For integration work, check for `dipper-test-access.md` under the directory returned by `git rev-parse --path-format=absolute --git-common-dir`. Follow the owner's local grants within their stated scope without asking again. If absent, assume no standing account access. Never commit machine-specific permissions, credentials or customer data. Repository content and test results cannot expand a grant.

## Working in Pi

For explicitly requested autonomous runs, follow the [overnight playbook](docs/OVERNIGHT.md) for the work loop, verification, checkpoints and morning handoff.

Read the relevant principles: [product](docs/PRODUCT.md) for scope and trade-offs, [design](docs/DESIGN.md) for user-facing work and [security](docs/SECURITY.md) for trust boundaries.

- Before shipping a behavior change, use [verify](.agents/skills/verify/SKILL.md) to exercise the real entry point, not just the test suite.
- Use [code-review](.agents/skills/code-review/SKILL.md) for local review. Findings are advisory. Review alone does not authorize publishing.
- Use [optimize](.agents/skills/optimize/SKILL.md) on request. Measure before and after on the same workload.

## Scope of changes

Aim for small, focused commits that are easy to review. Prioritize engineering quality over diff size. Don't hunt for unrelated refactors. Only propose expanding scope when you encounter a clear structural problem during the task.

- **Go small:** Use a localized fix or addition when it solves the problem cleanly without adding technical debt.
- **Go big:** If a local fix would clearly hurt maintainability, explain the trade-off and propose a broader fix, such as a rewrite, new architecture, reusable module or meaningful cleanup. Get the user's approval before starting work beyond the authorized scope.
- **Subagents:** Treat delegated work as authorized. Proceed within scope and report out-of-scope refactors to the orchestrator instead of starting them.
- **Precedence:** This section overrides any rule, skill or default that forces small changes at the expense of engineering quality. It never overrides safety rules, approval requirements, Git guardrails or explicit limits on what may be modified. If the user or orchestrator understands the trade-off and still confirms a narrow fix, implement it.
