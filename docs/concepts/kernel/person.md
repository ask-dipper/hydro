---
concept: person
area: kernel
status: draft
summary: "A human who can sign in to a workspace."
---

# Person

A human who can sign in to a workspace.

## Shape

As the CLI prints it:

```yaml
kind: person
name: maya_chen
title: Maya Chen
email: maya@acme.com
status: active
groups: [group/finance]
```

## Lifecycle

`invited` → `active` ⇄ `suspended` → `removed`

## Rules

- People are recorded [objects](object.md), not files, so personal details stay out of Git history.
- A person signs in as themselves. Accounts are never shared. Changing a sign-in method does not change their workspace identity. Email alone never establishes identity.
- An administrator invites people by default. A workspace may allow first sign-in through a trusted company identity system to create a person with minimal access.
- All access comes from [groups](group.md), so there is one place to look.
- Suspending or removing someone ends their sessions and access immediately, without waiting for a published change. The [last administrator](#the-last-administrator) is the exception.
- [Runs](../work/run.md) and agents acting for a suspended or removed person stop at their next step.
- Removing someone lists the objects they own, so each can get a new owner.
- History keeps their address. Their name and email can be erased.

## Local access controls

An administrator uses `person.suspend` and `person.activate` with a person name. `person.revoke` ends the named person's sessions without suspending them. A person may also revoke their own sessions. Each action needs fresh proof. A suspension withdraws pending requests and stops outstanding personal work at the next check. Reactivation requires a new sign-in and does not revive those requests. Existing outside effects still need their actual outcome recorded.

## The last administrator

- The last active administrator cannot be suspended or removed until someone else becomes one. If two administrators remove each other at once, only the first removal succeeds.
- If that account is compromised, ending its sessions is always possible and immediate.
- Someone with control of the server itself can create the first administrator or replace the last one with a command run there. It ends the old administrator's sessions and is recorded.

### Emergency replacement

Stop the server. With its usual database, authentication secret and `DIPPER_WORKSPACE` set to the installed Git repository, run `pnpm serve recover PREVIOUS REPLACEMENT` on the host. Use person names, not email addresses. The command only replaces the sole active administrator with a different active person already enrolled in the workspace. It is not an HTTP operation.

Both people's sessions end. The former administrator is suspended and loses administrator membership. The replacement must sign in again. The host request and the new Git version share an audit trace. If the command fails after the request is recorded, fix the repository or database and restart. The server must complete the recorded replacement before serving work. It will not accept another replacement instead.

## Open questions

- How long should an unused invitation remain valid?
