---
concept: check
area: data
status: draft
summary: "A test of whether a dataset meets an expectation."
---

# Check

A test of whether a dataset meets an expectation.

## Shape

```yaml
kind: check
name: orders_amount_present
dataset: orders
severity: block
expect:
  not_null: [net_amount]
```

## Rules

- A check passes, fails or errors. An error means the check itself could not run.
- `block` keeps new data from being published, so readers keep the last good version. An error blocks too.
- Anyone who may publish the pipeline can let one failed build through, with a reason. Rebuilding needs a new decision. The dataset shows a warning until a later version passes. Repeated rows cannot be let through this way.
- `warn` publishes the data and shows the problem wherever the [dataset](dataset.md) is used.
- Checks can use built-in expectations or SQL that returns the failing rows.
- Results belong to the [run](../work/run.md) and [partition](partition.md) that were checked.
- Sample failing rows follow the same access and [policy](../kernel/policy.md) as the dataset.
