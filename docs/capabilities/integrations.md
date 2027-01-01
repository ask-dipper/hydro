# Integrations

Read-only Shopify and Snowflake connections work through the CLI, and governed business actions use a test receiver. Bulk raw ELT loaders moved to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
|---|---|---|---|
| [Bind a connection to an account](../concepts/data/connection.md#terminal-checks) | 3 | [Host bindings](../../packages/server/src/connectors.ts) keep tokens out of Git. [Tests](../../test/connection.test.ts) cover rotation and rebinding across two test accounts. Snowflake allows one account. | Rotate a real Shopify token during a load and rebind its alias. Nothing reaches the second shop. |
| [Test a connection](../concepts/data/connection.md#terminal-checks) | 4 | [`connection.test`](../../packages/work/src/connection.ts) and [service test](../../test/readers.test.ts). The [roadmap](../../ROADMAP.md) records CLI checks against both real providers. It proves identity, not scopes or a read-only role. | Report missing Shopify scopes and a writable Snowflake role by name, without exposing provider text. |
| [Read Shopify test orders](../concepts/data/connector.md#shopify-test-stream) | 4 | [Reader](../../packages/connectors/src/shopify.ts) and [adapter tests](../../packages/connectors/test/shopify.test.ts). The CLI demo loads from a simulated shop. Only shop identity has been checked live. 14 days, 1,000 orders, no customer fields. | Load a development store's orders through the server and match an independent export. |
| [Load full Shopify orders](../concepts/data/connector.md#shopify-orders) | 1 | Moved to [Dipper](https://github.com/ask-dipper/dipper) (bulk raw ELT loaders). | Keep ELT loaders in Dipper; Hydro keeps operational connectors. |
| [Continue raw orders on one host](../concepts/data/pipeline.md#raw-ingestion) | 1 | Moved to [Dipper](https://github.com/ask-dipper/dipper). | Keep ELT workers in Dipper. |
| [Continue other Shopify streams](../concepts/data/pipeline.md#raw-ingestion) | 1 | Moved to [Dipper](https://github.com/ask-dipper/dipper). | Keep ELT workers in Dipper. |
| [Ship raw loaders for many sources](../concepts/data/connector.md#standard-library) | 1 | Moved to [Dipper](https://github.com/ask-dipper/dipper). | Keep bulk raw loaders in Dipper. |
| [Stay off until selected](../concepts/data/connector.md#standard-library) | 3 | The [server catalog](../../packages/connectors/src/index.ts) lists only Shopify and Snowflake. A [test](../../test/readers.test.ts) confirms that support alone installs no account or reader. | Add a third provider and show an existing workspace gains no connection, grant or outgoing request. |
| [Send only declared requests](../concepts/data/connector.md#requests) | 3 | [Connection](../../test/connection.test.ts) and [dispatch](../../test/dispatch.test.ts) tests refuse redirects, other accounts and caller-chosen destinations. Requests are fixed in platform code. Workspaces cannot declare them. | Publish a workspace connector with one read and one mutation at the same host. A read run makes zero mutations. |
| [Send to a loopback receiver](../concepts/data/connector.md#overlap) | 4 | [Test connector](../../packages/work/src/connector.ts), [crash tests](../../test/crash.test.ts) and a recorded `pnpm demo`. The receiver is a loopback shop. No real provider has an action, and declared `look_up` and `undo` are absent. | In a provider sandbox, lose the reply to one action, look it up and count one effect at the provider. |
| [Read a real warehouse table](../concepts/data/connection.md#bounded-warehouse-read) | 4 | [Verified session](../../packages/data/src/session.ts) and [preflight tests](../../test/preflight.test.ts). The roadmap records a bounded check and an [order comparison](../concepts/data/connection.md#external-order-comparison) on a real table. Ungoverned, fixed queries only. | Serve the same total from a checked publication under row and column rules, using a role proven unable to write. |
| [Share request limits](../concepts/data/connection.md#request-limits) | 1 | `limits` is not in the [connection schema](../../packages/work/src/definition.ts). | Run two functions and an agent on one connection with a limit of 5. The receiver never sees more than 5 at once, retries included. |
| [Sign in and renew credentials](../concepts/data/connector.md#requests) | 1 | The [server reader](../../packages/connectors/src/shopify.ts) takes an existing token and does not refresh it. OAuth in the server signs agents in to Dipper, not Dipper in to providers. | Connect through a provider sandbox, expire the token mid-load and renew it once without exposing it. |
| [Use a personal connection](../concepts/data/connection.md#personal-connections) | 1 | The [connection schema](../../packages/work/src/definition.ts) has no owner or sharing. | Share one action with a group, then suspend the owner. The next use stops for everyone, and an administrator never sees results. |
| [Add custom, database or MCP connectors](../concepts/data/connector.md#trusted-connectors) | 1 | The server accepts only its [built-in connectors](../../packages/work/src/definition.ts). [Tests](../../test/dispatch.test.ts) refuse unsupported custom network code. Dipper's own [MCP server](../../packages/mcp/src/index.ts) is the opposite direction. | Install one of each in a test workspace. An unlisted or changed MCP tool stops, and custom code never receives a raw credential. |
| [Receive provider events](../concepts/work/webhook.md) | 1 | Specified as a connector part. No provider webhook route was found in the [server](../../packages/server/src/http.ts). | Deliver a signed event twice and a forged one once. Exactly one run starts. |

## Production bar

Thresholds marked *proposed* are suggestions, not spec.

- **Scoped:** for each supported provider, an automated check shows the granted scopes, the exact account and no write permission on read connections.
- **Complete:** 30 days (*proposed*) of live windows have no unexplained gap, and daily counts match the provider. An unread page or lost grant never advances a cutoff.
- **Contained:** secrets appear in zero logs, errors, audit entries, Git files or agent results across success, denial, timeout and redirect tests.
- **Polite:** provider limits and connection limits hold under concurrent load. Lag returns to normal within one hour (*proposed*) after a 30-minute outage.
- **Exactly accounted for:** every lost write reply ends as confirmed, confirmed absent or visibly unknown. No blind retry of an unsafe action.
- **Operable:** failure or lag alerts a named person within 15 minutes (*proposed*), and a second person can pause and resume from written instructions.

Decisions still needed:

- How connectors are [versioned and shared](../concepts/data/connector.md#open-questions) between workspaces, and whether a bulk `sync` belongs in them.
- How the operator worker moves under Dipper's permissions, audit and checkpoints. *Proposed:* the data runner calls the Python loader for a single bounded candidate and keeps sole control of publication.
- What "supported" means for a provider. *Proposed:* an owner, a live compatibility check on each API version and a documented scope list. Until then, call the other loaders available code.
- How provider deletions are reconciled. The spec requires a verified complete listing but sets no schedule or threshold.

## Verify

These commands use fixtures and local receivers. The second needs Docker with `postgres:18.7`. None needs a real credential.

```sh
node --test packages/connectors/test/shopify.test.ts packages/data/test/session.test.ts packages/data/test/preflight.test.ts
node --test test/connection.test.ts test/readers.test.ts test/dispatch.test.ts test/preflight.test.ts
pnpm demo:raw
pnpm check:raw
```

Expect exit code 0 and no failures. The last two need `uv` and the locked Python environment. `pnpm demo:raw` loads an initial window, applies the next one twice in a temporary DuckDB database and keeps keys and amounts exact.

Do not use `python -m dipper_raw.worker run` or `rehearse` to check this page. Both contact real accounts.
