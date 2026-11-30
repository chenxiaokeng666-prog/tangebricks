# Public API Keys (`@tangebricks/public-api-keys`)

Workspace API keys (`sk_live_…`) for server-to-server calls. Only the SHA-256 hash of a key is stored. The raw key is
returned once, in the response that creates it. Every error this brick answers is `{ error: { code, message } }`.

## Using it

In the Reference AI SaaS template (`presets/reference-ai-saas`) the routes are mounted at `/api` behind the workspace
guard. Sign in (core-auth sets the session cookie), create a workspace, then act as its owner or admin.

Every cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` below sends `Origin: $APP`: the app's CSRF guard refuses
a cookie-authenticated write from any other origin (403 `CSRF_ORIGIN_MISMATCH`), and curl sends no `Origin` by itself.
Reads and API-key (bearer) calls need none.

```sh
# Create a read-only key. Send an Idempotency-Key so a retried request cannot mint a second key.
curl -X POST "$APP/api/api-keys" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" -H "Idempotency-Key: ci-reader-2026-11" -d '{"name":"CI reader","scopes":["read"]}'
# 201 { "rawKey": "sk_live_…", "key": { "id": "key_…", … }, "warning": … }   (the only time the secret is shown)
# A retry with the same Idempotency-Key and body: 200 { "rawKey": null, "key": { same key }, "replayed": true }.
# The same Idempotency-Key with another body: 409 { "error": { "code": "IDEMPOTENCY_KEY_REUSED", … } }.
# A retry after that key was revoked: 409 IDEMPOTENCY_KEY_USED_BY_REVOKED_KEY; send a new Idempotency-Key.

# Call any workspace-guarded route of the app with the key instead of a session.
curl "$APP/api/meters" -H "Authorization: Bearer sk_live_…"

curl "$APP/api/api-keys" -b cookies.txt -H "x-workspace-id: $WS"                  # list (masked)
curl -X DELETE "$APP/api/api-keys/key_…" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS"  # revoke now
```

An Idempotency-Key (1 to 200 characters) belongs to the workspace. If the first answer was lost, the secret cannot be
shown again: revoke the key and create a new one with a new Idempotency-Key. Once its key is revoked, the old
Idempotency-Key answers 409 `IDEMPOTENCY_KEY_USED_BY_REVOKED_KEY` and creates nothing.

## Authenticating with a key (Story 1.11)

In an assembled app that includes this brick, the workspace-guarded API routes (the paths a workspace guard is
mounted on) accept a key in either header:

- `Authorization: Bearer sk_live_…`
- `X-API-Key: sk_live_…`

The brick's `apiKeyIdentity` step (manifest `worker.identityAlternative`) runs on those paths only, before the
session identity. On every other path (sign-in, profile, workspace management, webhook ingress) a key header is
ignored: no authentication and no 401, so those routes behave exactly as they do without it.

- **No key header:** the request goes on to the session identity unchanged.
- **Valid key:** the step sets the `authenticatedBy: "api-key"` marker, which only it sets. The caller is
  `apikey:<keyId>`. The verified request context is
  `{ userId: "apikey:<keyId>", workspaceId: <the key's workspace>, role: <the key's role> }`. The session identity
  does not run.
- **Unknown, revoked or expired key, or a creator who lost the rights to it:** `401 { error: { code: "INVALID_API_KEY", message } }`. The
  request never falls through to the session, even when a session is sent alongside. A malformed `X-API-Key` header,
  or two different keys in one request, gets the same answer.
- **Workspace header:** `x-workspace-id` is optional for a key. Naming any other workspace gets
  `403 WORKSPACE_MISMATCH` (from the workspace guard).
- **Suspended workspace:** its keys get `403 WORKSPACE_SUSPENDED` wherever its people do (story 1.10).
- **Unavailable store:** if the key lookup fails, the answer is `503 API_KEY_AUTH_UNAVAILABLE`, never the session.
- **Rate limit:** every request carrying a key header is counted per client IP in bucket `api-key-auth-ip`
  (600 per 60 s, adjustable with `PX_RATE_LIMITS`; fails open with a log line). Over the limit: `429`.
- **Recording use:** `last_used_at` is updated without delaying the request (`waitUntil` when available), and at most
  once a minute per key.

## Scopes

A key is created with one of two scope sets:

- `["*"]` (the default): full access at the key's role.
- `["read"]`: GET, HEAD and OPTIONS only. Any other method gets `403 API_KEY_SCOPE`.

Any other scope list is refused with `400`. A brick that wants finer checks can still use `requireScope("<scope>")`.

## Roles and the creator rule

- A key has a role, `member` (the default) or `admin`. There are no owner keys, and the database refuses one.
- Only a workspace `owner` or `admin`, signed in with a session, can create, list or revoke keys. A key's role can
  never exceed its creator's role. The creator is recorded in `created_by`.
- An API key can never call `/api/api-keys` (`403 API_KEY_FORBIDDEN`). Routes that mint credentials outliving the key
  refuse it the same way through the SDK's `refuseApiKeyCaller`: OAuth client registration, authorize and token,
  inbound-webhook subscriptions, endpoints and secret rotation, SSO connections, and the workspace routes.
- Each time a key is used, its creator must still be a member of the key's workspace, at or above the key's role.
  If the creator was removed, or demoted below the key's role, the key is refused with `401 INVALID_API_KEY`. This is
  the same rule that 1.10 applies to invites. Keys created before migration `0002` have no recorded creator, so they
  are refused. Mint new ones.

## Creating a key

`POST /api/api-keys` with `{ name, scopes?, role?, expiresDays? }`:

- `scopes` is `["*"]` (the default) or `["read"]`.
- `role` is `member` or `admin`.
- `expiresDays` is optional, a whole number from 1 to 3650. An expired key is refused like a revoked one.

## Conformance

`test/conformance.workerd.test.ts` runs the shared brick conformance kit (migrations, tenant isolation, idempotent
writes, the error contract, secret scope) plus racing-create and racing-revoke tests.

## Permissions

Each write checks one permission with the sdk's `requirePermission` (story 3.4). The ids are stable and listed in the
catalog; across an app a permission is named `<brick>/<resource>.<action>`. Without rbac-policy the default roles
decide. With it, a custom role also passes only through an exact grant of that name (resource `<brick>/<resource>`,
action `<action>`), and only for a delegable permission: never for an owner-only one, nor one marked not delegable.

| Permission | What it allows | Default roles | Delegable |
| --- | --- | --- | --- |
| `public-api-keys/api_keys.read` | List the workspace API keys (masked) | owner, admin | yes |
| `public-api-keys/api_keys.create` | Create an API key | owner, admin | yes |
| `public-api-keys/api_keys.revoke` | Revoke an API key | owner, admin | yes |

## The app's MCP endpoint (Story 3.8)

With audit-trail enabled too, the assembled app serves an MCP server at `/mcp` for other AI agents, authenticated by
these keys only (`Authorization: Bearer sk_live_…`; a cookie is never read). `apiKeyMcpAuthenticator` (manifest
`worker.mcpAuthenticator`) checks the key exactly as `apiKeyIdentity` does, behind the same per-IP limiter. Each tool is
one of the app's workspace routes, and a tool call is sent back into the app with the same header, so the key's
workspace, role and scopes apply as over HTTP: a `["read"]` key lists read tools only and its writes are refused (403
`API_KEY_SCOPE`). This brick's own key routes are never tools. See `docs/mcp-on-your-app.md`.
