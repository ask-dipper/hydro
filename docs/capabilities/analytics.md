# Analytics

Semantic modeling (Cube), dbt transformations, saved BI queries, and analytical metrics moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
| --- | --- | --- | --- |
| [Semantic cubes](../concepts/bi/cube.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); removed from Hydro. | Maintained in Dipper. |
| [Governed metrics](../concepts/bi/metric.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); removed from Hydro. | Maintained in Dipper. |
| [Dimensions](../concepts/bi/dimension.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); removed from Hydro. | Maintained in Dipper. |
| [Saved BI queries](../concepts/bi/query.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); removed from Hydro. | Maintained in Dipper. |
| [Raw warehouse queries](../concepts/data/raw-query.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); Hydro keeps only bounded host-configured reads. | Maintained in Dipper. |

## Production bar

BI and semantic analytics production gates live in [Dipper](https://github.com/ask-dipper/dipper). Hydro only accepts opaque provenance references when Dipper triggers a governed action.

## Verify

Run `node --test test/preflight.test.ts test/private.test.ts test/record-copy.test.ts` to verify Hydro's bounded warehouse read boundaries without a BI/Cube engine.
