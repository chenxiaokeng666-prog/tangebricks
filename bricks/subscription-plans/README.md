# @poc/subscription-plans

Plans and each workspace's subscription: a platform-wide plan catalog with prices and features, one subscription per
workspace (provisioned on the default tier the first time it is read), feature and quota checks, and optional plan
credits granted through credit-wallet once per period.

Exports: `createPlanRoutes`, `createPlanEntitlementMiddleware`, `planEntitlementMiddleware`, `requireFeature`,
`PlanService`, `runPlanCreditSweep` and the types. Tables: `sub_plans` (global), `sub_subscriptions`. Every error answer
is `{ error: { code, message } }`.

## Using it

The brick is part of the Reference AI SaaS template (`presets/reference-ai-saas`). There it is mounted at `/api`; the
`/api/subscriptions` routes sit behind the workspace guard and act on the workspace named by `x-workspace-id` (the
caller must be a member). Sign in with core-auth first so `cookies.txt` holds the session.

Every cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` below sends `Origin: $APP`: the app's CSRF guard refuses
a cookie-authenticated write from any other origin (403 `CSRF_ORIGIN_MISMATCH`), and curl sends no `Origin` by itself.
Reads and API-key (bearer) calls need none.

```sh
curl "$APP/api/plans" -b cookies.txt                                              # the public plan catalog
curl "$APP/api/subscriptions/current" -b cookies.txt -H "x-workspace-id: $WS"     # provisions the default tier once

# Owner or admin only. A retry to the plan the workspace already holds changes nothing.
curl -X POST "$APP/api/subscriptions/change" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" \
  -H "Content-Type: application/json" -d '{"planId":"free"}'
curl -X POST "$APP/api/subscriptions/cancel" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" \
  -H "Content-Type: application/json" -d '{"immediately":false}'

# A platform operator (PX_PLATFORM_OPERATORS) creates or updates a plan. Workspace roles cannot.
curl -X POST "$APP/api/plans" -b cookies.txt -H "Origin: $APP" -H "Content-Type: application/json" \
  -d '{"id":"pro","name":"Pro","priceCents":4900,"billingInterval":"month","features":{"deep_ai":true,"max_members":10}}'
```

Gate one of your routes on a plan feature:

```ts
import { requireFeature } from "@poc/subscription-plans";

app.post("/api/ai/deep-analysis", requireFeature("deep_ai"), handler); // 403 FEATURE_NOT_AVAILABLE otherwise
```

- A switch to a priced plan needs a paid state and may not cost more than the current plan (402 `PAYMENT_REQUIRED`);
  a plan id with no plan row is 404 `PLAN_NOT_FOUND`.
- With the `planCredits` setting (`"free:100,pro:1000"`) and credit-wallet enabled, each plan's credits are granted once
  per `creditPeriod`, on read and by the per-minute sweep.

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
| `subscription-plans/subscriptions.change` | Switch the workspace to another plan | owner, admin | yes |
| `subscription-plans/subscriptions.cancel` | Cancel the workspace subscription | owner, admin | yes |

These writes check no permission, each for its reason (manifest `permissionExempt`):

| Route | Why | Guarded by |
| --- | --- | --- |
| `POST /plans` | platform-operator route: gated by the operator check (platformOperatorRefusal), no workspace role may call it | `platformOperatorRefusal` |
