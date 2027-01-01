---
spec: authentication
status: draft
summary: "Use embedded Better Auth for sign-in and the kernel for authorization."
---

# Authentication and SSO

Start with small businesses. An administrator can invite a colleague without deploying an identity server, buying a hosted authentication service or setting up a company directory.

## Who owns what

Embed Better Auth in the server with Postgres. Use it for credentials, provider sign-in, sessions and [passkeys](https://better-auth.com/docs/plugins/passkey). The kernel maps each authenticated identity to a workspace principal and checks current groups, tool limits, policy and approvals on every operation. Never use a provider role or an OAuth scope alone to grant access.

## People

- Default to invitations, not open registration. Support email and password, passkeys, Google, Microsoft and an administrator-configured [OIDC provider](https://better-auth.com/docs/plugins/sso). No separate edition for SSO.
- Optionally admit people on first sign-in from a trusted company issuer and tenant. Give minimal access. An administrator may explicitly map trusted group claims to workspace groups at sign-in, subject to the normal access rules. Do not grant access based on an email suffix.
- Keep a stable workspace person independent of sign-in method. Bind external identities by issuer and subject, not email. Linking a new sign-in requires proof of account ownership or audited administrator recovery. Preserve history and group membership across provider changes.
- Use a browser session for the UI. For [people-only decisions](../concepts/kernel/operation.md#only-a-person), use the platform's trusted interface and require fresh proof of presence for sensitive operations and CLI decisions. Bind the challenge to the exact request. Ordinary work reuses the session.
- On first installation the host creates a credential for each person. If installation fails midway, an unbound credential can remain. Retry with the original password. A duplicate email is not proof: authenticate and bind the same identity, then close the temporary session. Never reset an existing password on retry.
- The CLI posts directly to the server at `http://127.0.0.1:PORT`. Ignore environment proxies, including with `NODE_USE_ENV_PROXY=1`. Never follow a redirect, repeat a failed post or echo a broken response. An unconfirmed request may already have been processed.
- `dipper login` works from a protected terminal prompt without a browser. Pass passwords neither on the command line nor in a workspace definition. The server authenticates a signed session handle, never a user ID, email, session ID or bare database token. Fresh password verification must require the same live session before and after checking and must not create a new one. For federated accounts, offer device authorization or a separate browser flow using authorization code with PKCE. Use the OS credential store where available. `dipper whoami`, `dipper sessions` and `dipper logout` inspect identity, list sessions and revoke the current session.

On a machine without a browser or frontend, bootstrap the first administrator, invite a second person, sign in locally, decide a pending request with fresh proof of presence and revoke a session from the CLI. Verify that a cached sign-in alone cannot decide. Test browser-specific behavior separately when that client ships.

## Agents and services

- An external MCP agent uses a separate, revocable OAuth grant. Show the client, workspace, person and requested scopes at consent. Enforce the intersection of current user permissions, agent tools, grant scopes and policy. Never hand out the person's browser session or CLI credentials. Verify client compatibility and revocation before shipping.
- A built-in agent acts under internal delegation. Both kinds of agent remain identifiable in audit history and cannot answer people-only decisions.
- Scheduled routines run as authorized services. Machine integrations use individually revocable, scoped credentials. Neither requires impersonating a person. Incoming webhooks use [connection-specific verification](../concepts/work/webhook.md#inbound).

## Local MCP grant

Run `pnpm demo:mcp` for a disposable workspace, two CLI profiles, the official MCP client and the test shop. This server supports one public client ID, `dipper-mcp`, for software that explicitly implements OAuth device authorization. The ID identifies the flow, **not** a verified application. Only approve codes you just requested yourself. Browser clients expecting authorization code with PKCE need a different flow.

1. Discover the exact loopback resource at `/.well-known/oauth-protected-resource/mcp` and the token and device endpoints at `/.well-known/oauth-authorization-server`. Keep the same host and port after a restart. Do not forward credentials or follow redirects.
2. Form POST `client_id=dipper-mcp`, `resource=http://127.0.0.1:PORT/mcp` and `scope=agent:helper op:run.preview op:run.start op:run.show fn:refund_order` to `/oauth/device`. Supply the actual agent name and the minimum operations and functions. Keep the `device_code` private. Show the person only `user_code` and the verification address.
3. In a separate signed-in terminal run `dipper grant decide --input '{"code":"CODE","choice":"approve"}'`. Check the account, endpoint, revision, agent, requested access and expiration before entering the password. Use `reject` to refuse. The prompt and decision are bound together. The code expires in ten minutes.
4. Poll `/oauth/token` with the same client and resource, the private `device_code` and `grant_type=urn:ietf:params:oauth:grant-type:device_code`. Wait at least the stated interval between attempts. On `authorization_pending`, keep waiting. On `slow_down`, increase the interval by five seconds. The bearer can be collected once. It expires within one hour. There is no refresh token.
5. Present the bearer only at `/mcp`. Inspect `dipper grant list` and revoke with `dipper grant revoke --input '{"grant":"UUID"}'`. A grant survives ordinary sign-out. Suspension, revocation and expiry stop delegated requests and sends. The person session and MCP token are never interchangeable.

Device authorization uses a separate opaque token and code store. Better Auth remains the sign-in provider. The device flow links the exact reviewed grant to one token in a local transaction, without mounting session-issuing endpoints. Store only digests of codes and tokens. A lost token response means starting a new authorization, not reissuing the bearer.

## Leaving the company

The local server checks the signed session against its database row under the same workspace lock as authorization. Revocation, suspension and their audit evidence commit together. After revocation use `dipper logout` to clear the old local profile before signing in again. A second login cannot silently replace the session on disk.

Workspace suspension immediately ends sessions and delegated access, subject to [last-administrator safeguards](../concepts/kernel/person.md#the-last-administrator). Pending work rechecks authority. Independently authorized service work continues. Revoking one agent grant leaves unrelated sign-ins intact.

No SCIM, SAML or background directory synchronization in the initial release. Sign-in claims are not continuous synchronization. Disabling a company login alone may leave an existing session active. For immediate offboarding, suspend the person in Dipper.

## Acceptance scenario

Invite a person without SSO. Link their company login and verify that their workspace identity is unchanged. Authorize an outside agent, then revoke just its grant. The person's browser still works. Suspend the person from another administrator's session and verify that their CLI, browser and delegated calls fail, a pending personal run cannot act, and a separately authorized routine continues.
