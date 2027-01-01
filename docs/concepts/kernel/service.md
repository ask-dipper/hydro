---
concept: service
area: kernel
status: draft
summary: "A non-human identity for work that belongs to the workspace, not to one person."
---

# Service

A non-human identity for work that belongs to the workspace, not to one person.

## Shape

```yaml
kind: service
name: nightly_loads
title: Nightly loads
owner: group/data
```

## Rules

- A service gets access by being a member of [groups](group.md), as people do. [Policy](policy.md) limits it in the same way.
- Give each service a narrow group. It is not part of `group/everyone` and cannot join `group/admins`. Use a `service/<name>` member in an ordinary group. The owner group does not automatically grant the service any access.
- [Routines](../work/routine.md) that must outlive one person run as a service.
- Nobody signs in as a service. A person needs permission to start work as one.
- An outside program uses a service through a credential that can expire and be revoked.
- A change to what a service runs takes effect only after someone who may act as that service [authorizes it](../work/routine.md#authorized-versions).
- Audit events name the service, and whoever or whatever started the work.
- A service cannot approve anything, even in a group that approves requests.

## Open questions

- Should each service also be limited to named outside programs and networks?
