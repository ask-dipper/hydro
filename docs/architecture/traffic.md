# Daily inventory and sessions

> **Historical reference.** The commerce models moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md). Nothing here runs in this repository.

Two Gold facts cover stock by day and online store traffic. Both read Shopify's own reports. The [layer rules](shopify-model.md#boundaries) apply.

## Grain

| Fact | One row per | Source |
| --- | --- | --- |
| `fact_inventory_daily` | Shop, shop-local day, inventory item and location | `raw_shopify_inventory_history.inventory_history` |
| `fact_sessions` | Shop, UTC hour and segment key | `raw_shopify_sessions.sessions` |

A segment is device, country, traffic type, session channel and visitor type. The source can return null for any of them. `segment_key` keeps a null apart from a literal label such as `unknown`. The fact leaves null dimensions null. The hour is a UTC instant, so the repeated local hour when clocks go back stays two rows. An hour that appears under two local days breaks the key and stops publication.

## No invented history

- Gold includes closed days only. An open day's ending units are a reading during the day, not the day's close.
- A missing row means no observation. It does not mean zero stock or zero sessions. Never carry a balance forward. The row alone cannot say whether the day was loaded, so check the pipeline cutoffs in Dipper before calling a gap empty.
- Never derive past days from `fact_inventory`. It holds current levels only.
- Keep missing units null. Negative units are valid.
- The item-to-variant link is current. A deleted item uses the `unknown` variant and keeps its item ID.
- Location eligibility is also current, so there is no historical online availability.

Shopify limits what these reports can show:

- [Units changed meaning on October 1, 2026](https://changelog.shopify.com/posts/inventory-reports-now-show-on-hand-quantity): available before, on hand from then on, with no restatement. `units_basis` records this. Do not trend across it. The announcement does not say which basis October 1 starting units use.
- [Inventory history](https://shopify.dev/docs/api/shopifyql/latest/schemas/inventory/inventory_by_location) covers items with tracking on when their month was last updated. Untracked items have no rows.
- [Sessions](https://shopify.dev/docs/api/shopifyql/latest/schemas/sessions_and_behavior/sessions) without detected browser activity are left out by default before API version 2027-04. The connector pins 2026-10. Moving to 2027-04 would raise counts unless the query adds the filter.

## Measures

- Units add across items and locations within one day, never across days. The Cube unit measures return null when a group spans several days or any row lacks units. Group by day for a trend.
- Sessions are visits, not visitors. Conversion is completed checkout sessions divided by sessions, for confirmed humans only. Show unclassified sessions next to it. They are neither human nor bot.
- Completed checkout sessions are not orders. Never join sessions to orders or sales.
- `session_channel` is Shopify's label. It does not follow the rules behind `dim_marketing_channel`, so there is no join between them.
- Landing pages are a separate report of the same traffic. Never add its sessions to these.
