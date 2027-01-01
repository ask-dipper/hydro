---
concept: audit-event
area: kernel
status: draft
summary: "A permanent record that a principal attempted or completed something in the workspace."
---

# Audit event

A permanent record that a principal attempted or completed something in the workspace.

## Contents

Who acted and for whom, what they called, its target, the access and policy decision, any confirmation or approval, the outcome, the time, the commit of the work, the commit of the policies applied, and the related run or conversation.

## Rules

- Events are append-only. No operation edits or deletes one.
- Denied, failed and repeated attempts are recorded too. A repeat points to the first attempt.
- Never sample required events. Link each attempt to its diagnostics when available. The event must explain the decision even after those diagnostics expire.
- Reading or exporting diagnostics and enabling more detailed logging are themselves audited.
- A change inside the workspace is saved [together with its event](operation.md#repeated-calls). If one cannot be saved, neither is.
- An external action also has an [action record](../work/action-record.md), saved before it is sent. If that fails, the action does not happen.
- Sensitive inputs are masked. Secret values are never recorded.
- Events can be searched from every interface, subject to policy, and exported.

## First terminal path

Use `audit.list` with a run ID to follow an action. Current run readers can see its redacted history. Workspace-wide search, including lookup by trace alone, needs `audit.read` on `workspace/current`. A trace or run ID is never a credential. Results are newest first. Use the oldest event's ID as `before` for the next page. Repeated requests link to the first trace. Follow the run to its pinned work revision, the decision to its responder and the action to its outside result.

## Not this

Run logs explain how code executed. Audit events establish who did what, and under which authority.

## Open questions

- How long are events kept, and how does that fit with requests to delete personal data?
