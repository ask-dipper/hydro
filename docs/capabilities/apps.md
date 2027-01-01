# Apps

Visual BI interfaces, dashboards, saved analyses, and custom analytics apps moved out of Hydro to [Dipper](https://github.com/ask-dipper/dipper) per the [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md).

[Evidence scale](README.md#evidence-scale) · [Acceptance cases](acceptance.md)

## Capabilities

| Capability | Level | Evidence and limits | Acceptance gap |
| --- | --- | --- | --- |
| [Apps](../concepts/app/app.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); Hydro exposes headless operations for Dipper apps to call. | Wire Dipper custom apps to Hydro via delegated grants. |
| [Analysis](../concepts/app/analysis.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Components](../concepts/app/component.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Custom apps](../concepts/app/custom-app.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper); custom app code calls Hydro for governed actions and never holds approval credentials. | Wire Seam 1 (governed actions & approvals) from Dipper custom apps. |
| [Dashboards](../concepts/app/dashboard.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Driver trees](../concepts/app/driver-tree.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Explorations](../concepts/app/exploration.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Slides](../concepts/app/slides.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |
| [Spreadsheets](../concepts/app/spreadsheet.md) | 1 | Owned by [Dipper](https://github.com/ask-dipper/dipper). | Maintained in Dipper. |

## Production bar

Visual BI and custom analytics app gates live in [Dipper](https://github.com/ask-dipper/dipper). Hydro remains strictly headless.

## Verify

Run `pnpm demo` and `pnpm demo:plans` to verify Hydro's headless action and editable-record surfaces without any UI or BI app renderer.
