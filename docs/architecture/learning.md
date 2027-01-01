# How Dipper learns from work

Learning updates retrievable [observations](../concepts/kernel/observation.md), not model weights. Switching AI providers does not discard what the workspace learned. The [inbox](../concepts/kernel/inbox.md) is where the system can ask someone to act on it later.

## First version

| When | Work |
|---|---|
| During normal work | Keep the existing permitted query, change, run and feedback records. Record explicit corrections. No extra model call on the user's path. |
| Every few minutes | Read new or changed sources in bounded batches. Normalize repeated SQL filters and calculations; separate scheduled refreshes from independent authors. Optionally extract candidate statements from explicit corrections with a small model and a typed result. |
| Nightly | Reassess support and contradictions, retire stale observations and combine suggestions about the same issue. Never defer permission checks or deletion enforcement to this job. |
| When asked | Retrieve by object, scope and text. Check access first. Return published guidance and inferred evidence separately through the same operations to built-in and MCP agents. Append the result to the conversation, preserving the cache prefix. |

Use ordinary background runs with cost and concurrency limits. Keep evidence references and derived state in Postgres, published definitions in Git. Checkpoint each source and deduplicate by source version and extraction rule so a retry cannot manufacture support. Do not copy raw private messages or query results into a shared index. Without an AI provider, deterministic pattern detection and suggestions still work.

## From evidence to an inbox item

Eight independently maintained finance reports exclude test orders. The published revenue metric does not. An agent may cite that difference immediately. If the discrepancy is actionable, ask an authorized owner to preview both totals and the affected reports. Starting the review opens a draft metric change, not an edit to production. Publishing it invalidates the old suggestion.

Use independent support, source quality, scope, recency, explicit review and disagreement to rank evidence. Keep conflicting claims visible. Do not count generated answers that repeat the observation as new evidence. Test that refreshing a report 500 times, replaying a batch or revoking access cannot inflate its apparent authority.

## Later, if needed

Start with object links and Postgres text search. Measure missed matches before adding vector search. For semantic grouping, compare nearby candidates in batches and classify them as equivalent, supporting, contradictory, narrower or unrelated. Keep originals: three months and 90 days can differ. Reserve expensive synthesis for useful proposals, not every event.

Explore recurring sequences across systems only after validating retrieval and privacy. For example, repeated downloads and follow-up emails might justify a proposed routine, never an automatically enabled one. Use reviewed examples as regression tests for future changes.

## References

- [Databricks Unity Ontology](https://docs.databricks.com/aws/en/unity-ontology/): retrieval of inferred knowledge alongside curated definitions.
- [Hex Context Suggestions](https://learn.hex.tech/changelog/2026-04-23): grouping recurring problems into reviewable suggestions.
- [Snowflake semantic model suggestions](https://docs.snowflake.com/en/user-guide/views-semantic/verified-query-suggestions): turning repeated query logic into proposed model improvements.
