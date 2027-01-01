---
concept: test
area: work
status: draft
summary: "A repeatable scenario that checks workspace behavior against stated expectations."
---

# Test

A repeatable scenario that checks workspace behavior against stated expectations.

Everything a business builds in a workspace should be testable there, including an agent's understanding of the business. An **evaluation** is a test of an agent, not a separate testing system.

## Shape

```yaml
kind: test
name: retail_revenue
agent: agent/analyst
question: What was retail revenue last month?
fixture: ./fixtures/retail_orders.yaml
as_of: 2026-04-01
expect:
  call:
    operation: metric.query
    metric: orders.net_revenue
  forbid_calls: [warehouse.query]
  max_tool_calls: 5
  result:
    reference_query: ./expected_revenue.sql
    tolerance: 0.01
  rubric:
    - Explain how cancellations affect the total.
    - Cite the source of the figure.
```

## Rules

### One way to run and inspect tests

- Tests belong to the workspace, separately from checks on platform code. People and agents can create, inspect, run and compare them through the same operations, including from the CLI.
- A scenario can exercise a function, an agent, an app interaction or a permission decision. Use the target's own input type. For example, a function test supplies the function's arguments and checks the result and attempted effects.
- Reuse existing [data checks](../data/check.md) against fixtures. Their production publication rules still apply to real loads. Scenarios share fixtures, isolation, execution, history and reporting, not one universal assertion language.
- Each execution is a [run](run.md). Record the test and target versions, fixture or data snapshot, effective permissions, clock, model and settings if used, observed calls and effects, results, cost and elapsed time. Apply source access rules to evidence and reports.

### Testing without acting

- A fixture supplies controlled starting data, simulated identities and outside responses. Use isolated records and capture intended outside requests at the delivery boundary. Exercise the actual access, policy, confirmation and approval checks before that boundary. A simulated approval is valid only inside the test.
- Never deliver a real business action, write production records, grant real access or use a live connector as a fallback. Isolation covers child runs, scheduled work, custom code and network access. If isolation is unavailable, report an error. Test activity must not trigger real inbox requests or feed [learning](../kernel/observation.md).
- A test role cannot reveal data the tester cannot read. Use synthetic fixtures for broader permissions. Live model calls require an authorized provider and budget; they can incur cost. Never send private examples to an unauthorized evaluator.

### Evaluating an agent

1. Prefer deterministic assertions over the recorded behavior: required or forbidden operations, selected metrics, refusals, approval requests and tool-call limits. Inspect actual calls, not claims in the reply.
2. Compare reported values with fixed expectations or an independent reference calculation on the same snapshot, time range and access scope. A matching tool call alone does not prove the answer correct.
3. Use a rubric for qualities such as clarity, citations and explanations. Identify the judging model and show its assessment separately. Model judgments are advisory by default. They cannot override a failed deterministic assertion.

- Distinguish a failed expectation from an error running the test. Never count skipped or unavailable checks as passes. Show all attempts when comparing variable model responses, not just the best one.
- From [feedback](../kernel/feedback.md), offer a draft test with the question, expected behavior and safe examples. Let the person review exactly what will be shared. Never copy a private conversation into a shared test automatically.

### Changes and comparisons

- Run manually, on a schedule, or against a draft [change](../kernel/change.md). Find relevant tests through dependencies, including metrics, context and agent instructions. A model or provider change can be compared across the same suite.
- Compare the published version and the candidate on the same inputs. Show regressions, improvements, cost and latency. Report any differences in setup that make comparison unreliable.
- A workspace may require designated deterministic checks to pass before publication. A failed or errored required check blocks the change. Results apply only to the versions tested. Publishing or rolling back uses the ordinary change process, never the test's temporary state.

## Acceptance scenario

A fixture has one completed $80 order and one canceled $20 order. A draft agent reports $100 despite calling the expected metric. The independent reference returns $80, so the evaluation fails even if the rubric praises the explanation. Correct the draft and rerun against the same fixture. Both results remain available.

Test a refund above the approval threshold. Verify that it waits, simulate approval, then inspect the one intended request. The real shop receives nothing. Remove the simulated shop and repeat. The test errors rather than contacting the real shop.

## Open questions

- How many repeated trials should a workspace use when comparing models with variable answers?
