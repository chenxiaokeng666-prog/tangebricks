# @tangebricks/metered-usage

Usage metering: a platform-wide catalog of meters (`api_calls`, `tokens`, `storage_gb`, ...), usage events a workspace
sends against them, and per-workspace monthly totals. Each event and its total change are one atomic batch, so racing
events never lose or double-count usage.

Exports: `createMeteringRoutes`, `meteringMiddleware`, `meterRoute`, `MeteringService`, `getCurrentWindow` and the
types. Tables: `meter_definitions` (global), `meter_events`, `meter_aggregates`. Every error answer is
`{ error: { code, message } }`.

## Using it

The brick is part of the Reference AI SaaS template (`presets/reference-ai-saas`). There it is mounted at `/api` behind
the workspace guard; a signed-in member (core-auth's session cookie) names the workspace with `x-workspace-id`.

Every cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` below sends `Origin: $APP`: the app's CSRF guard refuses
a cookie-authenticated write from any other origin (403 `CSRF_ORIGIN_MISMATCH`), and curl sends no `Origin` by itself.
Reads and API-key (bearer) calls need none.

```sh
# A platform operator (a user id listed in PX_PLATFORM_OPERATORS) defines a meter once. Workspace roles cannot.
curl -X POST "$APP/api/meters" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" \
  -d '{"key":"tokens","name":"LLM tokens","aggregation":"sum"}'

# Any member records usage for their workspace. The Idempotency-Key makes a retry count once (200, duplicate: true).
curl -X POST "$APP/api/events" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" \
  -H "Idempotency-Key: chat-turn-8812" -d '{"meterKey":"tokens","value":1532}'

curl "$APP/api/usage" -b cookies.txt -H "x-workspace-id: $WS"                    # this month's totals
curl "$APP/api/usage?windowPeriod=2026-10" -b cookies.txt -H "x-workspace-id: $WS"
curl "$APP/api/meters" -b cookies.txt -H "x-workspace-id: $WS"                   # the meter catalog
```

To meter one of your own routes, put `meterRoute` in front of it; every 2xx answer records one event for the caller's
verified workspace:

```ts
import { meterRoute } from "@tangebricks/metered-usage";

app.post("/api/reports", meterRoute("reports_generated"), handler);
```

- An event always lands in the caller's verified workspace; a `workspaceId` in the body is ignored.
- Idempotency keys (header `Idempotency-Key` or body `idempotencyKey`, the same key) belong to the workspace. The same
  key with another meter or value answers 409 `IDEMPOTENCY_KEY_REUSED`.
- Values must be finite numbers from 0 to 10^12 (400 `INVALID_VALUE`); an unknown meter is 400 `METER_NOT_DEFINED`.

## Conformance

`test/conformance.workerd.test.ts` runs the shared brick conformance kit (migrations, tenant isolation, idempotent
writes, the error contract, secret scope) plus racing-write tests.

## Permissions

Each write checks one permission with the sdk's `requirePermission` (story 3.4). The ids are stable and listed in the
catalog; across an app a permission is named `<brick>/<resource>.<action>`. Without rbac-policy the default roles
decide. With it, a custom role also passes only through an exact grant of that name (resource `<brick>/<resource>`,
action `<action>`), and only for a delegable permission: never for an owner-only one, nor one marked not delegable.

| Permission | What it allows | Default roles | Delegable |
| --- | --- | --- | --- |
| `metered-usage/usage.record` | Record a usage event for the workspace | owner, admin, member | yes |

These writes check no permission, each for its reason (manifest `permissionExempt`):

| Route | Why | Guarded by |
| --- | --- | --- |
| `POST /meters` | platform-operator route: gated by the operator check (platformOperatorRefusal), no workspace role may call it | `platformOperatorRefusal` |
