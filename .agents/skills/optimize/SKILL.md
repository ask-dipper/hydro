---
name: optimize
description: Profile and improve a Dipper performance metric on demand. Use for measured latency, memory, cost, bundle size or CI duration work, not speculative cleanup.
---

# Optimize against a target

1. Define one outcome, unit, workload, success threshold, experiment budget and guardrails. Use the relevant target in docs/architecture/engineering.md when applicable. If no number was requested, report measured improvement rather than inventing a release requirement.
2. Record the starting revision and local changes, hardware, runtime, fixture size and cache state. Measure the unchanged path repeatedly with the same command. Keep cold and warm results separate. For example, time a full `pnpm check` and inspect its slowest parallel stage. Local wall time is not hosted CI p90.
3. Profile before editing. Identify the dominant wait, allocation or work. Change one cause at a time. Re-run the same workload and compare distributions, not the fastest run. Report sample count, median and range. Only claim a tail percentile with enough comparable samples.
4. Keep an improvement only if it exceeds baseline noise without moving cost elsewhere. Check memory, output correctness, error rate and critical safety guarantees. Never drop coverage, bypass a policy, loosen budgets or hide failed runs. Undo only your own losing experiment, preserving unrelated edits.
5. Stop at the target, budget or lack of evidence. Verify the complete affected journey using the verify skill and run `pnpm check`. Report before and after, commands, trade-offs and remaining bottleneck. Do not schedule recurring work or spend on hosted services without explicit authorization.
