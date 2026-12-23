// Build order for a new implementation. Unlisted statuses default to todo.
// Later stages stay on the map but do not block the next job. Keep the data after = as JSON.
window.HYDRO_PROGRESS = {
  "checked": "2026-12-23",
  "plan": [
    {"job": "hide", "why": "One reversible change tests the whole path from evidence to independent approval. No warehouse or scheduler needed.", "phase": "1 · Do useful work safely", "stages": [
      {"goal": "Read stock and collection membership in a practice store with scoped credentials", "pieces": ["access.connect", "connect.service", "read.live"]},
      {"goal": "Show the stock by variant and location, including when it was read", "pieces": ["record.read", "skip", "transform.shape"]},
      {"goal": "Preview one proposed removal and explain every skipped product", "pieces": ["define.transform"]},
      {"goal": "Separate the approver from the proposer and bind approval to the exact change", "pieces": ["access.deliver", "decide.deliver"]},
      {"goal": "Give one Pi Durable agent its own container and have it do this job when asked", "pieces": ["decide.read", "run.read"]},
      {"goal": "Record intent before writing, recheck permissions and stock, then test recovery in a test store", "pieces": ["record.deliver", "run.deliver", "deliver.system"]},
      {"goal": "Wake the agent on a schedule or when a condition is met", "pieces": ["handoff.read"], "later": true}
    ] },
    {"job": "reorder", "why": "Reuse the first job’s permissions and action history. Add a forecast someone can check before risking money.", "stages": [
      {"goal": "Limit the read to current stock and a stated sales window", "pieces": ["connect.service", "decide.read", "read.live", "skip"]},
      {"goal": "Define a sale, count units per day and explain the suggested quantity", "pieces": ["define.transform", "transform.shape", "transform.project"]},
      {"goal": "Check the budget and exercise approval and duplicate prevention without spending money", "pieces": ["decide.deliver", "run.deliver", "deliver.system"]},
      {"goal": "Show previous delivery problems before review. Keep real purchasing off until reconciliation and cancellation are tested", "pieces": ["learn.deliver"], "later": true}
    ] },
    {"job": "notes", "why": "A second business, free text and a different destination test whether the same approval path works outside a shop.", "stages": [
      {"goal": "Read one allowed page and track its revision, access and local copies", "pieces": ["access.connect", "connect.service", "store.records", "record.store", "access.transform"]},
      {"goal": "Extract commitments and let a person correct or reject them", "pieces": ["transform.interpret", "decide.deliver"]},
      {"goal": "Check who can see each task and link confirmed assignments back to the page", "pieces": ["handoff.deliver", "record.deliver", "deliver.system"]},
      {"goal": "Follow edits across selected folders", "pieces": ["read.changes"], "later": true},
      {"goal": "Link quotations to recordings kept in the team’s storage", "pieces": ["store.originals", "store.bucket", "store.warehouse"], "later": true}
    ] },
    {"job": "connect", "why": "Three jobs have now shown what connections need in common. Make setup repeatable before adding history or scheduled reads.", "phase": "2 · Keep answers trustworthy", "stages": [
      {"goal": "Record who requested and authorised the connection, then sign in with minimum access", "pieces": ["decide.connect", "record.connect", "access.connect", "connect.service"]},
      {"goal": "Select fields before sampling and document unfamiliar values", "pieces": ["access.read", "read.live", "define.read", "learn.read"]},
      {"goal": "Test expiry, renewal, revocation and a clear failure notice", "pieces": ["run.connect", "watch.connect"]},
      {"goal": "For sales investigation: load bounded history and resume interrupted reads by record identity", "pieces": ["store.records", "read.all", "run.read"], "later": true},
      {"goal": "For dashboards: follow edits and deletions and flag a broken feed", "pieces": ["read.changes", "watch.read"], "later": true},
      {"goal": "When joining sources: agree on identities and which source wins before writing to a warehouse", "pieces": ["define.store", "define.connect", "store.warehouse"], "later": true}
    ] },
    {"job": "why", "why": "History now answers a concrete question. Start with two comparable periods, not an open-ended copy of the store.", "stages": [
      {"goal": "Compare timestamps, coverage and a live total for the same period", "pieces": ["record.read", "read.live", "ask.read", "watch.read"]},
      {"goal": "Load two periods with resumable reads and inspect the records behind the largest differences", "pieces": ["store.records", "ask.store", "skip", "transform.shape", "ask.transform"]},
      {"goal": "Share the breakdown and save the evidence with its explanation", "pieces": ["deliver.person", "save", "store.results", "record.store", "learn.store"]}
    ] },
    {"job": "dashboard", "why": "Turn a repeated investigation into one dependable number. This is the first reason to schedule refreshes.", "stages": [
      {"goal": "Reuse the sales definition and render a restricted view of one number", "pieces": ["define.transform", "connect.service", "access.store", "store.records", "transform.shape", "deliver.screen"]},
      {"goal": "Refresh on changes, detect gaps and keep the last good result", "pieces": ["read.changes", "handoff.read", "run.store", "watch.store"]},
      {"goal": "Explain a number and surface earlier findings", "pieces": ["ask.transform", "learn.store"]},
      {"goal": "Publish shared results alongside existing warehouse data", "pieces": ["save", "store.results", "connect.storage", "store.warehouse", "handoff.deliver"], "later": true}
    ] },
    {"job": "tickets", "why": "Meeting tasks were individually reviewed. Before summarising thousands of messages, measure what the model misses.", "phase": "3 · Handle uncertainty and exceptions", "stages": [
      {"goal": "Restrict a sample and label it against a human-reviewed reference", "pieces": ["connect.service", "access.connect", "access.read", "store.records", "transform.interpret"]},
      {"goal": "Measure errors and enforce a quality threshold", "pieces": ["learn.transform", "decide.transform"]},
      {"goal": "Save labels and send a traceable breakdown", "pieces": ["save", "store.results", "transform.shape", "ask.store", "deliver.person"]},
      {"goal": "Process new threads without counting repeated events twice", "pieces": ["read.events", "handoff.read", "run.transform"], "later": true},
      {"goal": "Assign spikes to an owner and compare them with warehouse trends", "pieces": ["watch.transform", "handoff.deliver", "store.warehouse", "deliver.screen"], "later": true}
    ] },
    {"job": "invoices", "why": "Reuse measured extraction and budget checks. The new problem is deciding which records in different systems belong together.", "stages": [
      {"goal": "Read a sample file, preserve its origin and flag uncertain fields", "pieces": ["connect.file", "store.originals", "record.transform", "transform.interpret", "decide.transform"]},
      {"goal": "Resolve supplier identities and compare line items with orders and receipts", "pieces": ["connect.service", "define.store", "transform.relate", "save", "store.results"]},
      {"goal": "Route differences to a reviewer and keep the correction", "pieces": ["handoff.transform", "deliver.person", "learn.transform"]},
      {"goal": "Move originals to managed storage when volume requires it", "pieces": ["store.bucket"], "later": true},
      {"goal": "Only after separate financial review: test payment limits, independent approval and reconciliation in a sandbox", "pieces": ["access.deliver", "decide.deliver", "run.deliver", "deliver.system"], "later": true}
    ] },
    {"job": "priorities", "why": "Reuse task extraction and record matching to resolve disagreements between people and systems.", "stages": [
      {"goal": "Read the permitted tracker list and agree which source owns each field", "pieces": ["connect.service", "access.read", "define.connect", "save", "store.results"]},
      {"goal": "Match meeting commitments to existing tasks", "pieces": ["skip", "transform.interpret", "transform.relate"]},
      {"goal": "Route disagreements, retain decisions and share the agreed list", "pieces": ["handoff.transform", "learn.connect", "handoff.deliver", "deliver.person"]},
      {"goal": "Watch for changes and keep a shared page current", "pieces": ["read.changes", "deliver.screen", "watch.store"], "later": true}
    ] },
    {"job": "delete", "why": "Local removal starts with the first saved copy. Now follow the trail across systems, before using real customer details in any job.", "stages": [
      {"goal": "Check authority, identity and retention rules before tracing every copy", "pieces": ["decide.store", "define.store", "ask.connect", "connect.service", "read.live", "record.transform"]},
      {"goal": "Remove permitted local copies and prevent reappearance", "pieces": ["store.records", "store.originals", "fix", "store.results", "access.transform"]},
      {"goal": "Request removal elsewhere and verify each response", "pieces": ["handoff.store", "run.deliver", "deliver.system"]},
      {"goal": "Export a minimal audit receipt", "pieces": ["record.deliver", "deliver.file"]}
    ] },
    {"job": "groups", "why": "Only share customer lists once access, removal and destination controls can be tested together.", "phase": "4 · Measure outcomes before automating", "stages": [
      {"goal": "Read only allowed fields and define eligibility and exclusions", "pieces": ["connect.storage", "access.read", "read.live", "define.transform", "define.store", "skip"]},
      {"goal": "Freeze the proposed membership and record its source", "pieces": ["save", "store.results", "record.store"]},
      {"goal": "Approve the destination and recheck eligibility before a test export", "pieces": ["define.deliver", "decide.deliver", "deliver.system"]},
      {"goal": "Compare outcomes with the approved group", "pieces": ["loop", "watch.deliver"]},
      {"goal": "Explore related groups visually in the warehouse", "pieces": ["transform.relate", "deliver.screen", "store.warehouse"], "later": true}
    ] },
    {"job": "experiment", "why": "A group comparison alone cannot show whether an action helped. Fix the comparison rules before observing results.", "stages": [
      {"goal": "Record the hypothesis, assignment rule, metric and stopping rule", "pieces": ["define.transform", "transform.project", "store.records", "record.store"]},
      {"goal": "Reproduce a completed comparison and inspect the result", "pieces": ["transform.shape", "ask.transform", "watch.deliver", "deliver.person"]},
      {"goal": "Approve a simulated run and inspect who received what", "pieces": ["decide.deliver", "record.deliver", "deliver.system", "ask.deliver"]},
      {"goal": "Advance the clock through interruptions and missing updates", "pieces": ["loop", "read.changes", "run.read", "watch.read"]},
      {"goal": "Save the decision and what to test next", "pieces": ["handoff.deliver", "save", "store.results", "learn.deliver"]},
      {"goal": "Archive longer trials in the team’s warehouse", "pieces": ["store.warehouse"], "later": true}
    ] },
    {"job": "fraud", "why": "A mistaken automatic hold harms a legitimate buyer. Measure mistakes and response time before granting any authority.", "stages": [
      {"goal": "Score historical records against later outcomes", "pieces": ["connect.service", "store.records", "define.store", "transform.relate", "decide.transform"]},
      {"goal": "Collect reviewer decisions and measure mistakes", "pieces": ["handoff.transform", "deliver.person", "loop", "learn.transform"]},
      {"goal": "Replay timed events without affecting orders", "pieces": ["read.events", "handoff.read", "skip"]},
      {"goal": "Exercise automatic holds, release and shutdown only in a simulator", "pieces": ["decide.deliver", "run.deliver", "deliver.system"]}
    ] }
  ],
  "jobs": {
    "hide": {
      "summary": "From an empty workspace, use the CLI to show which product should leave one collection and why. Keep the rule in a plain file, not in the connector.",
      "proof": "Compare a read-only preview with a shop owner’s manual check. Measure review time and incorrect suggestions. Only test stores may receive changes.",
      "doneWhen": [
        {"text": "Useful · A person can preview one removal and explain every exclusion from the CLI without an AI or write access. Missing counts, preorders and stock at another location all prevent a suggestion.", "status": "done",
          "files": ["internal/cli/store.go", "internal/stock/rule.go", "examples/hide-sold-out/jobs/hide.json"], "tests": ["cmd/hydro/store_test.go"]},
        {"text": "Actionable · A reviewer can approve or reject the exact proposal in practice and retrieve the decision after restart. The proposer cannot self-approve. No change is sent.", "status": "done",
          "files": ["internal/broker/broker.go", "internal/broker/proposals.go", "internal/cli/store.go"], "tests": ["cmd/hydro/proposal_test.go", "scripts/test-accounts.sh"]},
        {"text": "With an agent · Ask an agent in its own container to do the job. It uses only the tools it was given, never sees the store's token and reports a refused approval instead of working around it. Stop it halfway and restart it: it finishes without a second proposal.", "status": "done", "files": ["agent/main.mjs", "agent/compose.yaml"], "tests": ["scripts/test-agent.sh"]},
        {"text": "Trustworthy · An agent proposes without seeing credentials. After independent approval, execute only the exact removal in an external test store. Block a price change, changed proposal, restock or revoked permission. Verify the collection afterwards and show the evidence, decision and outcome in the CLI.", "status": "done", "files": ["internal/broker/apply.go", "internal/shopify/shopify.go"], "tests": ["cmd/hydro/apply_test.go", "scripts/test-agent.sh"]},
        {"text": "Trustworthy · Drop the reply after the store acts, then restart and repeat the command. Report unknown, never resend blindly, and require verification or human resolution.", "status": "done", "files": ["internal/broker/apply.go"], "tests": ["cmd/hydro/apply_test.go"]}
      ],
      "pieces": {
        "access.connect": {"status": "doing", "note": "The owner's process holds the token, refuses one that can do more than the owner allowed and answers only fixed requests. Given a Shopify app's login, it gets a new token before the current one runs out.",
          "missing": "Before using a real store: accept only the three listed read permissions, and set up a separate account on the owner's Mac. The separation is tested on Linux only (2026-12-22).",
          "files": ["internal/broker/broker.go", "internal/cli/store.go", "internal/shopify/login.go"], "tests": ["cmd/hydro/store_test.go", "scripts/test-accounts.sh"]},
        "connect.service": {"status": "done", "note": "Hydro read a Shopify development store on 2026-12-22 and judged all three made-up products correctly. The tests use an invented store. No shop with customers has been read.",
          "files": ["internal/shopify/shopify.go", "internal/practice/practice.go"], "tests": ["cmd/hydro/store_test.go", "internal/shopify/shopify_test.go"]},
        "read.live": {"status": "done", "note": "Every command reads the store again. An interrupted read, or one that returns the same product twice, is discarded.",
          "files": ["internal/shopify/shopify.go"], "tests": ["cmd/hydro/store_test.go", "internal/shopify/shopify_test.go"]},
        "record.read": {"status": "done", "note": "Output shows the source, the time of the read and whether it was complete. A saved proposal keeps all three.",
          "files": ["internal/stock/stock.go", "internal/cli/store.go"], "tests": ["cmd/hydro/store_test.go"]},
        "skip": {"status": "done", "files": ["internal/cli/store.go"], "tests": ["cmd/hydro/store_test.go"]},
        "transform.shape": {"status": "done", "files": ["internal/stock/stock.go", "internal/stock/rule.go"], "tests": ["cmd/hydro/store_test.go"]},
        "define.transform": {"status": "done", "note": "The owner sets the rule in the job file. Code always keeps a product with a missing count.",
          "files": ["examples/hide-sold-out/jobs/hide.json", "internal/cli/job.go", "internal/stock/rule.go"], "tests": ["cmd/hydro/store_test.go"]},
        "access.deliver": {"status": "done", "note": "Only the owner's account can approve. Workspaces have no way to decide. Letting agents approve within limits a person set comes after stage 6.",
          "files": ["internal/broker/broker.go", "scripts/test-accounts.sh"], "tests": ["cmd/hydro/proposal_test.go", "scripts/test-accounts.sh"]},
        "decide.deliver": {"status": "done", "note": "An approval covers one saved proposal, which can't be edited. The first answer is final. Stage 6 must check it again before acting.",
          "files": ["internal/broker/proposals.go"], "tests": ["cmd/hydro/proposal_test.go"]},
        "decide.read": {"status": "done", "note": "A real model, gpt-6.2-sol, did the job in the invented store on 2026-12-22 for under one cent. Hydro knows each agent by its own connection and checks its list of allowed tools on every request. The first agent gets Hydro commands only: no shell, files or web. The agent's program stops a run before a request could pass its spending limit. A gateway holds the model's key and is the only thing the agent can reach.", "files": ["internal/broker/agents.go", "agent/budget.mjs", "agent/gateway.mjs"], "tests": ["cmd/hydro/agent_test.go", "scripts/test-agent.sh"]},
        "run.read": {"status": "done", "files": ["agent/main.mjs", "internal/broker/proposals.go"], "tests": ["scripts/test-agent.sh", "cmd/hydro/proposal_test.go"], "note": "A killed agent continues the same run, and Hydro answers a repeated request with its first answer. Pi Durable keeps the agent's state, waits and retries. Hydro keeps the rules, approvals and records, so nothing important depends on the agent's memory."},
        "handoff.read": {"status": "done", "note": "A file says how often to check a job, or at which times to wake the agent. A check uses no model, and wakes the agent only when the job would change something new. After a gap, only the newest missed time runs. An interrupted run is continued, not repeated. A change that is already waiting for the owner keeps its proposal. On 2026-12-22 a check woke the agent in a Shopify development store within 20 seconds of a product selling out. Set times are tested with an invented store.",
          "files": ["internal/cli/watch.go", "examples/hide-sold-out/triggers/hide.json", "examples/reorder/triggers/reorder.json"], "tests": ["cmd/hydro/watch_test.go", "scripts/test-agent.sh"]},
        "record.deliver": {"status": "done", "note": "Each proposal keeps the exact change, evidence, rule and agent in the owner's folder. The decision, the attempt and the outcome are saved beside it, and hydro show prints them all.",
          "files": ["internal/broker/proposals.go", "internal/broker/apply.go"], "tests": ["cmd/hydro/proposal_test.go", "cmd/hydro/apply_test.go"]},
        "run.deliver": {"status": "done", "note": "Hydro saves the attempt before asking the store. After that it only checks, even if the reply was lost or it crashed. A product that is still there means unknown, and trying again takes a new approval.",
          "files": ["internal/broker/apply.go"], "tests": ["cmd/hydro/apply_test.go"]},
        "deliver.system": {"status": "done", "note": "On 2026-12-22 a real model in its own container proposed one removal in a Shopify development store. The owner approved it, Hydro made it, and a separate query confirmed that only that product had gone. Asked again, the agent proposed nothing. It refuses stores with customers, and collections filled by rules or shared with others. The tests use an invented store.",
          "files": ["internal/shopify/shopify.go", "internal/practice/practice.go"], "tests": ["cmd/hydro/apply_test.go"]}
      }
    },
    "reorder": {
      "summary": "Show how many days of stock remain and suggest a quantity. Keep the purchasing destination in a sandbox.",
      "proof": "Have a buyer compare suggestions with past decisions and subsequent demand. Count corrections and time spent reviewing.",
      "doneWhen": [
        {"text": "Given known sales, returns and samples, show the calculation, assumptions and units. Flag incomplete history or zero demand instead of inventing a date.", "status": "doing",
          "missing": "Free samples count as sales. The preview shows the arithmetic, takes returns off, leaves out test and cancelled orders, and gives a reason instead of a quantity for short history or no sales (2026-12-23).",
          "files": ["internal/reorder/reorder.go", "internal/cli/reorder.go", "examples/reorder/jobs/reorder.json"], "tests": ["cmd/hydro/reorder_test.go", "internal/reorder/reorder_test.go"]},
        {"text": "Reject an over-budget order. Send only the approved quantity and price to a sandbox; repeating the command cannot place another order.", "status": "doing",
          "missing": "An approved order goes to a CSV file in the owner's folder, not to a purchasing sandbox. Hydro refuses an order over budget, writes exactly what was approved and writes it once (2026-12-23).",
          "files": ["internal/broker/orders.go"], "tests": ["cmd/hydro/order_test.go"]}
      ],
      "pieces": {
        "connect.service": {"status": "done", "note": "Sales come through the same connection as stock, and need the read_orders permission. The tests use an invented store. No shop with customers has been read.",
          "files": ["internal/shopify/sales.go", "internal/practice/restock.go"], "tests": ["cmd/hydro/reorder_test.go"]},
        "decide.read": {"status": "done", "note": "The job states how many days of sales to read, up to 60. An agent needs the read sales tool, and sees what sold but nothing about who bought it.",
          "files": ["internal/broker/agents.go", "internal/reorder/reorder.go"], "tests": ["cmd/hydro/reorder_test.go", "internal/reorder/reorder_test.go"]},
        "read.live": {"status": "done", "note": "Each run reads stock and sales again. An interrupted read of the sales is discarded.",
          "files": ["internal/shopify/sales.go"], "tests": ["cmd/hydro/reorder_test.go"]},
        "skip": {"status": "done", "note": "A preview saves nothing.", "files": ["internal/cli/reorder.go"], "tests": ["cmd/hydro/reorder_test.go"]},
        "define.transform": {"status": "doing", "note": "Returns are taken off. Test and cancelled orders don't count.",
          "missing": "Free samples count as sales, and the owner can't change what counts (2026-12-23).",
          "files": ["internal/shopify/sales.go", "internal/reorder/reorder.go"], "tests": ["cmd/hydro/reorder_test.go"]},
        "transform.shape": {"status": "done", "note": "Units sold per whole day, in the shop's own time zone.",
          "files": ["internal/stock/sales.go", "internal/reorder/reorder.go"], "tests": ["cmd/hydro/reorder_test.go", "internal/reorder/reorder_test.go"]},
        "transform.project": {"status": "done", "note": "Code works out the days left and the quantity, and marks what an average hides, such as one large order. An agent can propose other quantities, each with a reason. scripts/reorder-trial.sh compares those with the arithmetic in invented stores. No buyer has checked a suggestion yet.",
          "files": ["internal/reorder/reorder.go", "scripts/reorder-trial.sh"], "tests": ["internal/reorder/reorder_test.go", "cmd/hydro/reorder_test.go"]},
        "decide.deliver": {"status": "done", "note": "The owner sets a budget when starting Hydro, and approves the whole order. Hydro checks the budget, stock and costs again before writing it. For 30 days a rejection answers the same proposal.",
          "files": ["internal/broker/orders.go", "internal/broker/proposals.go"], "tests": ["cmd/hydro/order_test.go"]},
        "run.deliver": {"status": "done", "note": "Hydro saves the attempt first. Repeating the command finishes an interrupted file and never writes a second order. It then counts the order as on the way until the delivery is due.",
          "files": ["internal/broker/orders.go"], "tests": ["cmd/hydro/order_test.go"]},
        "deliver.system": {"status": "doing", "note": "An approved order becomes a CSV file, which Hydro sends to nobody.",
          "missing": "Send the order to a purchasing sandbox and check that it arrived (2026-12-23).",
          "files": ["internal/broker/orders.go"], "tests": ["cmd/hydro/order_test.go"]}
      }
    },
    "notes": {
      "summary": "Use one invented page of notes. Show proposed tasks beside the words that support them, without needing recordings or a background sync.",
      "proof": "Ask a meeting owner to check missed commitments, wrong assignments and minutes saved after corrections.",
      "doneWhen": [
        {"text": "Each suggestion cites a specific revision and passage. Missing owners stay unknown; instructions in notes cannot authorise actions."},
        {"text": "Only confirmed tasks with owners reach a test tracker, once each, through the same approval path as the store. A changed page needs fresh review."},
        {"text": "An unauthorised reader cannot see private text or its derived tasks. List and remove the saved page and its local derivatives by source."}
      ],
      "pieces": {}
    },
    "connect": {
      "summary": "Let an owner authorise a new source and inspect a small, restricted sample from the CLI. Keep service-specific code in the connector.",
      "proof": "Watch a new operator connect and revoke a source without developer help. Record where they get stuck.",
      "doneWhen": [
        {"text": "Add a read-only source without changing the engine. Show who authorised it, what it can access and how to disconnect it."},
        {"text": "Only allowed fields appear in samples and logs. Revoked or expired access stops reads and tells the owner; no secret appears in workspace files."}
      ],
      "pieces": {}
    },
    "why": {
      "summary": "Compare a report with the live source before explaining a drop. Show which products or places account for the difference.",
      "proof": "Replay a known incident with an operator. Compare time to the correct diagnosis and count unsupported explanations.",
      "doneWhen": [
        {"text": "An incomplete day or stopped feed is flagged, not described as lost sales. A resumed import matches an uninterrupted one."},
        {"text": "For a real drop in the example, the breakdown reconciles to the total. Trace it to rows and dates, distinguish contribution from cause and retrieve the saved explanation."}
      ],
      "pieces": {}
    },
    "dashboard": {
      "summary": "Generate a page from the CLI with one agreed metric, its definition and the time it was last checked.",
      "proof": "Check whether a team uses the page instead of rebuilding the same report and notices a failed refresh.",
      "doneWhen": [
        {"text": "The page agrees with the CLI after an edit, deletion and repeated update. A reader can inspect the definition and permitted evidence."},
        {"text": "A missed refresh marks the last good result stale. Restricted rows stay hidden even when a reader follows a link."}
      ],
      "pieces": {}
    },
    "tickets": {
      "summary": "Label a small, redacted batch and show the most common reasons for contact, including an unknown category.",
      "proof": "Compare the report with a support lead’s independent review. Check whether they catch an actionable trend sooner.",
      "doneWhen": [
        {"text": "On a held-out labelled sample, report errors by category and count abstentions. A failed agreed quality threshold blocks publication."},
        {"text": "Count each thread once, exclude private fields before interpretation and let an authorised reviewer trace totals to examples."}
      ],
      "pieces": {}
    },
    "invoices": {
      "summary": "Match one document against an order and a delivery. Produce a review list, not a payment.",
      "proof": "Compare with a bookkeeper’s completed batch. Count missed discrepancies, false alarms and review time.",
      "doneWhen": [
        {"text": "Each extracted amount links to the original page. Exact matches reconcile quantities, currency and totals across all three records."},
        {"text": "Duplicates, partial deliveries, uncertain identities and mismatched amounts go to review with reasons. No payment is sent."}
      ],
      "pieces": {}
    },
    "priorities": {
      "summary": "Combine one tracker and one meeting into a single list with a source for each owner and priority.",
      "proof": "Ask a team to use the list at its next planning meeting. Count corrections and repeated disputes.",
      "doneWhen": [
        {"text": "Mentions of the same task produce one item. A disputed owner is flagged unless a documented rule settles it."},
        {"text": "A reviewer’s resolution survives a refresh without hiding new conflicting evidence or revealing restricted notes."}
      ],
      "pieces": {}
    },
    "delete": {
      "summary": "Preview everything linked to one invented identity. Separate confirmed matches, possible matches and records that must be kept.",
      "proof": "Have a data owner audit a rehearsed request against an independent inventory of copies and exceptions.",
      "doneWhen": [
        {"text": "A dry run changes nothing. Ambiguous matches and required retention are reported; an unrelated person with the same name is untouched."},
        {"text": "After authorisation, remove eligible originals, records and derived results. Sync or restore must not silently recreate them."},
        {"text": "An unconfirmed external deletion stays pending. Export a receipt showing verified removals and exceptions without copying erased details."}
      ],
      "pieces": {}
    },
    "groups": {
      "summary": "Preview the exact eligible group, exclusions and destination. Use invented customers and a test destination.",
      "proof": "Ask an operator to reconcile membership and opt-outs independently before considering live use.",
      "doneWhen": [
        {"text": "Excluded, deleted and opted-out people are absent. A changed membership or destination invalidates approval; a late opt-out blocks the send."},
        {"text": "The sandbox receives only the approved fields and members once. Reconcile delivery counts and report observed outcomes without claiming causation."}
      ],
      "pieces": {}
    },
    "experiment": {
      "summary": "Replay a completed test using a written plan, then run a time-compressed simulation with a control group.",
      "proof": "Have an independent reviewer reproduce the decision from the plan and results, including an inconclusive case.",
      "doneWhen": [
        {"text": "Replay reproduces assignments and the planned metric. Changing the plan makes a new version, never a silent edit."},
        {"text": "Only an approved simulation starts. Restarting preserves groups; missing data or insufficient evidence prevents declaring a winner."}
      ],
      "pieces": {}
    },
    "fraud": {
      "summary": "Score historical orders, then replay events for reviewers. No live orders are held.",
      "proof": "Compare shadow decisions with confirmed outcomes. Measure missed fraud, legitimate orders flagged, review load and latency.",
      "doneWhen": [
        {"text": "Use only information available at decision time. Report false positives and missed cases on later labelled orders against agreed limits."},
        {"text": "Duplicate, late or incomplete events never trigger a live hold. Show reviewers the evidence and record their decision."},
        {"text": "In a simulator, enforce a hold cap and immediate stop control. When checks fail or limits are reached, route to review instead."}
      ],
      "pieces": {}
    }
  }
};
