---
concept: secret
area: kernel
status: draft
summary: "A credential held by the workspace and referred to by name."
---

# Secret

A credential held by the workspace and referred to by name.

## Shape

```yaml
credentials:
  access_token: secret://shopify_main/access_token
```

## Rules

- Values are encrypted in the workspace, or read from an outside secret store. They never appear in Git, logs, run records or audit events.
- A value can be set, replaced or deleted. No operation returns it.
- Agents, browser code and ordinary [sandboxes](../work/sandbox.md) see only the reference. For [declared requests](../data/connector.md#requests), the platform adds the credential outside the sandbox, only for the connection's exact host.
- A [connection](../data/connection.md) limits where its secrets may be sent.
- A person enters a value through a trusted form or the CLI, not a conversation.
- Creating, using, replacing and deleting a secret each leave an [audit event](audit-event.md).
- [Database connections](../data/connector.md#databases) cannot use a proxy, so the platform makes them itself. Sandboxes never do.

## Direct credential exception

Only when a client library must authenticate inside a [networked step](../work/sandbox.md#custom-network-access) may a human administrator authorize that specific use. This does not override the connection owner's permissions.

- Bind the exception to the reviewed code and dependency versions, step, connection account, destinations and credential scope. Changes require fresh authorization. Recheck current access before release. Record the grant and each use, never the value.
- Use a dedicated, provider-restricted credential with the minimum permissions and a short lifetime where available. Refuse if it cannot be restricted to the approved account and scope. Supply it only to that execution, never to builds, other steps, model inputs or the caller.
- The step and its dependencies can read the value. Review them as trusted for that credential. A proxy cannot prevent misuse at an approved destination. If that risk is unacceptable, keep authentication outside the sandbox.
