# Interaction design principles

Dipper is a place to do work. Optimize for a returning user who needs to understand what changed, make a decision and move on. These are interaction rules, not a fixed visual theme.

## Keep the work in view

- Lead with the subject, its current state and the next useful action. Keep frequently compared values aligned, with units, time range and freshness visible. Put configuration and execution details one level deeper.
- Let people ask the agent about the current selection without reconstructing it in chat. Show what the [view](concepts/agent/view.md) shares and let them stop sharing. Don't navigate away from unsaved edits.
- Make an [inline result](concepts/agent/conversation.md#inline-results) useful immediately. Offer exploration or saving without making either mandatory. Preserve filters and explain whether a saved result stays live or is a snapshot.

## Make consequences legible

- Name the action, target and amount: “Refund $50 to order 1042”, not “Continue”. Distinguish requesting, approving and sending. Use the trusted platform surface for decisions, not a custom button that claims authorization.
- Show queued, waiting, failed and unknown outcomes differently. “Waiting for finance” needs an owner and status link. “The shop may have received this refund” needs reconciliation, not a retry button.
- Preserve entered values on validation errors. Explain the problem beside the field and give a next step. Never display missing, restricted or stale data as a fresh zero.

## Verify the interaction

Walk the main task by keyboard and at narrow and wide widths. Check focus after dialogs, readable contrast, text labels beyond color, loading, empty results, denial and interruption. Confirm the same outcome can be inspected from the CLI without relying on screen layout.
