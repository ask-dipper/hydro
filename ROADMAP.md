# Roadmap

What we plan to build, in order. There are no dates, and later steps may change.

We build with three made-up businesses at once: an online shop, a cafe and a builder. Each step has to work for all of them without Dipper knowing which is which.

1. **Routines, start to finish.** Pretend data in, an approved change out, and a record of why. Suggestions, limits, approvals and [history](examples/README.md#look-back-at-a-decision) work now. [Interrupted changes](examples/README.md#check-an-interrupted-change) can be checked without repeating them. [Recheck a waiting suggestion](examples/README.md#check-a-waiting-suggestion) without approving it. [File input checks](examples/README.md#try-approving-an-old-suggestion) catch old suggestions. [Check a workspace](examples/README.md#check-a-workspace-before-running-it) before its first run or [see what uses a file](examples/README.md#see-what-uses-a-file) before editing it. [Rolling limits](examples/README.md#limit-several-changes-together) can cap the combined amount of several changes. [Draft spec](docs/specs/001-routines.md)
2. **Real data in, read-only.** Setup, offline listing and [direct and saved queries](examples/README.md#query-a-simulated-store) work for simulated stores. [Live Shopify access](connectors/shopify/README.md) is experimental for store details, current inventory and dated sales. [Routines can use saved queries](examples/README.md#suggest-a-reorder) and recheck them at approval. Private store validation remains. No warehouse required. Changes stay pretend. [Draft connector spec](docs/specs/002-connectors.md)
3. **History, shared analysis and schedules.** [Optional local sync](examples/README.md#keep-a-copy) works for files and simulated stores. [Choose the fields to keep](examples/README.md#keep-a-copy), check each refresh and [compare versions](examples/README.md#compare-two-versions). [Backfills](examples/README.md#fill-in-earlier-days) work for dated simulated queries. Routines can [replay a version](examples/README.md#replay-a-version) or require recent data. [SQL models](docs/models.md) can combine files, queries and stored versions. [Routines can use models](examples/README.md#use-a-calculation-in-a-routine). Models can [reuse one another](docs/models.md#build-on-a-calculation). [Read published SQLite views](examples/README.md#use-a-report-you-already-have) without a sync. [Python](docs/models.md#use-python-for-a-local-report) is optional for local reports. Add scheduled runs. Support hosted warehouses and lakes as well as built-in pipelines.
4. **Look back.** [Compare the expected result with reported observations](examples/README.md#compare-expectations-with-what-happened). [Accept or retire lessons](examples/README.md#keep-a-lesson-for-next-time) for future decisions about the same item.
5. **Real changes out.** Last, because it needs the most safety work: `dipper serve` to hold the credentials, a sandbox for routine code, approvals only a person can give, and protection against a restored or copied server acting on old information.

A choice of AI model for each job, with its cost recorded, comes in when a routine first needs judgement.

## Connect → Query → Sync → Model

This is the order we'll build in. A business can skip any capability it already has. [Data spec](docs/specs/003-data.md)

1. **Connect** to a source with explicit permissions.
2. **Query** it directly, for example with GraphQL. Save definitions in Git so people and routines can ask the same question without storing the results.
3. **Sync** when history, performance or reproducibility matter. Bring existing pipeline work into Dipper for incremental loads, backfills and quality checks. Start with local storage and support destinations the business controls.
4. **Model** shared definitions over live, synced or externally maintained data. This includes both numbers like net sales and information extracted from documents, such as [commitments in meeting notes](examples/README.md#find-actions-in-meeting-notes). The first example reads a local page. A Notion connection is still to come.

Routines can use results at every stage. One routine might combine a sales model already in a warehouse, live stock from Shopify and meeting notes synced from Notion. Show where each answer came from and how current it is. Never require a second copy just to work with Dipper.

## State and context

These grow with every step.

- **State** is what is happening and what happened. Dipper writes it, in its own database.
- **Context** is what the business knows. People and Dipper write it, in files or wherever it's already kept, such as Notion.

Business data can stay at its source. When the business chooses to keep a copy, store it separately from Dipper's operational state. A meeting note can be data for one routine and context for another.

| Step | State | Context |
|---|---|---|
| 1. Routines | Proposals, approvals and results | A notes file, shown beside each proposal |
| 2. Real data in | Verified connections and the sources behind proposals | What the data means, such as "spend excludes tax" |
| 3. History, analysis and schedules | Sync attempts, data versions and scheduled work | [Notes about one item](examples/README.md#share-notes-about-an-item), shared by every routine that touches it |
| 4. Look back | Expected against actual | Lessons Dipper suggests and a person accepts |
| 5. Real changes out | Safe recovery after a crash or restore | Who may see what |

Context advises. Anything that must never happen is a limit, which code enforces.
