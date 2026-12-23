// Everything the map says. index.html only draws it.
// This describes the concept: what should be possible, for any kind of data.
window.DIPPER_MAP = {
  // Steps move data or change its form. If something does neither, it's a layer.
  steps: [
    {
      id: "connect", name: "Connect", line: "Reach a system and prove you may",
      kinds: { Sales: "A store or a warehouse", Notes: "Chosen pages in a notes app", Tickets: "A support inbox", Calls: "Recordings in a phone system" },
      branches: [
        { id: "service", name: "Service", does: "Sign in to a tool the business uses.", simple: "Sign in once, choose what may be used and see what's there." },
        { id: "storage", name: "Your storage", does: "Use what's already in a warehouse, database or bucket.", simple: "Point at it. Nothing has to move before it's useful." },
        { id: "file", name: "File", does: "Bring a spreadsheet, export, document or recording.", simple: "Drop it in. Its contents are recognized and described back to you." },
      ],
    },
    {
      id: "read", name: "Read", line: "Get what you need from it",
      kinds: { Sales: "Orders placed last week", Notes: "Pages edited since Monday", Tickets: "New conversations and replies", Calls: "Calls that ended since yesterday" },
      branches: [
        { id: "live", name: "Ask live", does: "Get an answer straight from the source and keep nothing.", simple: "Ask a question and get an answer. Keep the question if it's useful." },
        { id: "all", name: "Take it all", does: "Copy everything, or everything from a period.", simple: "The first load and a later repair work the same way." },
        { id: "changes", name: "Take changes", does: "Copy only what's new, edited or deleted.", simple: "It remembers where it got to, so you don't have to." },
        { id: "events", name: "Receive events", does: "The source tells Dipper the moment something happens, such as a new order or message, so Dipper doesn't have to keep checking.", simple: "Turn it on. Missed and repeated events are handled for you." },
      ],
    },
    {
      id: "store", name: "Store", line: "Keep it, with its history",
      kinds: { Sales: "Orders, including later corrections", Notes: "Each revision of a page", Tickets: "Full threads, with private details removed", Calls: "The audio, plus a record of who, when and how long" },
      branches: [
        { id: "originals", group: "What", name: "Originals", does: "Audio, images, video and documents, exactly as they arrived.", simple: "Any result can take you back to the exact page or minute it came from." },
        { id: "records", group: "What", name: "Records", does: "Lists of things with fields, such as orders or tickets.", simple: "Say what identifies each one. The history is kept for you." },
        { id: "results", group: "What", name: "Results", does: "What a transformation produced, such as labels, transcripts or totals.", simple: "A result can be used, compared and built on exactly like a source." },
        { id: "warehouse", group: "Where", name: "Warehouse", does: "Tables you can query, in a warehouse or database the business owns.", simple: "Choose where writing is allowed. The rest is arranged for you." },
        { id: "bucket", group: "Where", name: "Bucket", does: "Files and very large tables, in object storage the business owns.", simple: "Name it once. Every file stays linked to the records about it." },
      ],
    },
    {
      id: "transform", name: "Transform", line: "Turn it into something useful",
      kinds: { Sales: "Net units by product", Notes: "Commitments, each with an owner", Tickets: "The reason for each contact", Calls: "What was promised, and at which minute" },
      branches: [
        { id: "shape", name: "Shape", does: "Clean, join, filter, count and sum.", simple: "Describe the table you want and check it against examples." },
        { id: "interpret", name: "Interpret", does: "Classify, extract, transcribe, tag or summarize.", simple: "Describe the labels, try 20 examples, see the cost, then run the rest." },
        { id: "relate", name: "Relate", does: "Match records, score them or group similar ones.", simple: "Bring any method. Its inputs, versions and reruns are handled for you." },
        { id: "project", name: "Project", does: "Predict what's next, or simulate a change.", simple: "A forecast works like any other table, clearly marked as not yet true." },
      ],
    },
    {
      id: "deliver", name: "Deliver", line: "Put it where it's needed",
      kinds: { Sales: "A reorder sent to purchasing", Notes: "Tasks in the team's tracker", Tickets: "A weekly summary for the product owner", Calls: "A follow-up task linked to that moment" },
      branches: [
        { id: "system", name: "Another system", does: "Create or change something in a tool the business uses.", simple: "Changing one record or 12,000 works the same way." },
        { id: "screen", name: "Dashboard or app", does: "Show it on a screen people can explore and act from.", simple: "Describe the screen. It uses the same definitions and limits as everything else." },
        { id: "person", name: "Person", does: "Tell whoever needs to know, and hear back.", simple: "Name the person and the reason. Their reply becomes part of the work." },
        { id: "file", name: "File", does: "Produce a document, export or presentation.", simple: "Choose a format. It can still be traced to its sources." },
      ],
    },
  ],

  // Paths that leave the straight line. Drawn above it, lowest first. `at` moves a label along its path.
  links: [
    { id: "save", from: "transform", to: "store", label: "keep the result", does: "What you work out goes back into storage, so it can be used again without redoing it." },
    { id: "fix", from: "store", to: "deliver", label: "corrections and deletions", does: "When something stored is corrected or deleted, the change follows it to everything built from it and every copy sent out.", at: 0.75 },
    { id: "skip", from: "read", to: "transform", label: "use it without storing", does: "Go straight from reading to working. Good for quick answers and data that's already stored elsewhere." },
    { id: "loop", from: "deliver", to: "connect", label: "what happened next is new data", does: "Once something is delivered, the reaction to it comes back in. That's how you learn whether it helped." },
  ],

  // What Dipper itself keeps, whoever owns the data. Every layer except Ask belongs to one.
  groups: [
    { id: "state", name: "State", line: "Where did we leave off?",
      does: "What is true now, and what happened to get here.",
      example: "Tuesday's returns review used version 4 of the list. Two refunds are still waiting." },
    { id: "context", name: "Context", line: "What do we know that matters here?",
      does: "What things mean, why a rule exists and what experience has taught us.",
      example: "Three refunds can belong to one order, so don't count them as three returns." },
    { id: "coordination", name: "Coordination", line: "Who takes it from here?",
      does: "How people, AIs and systems act on the same information without getting in each other's way.",
      example: "The returns lead approves the two refunds. Then the payment tool sends them once." },
  ],

  // At most one cell for each step. Leave one out if it has nothing of its own to say. `ask` is what the layer means there, `does` is the answer it owes you.
  layers: [
    { id: "ask", name: "Ask", line: "Question any step, not only the finished numbers", cells: {
      connect: { ask: "What can I reach?", does: "See every connected system and what's inside it, in plain words." },
      read: { ask: "What does the source say now?", does: "Check the live answer without setting anything up." },
      store: { ask: "What did it say in March?", does: "Ask about any past moment as easily as today." },
      transform: { ask: "How was this worked out?", does: "Go from any number or label to the inputs and method behind it." },
      deliver: { ask: "What did we send, and why?", does: "See each thing that went out, the reason and what happened next." },
    } },
    { id: "record", group: "state", name: "Record", line: "Trace any result back to where it came from", cells: {
      connect: { ask: "Who connected this, and when?", does: "Every connection has an owner, a purpose and a start date." },
      read: { ask: "When was it read?", does: "Every answer carries its source, period and time." },
      store: { ask: "Which version is this?", does: "Nothing is silently overwritten. Any version can be named and compared." },
      transform: { ask: "Which definition made it?", does: "Each result names the exact inputs, code, prompt and AI model used." },
      deliver: { ask: "Who approved it?", does: "The decision, the person and the evidence they saw stay together." },
    } },
    { id: "watch", group: "state", name: "Watch", line: "Notice when something is wrong or different", cells: {
      connect: { ask: "Is the login about to expire?", does: "Hear about a failing connection before the work depends on it." },
      read: { ask: "Did the source change or go quiet?", does: "Notice missing fields, sudden silence and unusual volume." },
      store: { ask: "Is this copy too old?", does: "Know how fresh something is, and stop work that needs it fresher." },
      transform: { ask: "Does the answer look odd?", does: "Flag surprising results and point to what changed underneath." },
      deliver: { ask: "Did it arrive, and did it help?", does: "Check that it landed. Days or weeks later, compare the outcome with what was expected." },
    } },
    { id: "define", group: "context", name: "Define", line: "Say what things mean, once, for everyone", cells: {
      connect: { ask: "What is this system the authority on?", does: "Say which system to believe about which facts." },
      read: { ask: "What does this field mean?", does: "Keep the meaning, unit and quirks beside the field itself." },
      store: { ask: "Is this the same customer?", does: "Recognize one person, product or order across every system." },
      transform: { ask: "Which business rule applies?", does: "One shared definition feeds every report, app and AI." },
      deliver: { ask: "Does it mean the same over there?", does: "Translate into the receiving system's terms without losing meaning." },
    } },
    { id: "learn", group: "context", name: "Learn", line: "Keep the reasons, exceptions and past mistakes", cells: {
      connect: { ask: "Which source do we believe?", does: "When two systems disagree, remember how it was settled." },
      read: { ask: "What's odd about this source?", does: "Remember known gaps, late arrivals and strange values." },
      store: { ask: "Why did it jump in March?", does: "Attach the explanation to the moment, so nobody investigates it twice." },
      transform: { ask: "Which cases need judgement?", does: "Keep people's corrections as examples for next time." },
      deliver: { ask: "What went wrong last time?", does: "Put the lesson beside the next decision it affects." },
    } },
    { id: "decide", group: "coordination", name: "Decide", line: "Limits that hold, and a person's approval where it matters", cells: {
      connect: { ask: "Who may add a system?", does: "Agree who can open a new door, and what it's for." },
      read: { ask: "How much may this read or cost?", does: "Set a budget before the work starts, and stop at it." },
      store: { ask: "What do we keep, and for how long?", does: "Choose what's kept, hidden and deleted." },
      transform: { ask: "Do we trust this label?", does: "Accept a method on evidence, then keep sampling its work." },
      deliver: { ask: "Is this exact change allowed?", does: "Check the limits, get the right yes and check again before acting." },
    } },
    { id: "handoff", group: "coordination", name: "Hand off", line: "Pass work to the next person, AI or system", cells: {
      read: { ask: "New data arrived, so start", does: "Work begins when its inputs are ready, not at a guessed time." },
      store: { ask: "Tell everything that uses this", does: "Everything built from it hears about a new version, a correction or a deletion." },
      transform: { ask: "Who should look at this?", does: "Send unclear cases to the person best placed to judge." },
      deliver: { ask: "Who takes it from here?", does: "Every open item has an owner, a due date and the full story." },
    } },
    { id: "run", group: "coordination", name: "Run", line: "Start on time, wait for weeks if needed, survive failure and know the cost", cells: {
      connect: { ask: "Renew access unattended", does: "Logins refresh themselves. A person is asked only when needed." },
      read: { ask: "Keep going for hours or weeks", does: "Pick up after any pause or failure, and respect the source's limits." },
      store: { ask: "Publish all of it or none", does: "Nobody ever sees a half-finished copy." },
      transform: { ask: "Redo only what changed", does: "Pay for each piece of work once." },
      deliver: { ask: "Never send it twice", does: "If the outcome is unknown, check before trying again." },
    } },
    { id: "access", group: "coordination", name: "Access", line: "Who can see it, and who can act on it", cells: {
      connect: { ask: "Keep passwords away from AIs", does: "People and AIs use a connection without ever holding its password." },
      read: { ask: "Only the approved fields", does: "Private details are left behind unless there's a reason to take them." },
      store: { ask: "Who can open this copy?", does: "A copy is never easier to see than the source it came from." },
      transform: { ask: "A summary stays as private as its source", does: "Privacy follows the data into labels, summaries and totals." },
      deliver: { ask: "Who may say yes?", does: "A person can always decide. An AI can say yes only within limits a person set in advance, and can't widen them." },
    } },
  ],

  // What everything above runs on. It isn't a step or a layer.
  base: {
    id: "server", name: "Dipper server", line: "Runs every step and remembers the work. The business's data stays in its own storage.",
    parts: {
      "Build it in stages": "Start with on-demand CLI runs and a durable decision log. Keep approval and credentials outside the proposer’s control, even on one machine. Add an always-on service when the first scheduled refresh needs it.",
      "What it does": "Runs the five steps, on time, whether or not anyone's laptop is open.",
      "What it keeps": "State, context and coordination, in a small database of its own. It also guards the logins to other systems.",
      "What it doesn't keep": "The business's data. It passes through while work is running, then rests in the warehouse or bucket.",
      "Where it lives": "On an always-on machine in the cloud: one for each business, in its own account or hosted for it.",
      "Who talks to it": "People, AIs, apps and other systems. They all come through the same door, with the same limits.",
    },
  },

  // Real jobs, traced through the map. `on` names each part used and why this job needs it.
  // Each one should stretch the map in a way the others don't.
  goals: ["Set up", "Understand", "Decide", "Act"],
  jobs: [
    { id: "connect", goal: "Set up", name: "Connect a new system", stops: [
      { step: "connect", text: "Someone asks for a system and says what it's for. The right person agrees.", on: {
        "decide.connect": "A new system opens a new door to the business's data, so someone has to agree to it first.",
        "record.connect": "In a year, somebody will ask why this is connected and who wanted it. Write that down now.",
      } },
      { step: "connect", text: "Sign in once, with only the access that's needed.", on: {
        "connect.service": "This is the sign-in itself, with reading and changing allowed separately.",
        "access.connect": "Keep credentials outside the workspace and out of the agent’s reach. The people and AIs using the connection never see it.",
      } },
      { step: "read", text: "Try a small sample and explain what's in it.", on: {
        "read.live": "Look at a few real records before copying years of them.",
        "define.read": "A field called \"status 4\" is useless until someone writes down what it means.",
        "learn.read": "Note the surprises now, such as test orders or dates in another time zone.",
        "access.read": "Choose which fields to take, and leave private ones behind from the first day.",
      } },
      { step: "read", text: "Load the history, then switch to taking only what's new.", on: {
        "read.all": "The first load brings in everything, because there's nothing here yet.",
        "run.read": "Years of history can take hours, so it has to survive a dropped connection.",
        "read.changes": "After the first load, only new and edited records are needed.",
      } },
      { step: "store", text: "Keep it beside everything else, joined to what's already known.", on: {
        "store.records": "Decide what identifies each record, so an edit updates it and doesn't create a second one.",
        "store.warehouse": "It lands where the business's other tables are, ready to be combined.",
        "define.store": "Match its customers and products to the ones already known.",
        "define.connect": "If two systems now hold the same fact, agree which one to believe.",
      } },
      { step: "connect", text: "Keep it healthy after everyone has moved on.", on: {
        "run.connect": "Logins expire. Renew this one quietly, long after the person who set it up has forgotten it.",
        "watch.connect": "If it can't be renewed, tell its owner before the reports go stale.",
        "watch.read": "Systems change without warning. Notice when a field disappears or the data stops.",
      } },
    ] },
    { id: "why", goal: "Understand", name: "Find out why sales dropped", stops: [
      { step: "read", text: "Check the data first. Did sales really drop, or did a source go quiet?", on: {
        "ask.read": "Ask the store directly for yesterday's orders. If totals differ, check coverage and definitions before drawing conclusions.",
        "read.live": "A quick check needs one fresh answer. There's no reason to copy anything yet.",
        "watch.read": "A feed that stopped sending looks exactly like a drop in sales, so rule that out first.",
        "record.read": "Check when each number was read. A report loaded at noon will always look worse than a full day.",
      } },
      { step: "store", text: "Compare with earlier weeks, and with what explained the last drop.", on: {
        "ask.store": "You can only call it a drop by comparing it with what the same week looked like before.",
        "store.records": "The comparison needs past orders, kept with their dates, products and places.",
        "learn.store": "If someone explained a similar dip last spring, start with their answer.",
      } },
      { step: "transform", text: "Split the drop by product, place and customer. Follow whichever part moved.", on: {
        "skip": "The breakdowns are throwaway questions. Most lead nowhere and aren't worth saving.",
        "transform.shape": "Splitting sales by product, place and customer type is grouping and adding up.",
        "ask.transform": "Before blaming one product, check which orders are inside its number.",
      } },
      { step: "deliver", text: "Share the likely cause, the evidence and what's still a guess.", on: {
        "deliver.person": "The answer goes to whoever asked, in words they can question.",
      } },
      { step: "store", text: "Keep the explanation beside that week, so nobody investigates it twice.", on: {
        "save": "This time the finding is worth keeping, unlike the breakdowns along the way.",
        "store.results": "The explanation is something the work produced, so it's stored like any other result.",
        "record.store": "The explanation points to the exact figures it was based on, even if they're corrected later.",
      } },
    ] },
    { id: "fraud", goal: "Decide", name: "Detect fraud", stops: [
      { step: "connect", text: "Connect orders and payments.", on: {
        "connect.service": "Orders live in the store and charges in the payment tool. Spotting fraud takes both.",
      } },
      { step: "store", text: "Keep past orders, so there's something to compare with.", on: {
        "store.records": "\"Unusual\" only means something next to what's usual, so past orders have to be kept.",
      } },
      { step: "read", text: "Hear about each order within seconds.", on: {
        "read.events": "The store tells Dipper the moment an order is placed. Checking every hour could be too late to stop it shipping.",
        "handoff.read": "The order arriving is what starts the check. Nobody has to press anything.",
      } },
      { step: "transform", text: "Score it against past orders and known links between customers.", on: {
        "skip": "The new order is scored straight away. Saving it can wait, but the decision can't.",
        "transform.relate": "This is where the score comes from: how close the order is to known fraud, and which customers share a card or address.",
        "define.store": "Two accounts with one address may be the same person. The score depends on knowing that.",
      } },
      { step: "deliver", text: "Let the clear ones through. Hold the risky ones, within agreed limits.", on: {
        "deliver.system": "Simulate a hold first. A real hold would have to reach the store before shipment.",
        "decide.deliver": "Agree the limits up front, such as \"never hold more than 2% of orders without asking\".",
        "run.deliver": "If the store doesn't reply, check whether the hold worked before trying again.",
      } },
      { step: "deliver", text: "Send unclear cases to a reviewer, with the reasons.", on: {
        "deliver.person": "Someone has to look at the orders that could go either way.",
        "handoff.transform": "An unclear score goes to a named reviewer, with the reasons beside it.",
      } },
      { step: "transform", text: "Learn from good customers held by mistake and fraud that got through.", on: {
        "loop": "A chargeback or a complaint weeks later shows whether the decision was right.",
        "learn.transform": "Each mistake becomes an example the next score can learn from.",
        "decide.transform": "Use those outcomes to decide whether the scoring still deserves to act alone.",
      } },
    ] },
    { id: "experiment", goal: "Decide", name: "Run an experiment", stops: [
      { step: "transform", text: "Write down what you expect, how you'll measure it and when you'll decide.", on: {
        "transform.project": "What you expect to happen is a forecast, so it's marked as not yet true.",
        "define.transform": "Agree exactly what you're measuring before you can see which version is winning.",
      } },
      { step: "store", text: "Save that plan before anything starts, so the goal can't quietly move.", on: {
        "store.records": "The plan is a record too: the goal, the groups and the end date.",
        "store.warehouse": "The plan sits beside the results it will be compared with.",
        "record.store": "The plan is a fixed version. If someone changes the goal later, both versions are visible.",
      } },
      { step: "deliver", text: "Start it for one group, after approval.", on: {
        "deliver.system": "Starting the test means changing something real, such as a price or a page, for one group.",
        "decide.deliver": "Real customers will see it, so someone approves exactly what changes and for whom.",
        "record.deliver": "Keep who approved it and when it began, because the results only count from then.",
      } },
      { step: "read", text: "Collect results for weeks. Speak up if something breaks, and wait if nothing does.", on: {
        "loop": "What customers do after the change is the new data you're waiting for.",
        "read.changes": "Collect only the new results each day, without copying everything again.",
        "watch.read": "If one group stops reporting in week two, you want to know then, not at the end.",
        "run.read": "The work has to stay alive for weeks, through restarts and quiet days, and still finish on the right date.",
      } },
      { step: "transform", text: "On the agreed date, compare what happened with what you expected.", on: {
        "transform.shape": "Add up each group and compare the two totals.",
        "ask.transform": "Whoever decides will want to see how the winner was worked out.",
        "ask.deliver": "Check what each group was actually shown, and when, before trusting the comparison.",
      } },
      { step: "deliver", text: "Ask the owner to stop, extend or roll it out.", on: {
        "deliver.person": "The result is a decision for the owner. Dipper doesn't roll it out by itself.",
        "watch.deliver": "This is the whole point of an experiment: did the change do what we expected?",
        "handoff.deliver": "The decision needs a name and a date, or a finished test sits there for months.",
      } },
      { step: "store", text: "Keep the lesson, including when it didn't work.", on: {
        "save": "The outcome becomes something the next experiment can use.",
        "store.results": "Save the comparison itself, along with the choice it led to.",
        "learn.deliver": "The next person with the same idea should see that it was tried, and what happened.",
      } },
    ] },
    { id: "priorities", goal: "Decide", name: "Track team priorities", stops: [
      { step: "connect", text: "Connect the tracker, chat and meeting notes. Agree which one settles a disagreement.", on: {
        "connect.service": "Priorities are scattered across the tracker, chat and meeting notes.",
        "define.connect": "Decide who wins a disagreement. For example, the tracker is right about owners and the meeting is right about order.",
      } },
      { step: "read", text: "Take what changed, only from places the team has agreed to share.", on: {
        "read.changes": "Only what moved since last time matters. Rereading every message would be slow and costly.",
        "access.read": "Take the agreed channels and pages. Private messages stay private.",
      } },
      { step: "transform", text: "Recognize the same piece of work under three different names.", on: {
        "skip": "Most messages have nothing to do with priorities, so they're read and left where they are.",
        "transform.interpret": "\"Let's park the redesign\" is a priority change written as ordinary chat. Something has to read it and notice.",
        "transform.relate": "\"The redesign\", \"new homepage\" and ticket 214 may be the same piece of work.",
      } },
      { step: "transform", text: "Where the sources disagree, ask the owner and remember the answer.", on: {
        "learn.connect": "Once the owner settles a disagreement, remember it so they aren't asked again next week.",
        "handoff.transform": "When it isn't clear which is right, ask the owner. Don't guess.",
      } },
      { step: "store", text: "Keep the agreed list with its history, and notice what has gone quiet.", on: {
        "save": "The agreed list is new. It didn't exist in any of the sources.",
        "store.results": "Each week's list is kept, so you can see how priorities moved.",
        "watch.store": "Something called a top priority that nobody has touched for three weeks is worth raising.",
      } },
      { step: "deliver", text: "Show what matters now, who has it and what changed since last week.", on: {
        "deliver.screen": "The team needs one place to look, at any time.",
        "deliver.person": "People also hear directly when something of theirs changes.",
        "handoff.deliver": "A priority with nobody's name on it is only a wish.",
      } },
    ] },
    { id: "hide", goal: "Act", name: "Hide a sold-out product", stops: [
      { step: "connect", text: "Connect the store. Allow one kind of change: what's shown in one collection.", on: {
        "connect.service": "Two permissions are enough: read the stock, and change what's in that collection.",
        "access.connect": "An AI does this job from the command line, and it never holds the store's password.",
      } },
      { step: "read", text: "Check the stock now, at every location.", on: {
        "read.live": "A delivery may have arrived this morning. An old copy could hide something that's back in stock.",
        "record.read": "The person approving can see when the stock was checked.",
        "decide.read": "The agent gets only the tools we list for it, and a limit on what each run may cost.",
        "run.read": "An agent that is interrupted picks up where it left off, without proposing the same change twice.",
        "handoff.read": "Start at 9am, when stock runs out or when someone asks. Deciding to start needs no AI.",
      } },
      { step: "transform", text: "Decide which products are sold out.", on: {
        "skip": "The answer is only useful right now, so there's no need to store it first.",
        "transform.shape": "Add up what's left across every size, color and location.",
        "define.transform": "A missing count isn't zero, and a product you can still order in advance isn't sold out. Agree on that first.",
      } },
      { step: "deliver", text: "Suggest hiding one product. Someone approves that exact change.", on: {
        "decide.deliver": "The yes covers this product in this collection. Another product, or a price, isn't included.",
        "access.deliver": "The AI that suggested it can't approve it, unless a person has already allowed that kind of change. The owner can take that permission away at any time.",
      } },
      { step: "deliver", text: "Make the change once. If the store doesn't answer, say so.", on: {
        "deliver.system": "The product has to disappear from the collection in the store itself.",
        "run.deliver": "If the reply is lost, nobody knows whether it worked. Look at the store before doing anything else.",
        "record.deliver": "Keep who approved it, what they saw and what the store said.",
      } },
    ] },
    { id: "invoices", goal: "Act", name: "Match invoices", stops: [
      { step: "connect", text: "Bring in the invoices, and connect the orders and deliveries.", on: {
        "connect.file": "Many invoices arrive as PDFs or scans, with no system to connect to.",
        "connect.service": "What was ordered and what arrived already live in the purchasing and warehouse tools.",
      } },
      { step: "store", text: "Keep each document exactly as it arrived.", on: {
        "store.originals": "If there's a dispute, you need the real invoice, not just the numbers taken from it.",
        "store.bucket": "PDFs and scans are files, so they go in file storage and not in a table.",
      } },
      { step: "transform", text: "Pull out the supplier, items and amounts. Unreadable parts stay unknown.", on: {
        "transform.interpret": "An invoice is a page made for people. Something has to read it and pull out the amounts.",
        "decide.transform": "Check how often it reads amounts correctly before trusting it with payments.",
      } },
      { step: "transform", text: "Match each invoice to an order and a delivery.", on: {
        "transform.relate": "This is the matching itself: which order and delivery does each line belong to?",
        "define.store": "\"Acme Ltd\" on the invoice and \"ACME Limited\" on the order need to count as one supplier.",
      } },
      { step: "store", text: "Save the matches, each linked to the page it came from.", on: {
        "save": "The match is a new fact that didn't exist in the invoice or the order.",
        "store.results": "Saved matches show what's been checked, so nothing gets matched twice.",
        "record.transform": "Anyone checking a payment can go back to the page and line it came from.",
      } },
      { step: "deliver", text: "Send only the mismatches to a person, and remember how they were settled.", on: {
        "deliver.person": "People only see the ones that don't match, which should be a small pile.",
        "handoff.transform": "Each mismatch goes to the person who can settle it, such as whoever placed the order.",
        "learn.transform": "If a supplier always adds a delivery fee, remember that it's fine.",
      } },
      { step: "deliver", text: "Approve the rest for payment, within limits, once each.", on: {
        "deliver.system": "The approved invoices have to reach the tool that pays them.",
        "decide.deliver": "Small exact matches can go through together. Larger ones need a named person.",
        "access.deliver": "The person who entered an invoice shouldn't be the one who approves paying it, and neither should an AI.",
        "run.deliver": "Paying an invoice twice is the mistake this job most needs to prevent.",
      } },
    ] },
    { id: "delete", goal: "Act", name: "Delete a customer's data", stops: [
      { step: "connect", text: "List every system that might know this person.", on: {
        "ask.connect": "You can't delete what you forgot about, so start with a full list of systems.",
        "connect.service": "Their details may be in the store, the inbox, the email tool and more.",
      } },
      { step: "read", text: "Find them in each one, under every name and address they've used.", on: {
        "read.live": "Look in each system as it is now. An old copy could miss something added yesterday.",
        "define.store": "The same person may appear with two emails and an old surname. Miss one and the job isn't done.",
      } },
      { step: "store", text: "Check what must be deleted and what the law says to keep. Then remove it, old versions included.", on: {
        "decide.store": "Some things must be kept, such as tax records. That rule is agreed before anything is removed.",
        "store.originals": "Recordings and documents can contain their details too, not only tables.",
        "store.records": "Older versions have to go as well, or the history still holds their data.",
      } },
      { step: "transform", text: "Find every label, summary and group built from it, and redo or remove them.", on: {
        "fix": "This is the path the deletion follows, from the stored data to everything made from it.",
        "store.results": "Saved labels, summaries and groups can still describe them after the original is gone.",
        "access.transform": "A summary of their complaint is as private as the complaint, so it can't be left behind.",
        "record.transform": "This is how you find them all: each result lists what it was made from.",
      } },
      { step: "deliver", text: "Ask the systems that received a copy to delete it too, and check that they did.", on: {
        "deliver.system": "The email tool has its own copy, so it has to be asked to delete it.",
        "handoff.store": "Everything that used this person's data is told that it's gone.",
        "run.deliver": "If a system doesn't answer, check whether the deletion happened before asking again.",
      } },
      { step: "deliver", text: "Give proof of what was done, without repeating the private details.", on: {
        "deliver.file": "The customer or a regulator may ask for proof, so produce a document they can keep.",
        "record.deliver": "Keep who asked, who approved it and when it was finished, without the details you just deleted.",
      } },
    ] },
    { id: "dashboard", goal: "Understand", name: "Build and use a dashboard", stops: [
      { step: "connect", text: "Build: connect the systems behind the numbers.", on: {
        "connect.service": "Some of the numbers come straight from tools such as the store or the ad account.",
        "connect.storage": "Other numbers are already in the warehouse, so use them where they are.",
      } },
      { step: "read", text: "Build: bring in what's new each morning.", on: {
        "read.changes": "Each morning only yesterday's activity is new.",
        "handoff.read": "The update starts when the new data has arrived, so the page isn't refreshed with half a day missing.",
      } },
      { step: "store", text: "Build: keep the history, so trends are possible.", on: {
        "store.records": "A trend line needs the past, and many tools only show you the present.",
        "store.warehouse": "Dashboards ask lots of questions of big tables, which is what a warehouse is good at.",
        "run.store": "Someone opening the page mid-update sees yesterday's full numbers, never a mixture.",
      } },
      { step: "transform", text: "Build: agree what counts as a sale, then add it up.", on: {
        "transform.shape": "The numbers on the page are orders filtered, grouped and added up.",
        "define.transform": "If sales means one thing here and another in finance's report, nobody trusts either.",
      } },
      { step: "store", text: "Build: save the totals so it opens quickly, for the right people.", on: {
        "save": "The totals are saved so they aren't worked out again for each visitor.",
        "store.results": "The page reads these ready-made totals, so it opens quickly.",
        "access.store": "A regional manager may see only their region, even though the totals cover everyone.",
      } },
      { step: "deliver", text: "Use: open it, filter it and see how fresh it is.", on: {
        "deliver.screen": "This is the dashboard itself.",
        "watch.store": "The page says how old its numbers are, so nobody acts on stale ones.",
      } },
      { step: "transform", text: "Use: select a number to see how it was worked out, and why it jumped in March.", on: {
        "ask.transform": "Selecting a number shows the orders and the definition behind it.",
        "learn.store": "The March jump already has its explanation attached, so nobody asks again.",
      } },
      { step: "deliver", text: "Use: hand anything that needs doing to someone, without leaving the page.", on: {
        "handoff.deliver": "Spotting a problem should lead somewhere, so give it an owner right there.",
      } },
    ] },
    { id: "reorder", goal: "Decide", name: "Reorder stock", stops: [
      { step: "connect", text: "Connect the store, read only.", on: {
        "connect.service": "Stock and sales live in the store. Reading is enough to start with.",
      } },
      { step: "read", text: "Ask for current stock and recent sales.", on: {
        "read.live": "Stock changes by the hour, so ask for the number now and don't trust an old copy.",
        "decide.read": "Set how much it may read, so a simple check can't turn into a huge one.",
      } },
      { step: "transform", text: "Predict how many days are left, using the shared meaning of a sale.", on: {
        "skip": "You only need today's answer, so nothing has to be saved first.",
        "transform.shape": "Turn raw orders into units sold per day.",
        "transform.project": "\"Eleven days left\" is a prediction from recent sales.",
        "define.transform": "Decide whether returns and free samples count as sales. It changes how much you order.",
      } },
      { step: "deliver", text: "Suggest an order within the limits, beside what went wrong last time. Place it once, after approval.", on: {
        "deliver.system": "Prove delivery in a purchasing sandbox before connecting a real supplier.",
        "learn.deliver": "If last year's order arrived three weeks late, show that before someone approves this one.",
        "decide.deliver": "It spends money, so the exact order needs a yes and has to fit the budget.",
        "run.deliver": "If the connection drops, a second try mustn't buy the stock twice.",
      } },
    ] },
    { id: "tickets", goal: "Understand", name: "Explain support tickets", stops: [
      { step: "connect", text: "Connect the support inbox.", on: {
        "connect.service": "The conversations live in the support inbox, so sign in to that.",
        "access.connect": "The AI that labels tickets never sees the inbox password.",
      } },
      { step: "read", text: "Receive each new conversation as it happens.", on: {
        "read.events": "\"Event\" here means a customer writing in. The inbox tells Dipper about each new message, so Dipper doesn't have to keep checking.",
        "handoff.read": "The new message is what starts the labelling. Nobody has to press anything.",
      } },
      { step: "store", text: "Keep the threads, with private details removed.", on: {
        "store.records": "Each conversation is kept with its date, product and customer, ready to count later.",
        "store.warehouse": "The threads sit beside orders, so you can compare complaints with sales.",
        "access.read": "Card numbers and addresses aren't needed to know why someone wrote in, so they're left out.",
      } },
      { step: "transform", text: "Label the reason for each one. A person checks the hard ones, and their corrections are kept.", on: {
        "transform.interpret": "This is the labelling: read the message and decide it's about, say, a late delivery.",
        "learn.transform": "When a person changes a label, that correction becomes an example for next time.",
        "decide.transform": "A person checks a sample first, so you know how often the labels are right.",
        "run.transform": "Only new or changed conversations are labelled, because each one costs money.",
      } },
      { step: "store", text: "Save the labels, so nobody pays for them twice.", on: {
        "save": "The label is new information, so it goes back into storage beside the conversation.",
        "store.results": "The labels are kept as their own table that any report can use.",
        "ask.store": "With labels saved over time, you can ask what people complained about in March.",
      } },
      { step: "transform", text: "Count reasons by product and notice a spike.", on: {
        "transform.shape": "Now it's plain counting: how many of each reason, for each product.",
        "watch.transform": "If \"arrived damaged\" doubles this week, someone should hear without having to look.",
      } },
      { step: "deliver", text: "Hand it to the product owner and update the dashboard.", on: {
        "deliver.person": "The product owner can fix the cause, so tell them directly.",
        "deliver.screen": "Everyone else can see the reasons on a dashboard whenever they like.",
        "handoff.deliver": "The spike gets an owner and a due date, so it doesn't end as an interesting chart.",
      } },
    ] },
    { id: "groups", goal: "Act", name: "Build a customer group", stops: [
      { step: "connect", text: "Use the warehouse the business already has.", on: {
        "connect.storage": "Customer and order history are already in the warehouse. There's nothing new to connect.",
      } },
      { step: "read", text: "Read only the approved customer fields.", on: {
        "read.live": "Query the warehouse where it is. A second copy would only go out of date.",
        "access.read": "Building a group takes purchase dates and products. It rarely needs names or addresses.",
      } },
      { step: "transform", text: "Agree what counts as lapsed, then group similar customers.", on: {
        "skip": "The data is already stored, so go straight to working on it.",
        "define.transform": "\"Lapsed\" might mean six months or twelve. Agree on one before building the group.",
        "define.store": "Someone who bought with two emails should be in the group once.",
        "transform.relate": "This finds customers who behave alike, such as people who only buy gifts.",
      } },
      { step: "store", text: "Save the group as a version you can compare.", on: {
        "save": "The finished group is a new list, so it's kept.",
        "store.results": "The group is stored as a result, with the rule that made it.",
        "store.warehouse": "It goes back beside the customer data it came from, in a place where writing is allowed.",
        "record.store": "You can see who was in the group when the email went out, even after it changes.",
      } },
      { step: "deliver", text: "Adjust it in a small app, approve the whole list and send it to the email tool.", on: {
        "deliver.system": "The group is only useful once it reaches the email tool.",
        "define.deliver": "\"Subscribed\" in the warehouse may not mean \"agreed to marketing\" in the email tool. Check before sending.",
        "deliver.screen": "A small app lets someone move the cut-off and see how many people that adds.",
        "decide.deliver": "Someone approves this exact list. If it changes afterwards, it needs a new yes.",
      } },
      { step: "connect", text: "Read the results back to see if it helped.", on: {
        "loop": "Opens, purchases and unsubscribes come back in as new data.",
        "watch.deliver": "Compare the people who got the email with similar people who didn't.",
      } },
    ] },
    { id: "notes", goal: "Act", name: "Follow up on meetings", stops: [
      { step: "connect", text: "Connect chosen notes and recordings, not everything.", on: {
        "connect.service": "Notes and recordings live in the tools the team already uses.",
        "access.connect": "Dipper is given certain folders. The AI reading them never holds the login.",
      } },
      { step: "read", text: "Take what's new or edited since last time.", on: {
        "read.changes": "People tidy up notes after a meeting, so pick up edits as well as new pages.",
      } },
      { step: "store", text: "Keep the recording and each revision of the notes, so a quote can be traced.", on: {
        "store.originals": "The recording is the proof of what was actually said.",
        "store.bucket": "Audio is a large file, so it goes in file storage.",
        "store.records": "Who attended, when and which notes belong to it are facts you can search.",
        "store.warehouse": "Those facts are a table, so they're kept apart from the audio but linked to it.",
        "record.store": "If the notes are edited later, you can still see the version a task came from.",
      } },
      { step: "transform", text: "Pull out commitments. Missing owners stay unknown.", on: {
        "transform.interpret": "\"I'll send that Friday\" is a commitment hidden in ordinary talk. Something has to spot it.",
        "access.transform": "A task taken from a private meeting stays visible only to people who could see that meeting.",
      } },
      { step: "deliver", text: "Create the approved tasks. Each has an owner and links to the moment it was said.", on: {
        "deliver.system": "The tasks belong in the tracker people already check.",
        "decide.deliver": "Someone confirms the list first, because AI can mistake a joke for a promise.",
        "handoff.deliver": "Each task goes to the person who agreed to do it.",
        "record.deliver": "Each task links back to the minute it was said and the person who confirmed it.",
      } },
    ] },
  ],
};
