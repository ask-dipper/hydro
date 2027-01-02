# Hydro

**Hydro makes it extraordinarily easy for a business to create and operate its own software, with its data, knowledge, permissions and infrastructure already connected.**

Start with small businesses. A team that knows its work should be able to build the software it needs without first hiring a team to integrate databases, identity, hosting and automation.

Hydro supplies the operational half: authority, approvals, records, durable work and agent access. [Dipper](https://github.com/ask-dipper/dipper) supplies pipelines, metrics, dashboards and apps, and calls Hydro when work has consequences. The [Dipper & Hydro architecture boundary](https://github.com/ask-dipper/.github/blob/main/ARCHITECTURE.md) has the full split.

## From a question to a working tool

A support lead asks why refunds have risen. In Dipper, they explore the orders behind a chart, save the analysis as a dashboard and schedule a daily check. They turn the same view into a tool that lets support request a refund and finance approve it. Hydro checks who may ask, gets the approval and sends the refund once. The next person can see how the number was calculated, why a request was made and whether the refund actually went through.

Each step should be useful on its own. A team can stop at analytics in Dipper. Another can start with Hydro's actions and editable records without connecting a warehouse.

## What Hydro must do

- **Build once, use anywhere.** The built-in agent sees the work in front of a person. A CLI, API or external agent can do the same work through the same governed operations. No essential capability depends on chat.
- **Make the ordinary path easy and keep an escape hatch.** Start with a typed form or dashboard. Reach for code when the business needs something unusual. Both paths respect the same permissions and audit rules.
- **Remember what matters.** Carry business definitions, evidence and corrections into future work. Learned context informs a decision. It never grants authority.
- **Keep work running.** Wait for people, recover after interruptions and make uncertain outcomes visible. Never send a second payment just because the first response was lost.
- **Keep ownership with the business.** The platform is MIT open source. Businesses control their workspace source, infrastructure, data and choice of AI provider. Their applications live outside the platform repository.

## How to judge progress

The first application proves that the pieces work together. The second tells us whether we built a platform. Measure how much time, new infrastructure and platform code the next business workflow requires. Aim for a useful application built entirely in a workspace.
