---
concept: view
area: agent
status: draft
summary: "What a person has open in the UI, shared with the built-in agent."
---

# View

What a person has open in the UI, shared with the built-in agent.

It lets someone say "why did this drop?" without explaining what "this" is.

## Shape

```yaml
open: app/weekly_sales
draft: true
inputs:
  dates: last_7_days
  channel: online
selected: { component: by_channel, value: online }
```

## What the agent sees

- The view lists [addresses](../kernel/object.md), inputs, selection and unpublished edits. It does not copy the data on screen.
- The agent reads through [operations](../kernel/operation.md) with the person's current access. Include the displayed result reference when available. If the agent cannot verify the same result, label a fresh read rather than claiming it matches the screen.
- The view is captured when a message is sent, and added to that message. It is left out if nothing changed since the last one.
- Use only the tab that sent the message. Refresh from that tab, never whichever tab now has focus. If it closed or sharing stopped, there is no live view.
- The person can see what is being shared and turn it off.

## What the agent can do

- Open an object, set inputs or point to a component. These change only the screen, and the person can undo them.
- Edit an unpublished [change](../kernel/change.md), with the page updating as it goes. Publishing follows the usual rules.
- The agent does not move someone away from unsaved work, or change the screen after they have moved on to something else.

## Rules

- A view belongs to one person.
- It is not an [object](../kernel/object.md) and has no history beyond the messages that include it.
- Text on the page is untrusted, like any other data.
- With no page open, such as from the CLI, there is no view and the agent works without it.

## Open questions

None for now.
