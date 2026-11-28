# @poc/rbac-policy

Custom roles and permissions inside a workspace. A role is a named set of `resource:action` permissions (`*` allowed on
either side); roles are assigned to members. `requirePermission(resource, action)` guards a route: the workspace owner
always passes, anyone else needs a role that grants the permission, or gets 403 `{ error: { code: "PERMISSION_DENIED",
message: "Permission denied" }, required: "resource:action" }`. `rbacMiddleware` puts `c.get("rbac").can(resource,
action)` on the request for checks inside a handler. Every error answer is `{ error: { code, message } }`, with any
detail (`required`, `missing`, `invalid`) beside `error`.

Exports: `createRbacRoutes`, `rbacMiddleware`, `requirePermission`, `RbacService` and the types. The routes manage roles
and assignments under `/roles` and `/policies`; `createRbacRoutes({ customRoles, knownPermissions })` turns custom roles
off or restricts permissions to a known list. Tables: `rbac_roles`, `rbac_permissions`, `rbac_role_assignments`.

## Using it

Mounted at `/api` behind the workspace guard (the manifest's `guardPaths`), with an identity brick and multi-workspace
in front. Every request acts in the workspace its `x-workspace-id` header names.

Every cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE` below sends `Origin: $APP`: the app's CSRF guard refuses
a cookie-authenticated write from any other origin (403 `CSRF_ORIGIN_MISMATCH`), and curl sends no `Origin` by itself.
Reads and API-key (bearer) calls need none.

```sh
# Create a role (roles:write; the owner always may). With an Idempotency-Key a retry stores nothing new and answers
# 200 with the stored role; the same key for a different role answers 409 IDEMPOTENCY_KEY_REUSED.
curl -X POST "$APP/api/roles" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" \
  -H "Idempotency-Key: create-editor-role" \
  -d '{"name":"Editor","description":"Edits documents","permissions":[{"resource":"docs","action":"read"},{"resource":"docs","action":"write"}]}'

# Assign it to a member (roles:assign). Assigning twice changes nothing; a role of another workspace is 404 ROLE_NOT_FOUND.
curl -X POST "$APP/api/roles/assign" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" \
  -d '{"userId":"usr_123","roleId":"role_..."}'

curl "$APP/api/policies/check?resource=docs&action=write" -b cookies.txt -H "x-workspace-id: $WS"   # { "allowed": true }
curl "$APP/api/roles" -b cookies.txt -H "x-workspace-id: $WS"                                      # the workspace's roles
curl -X POST "$APP/api/roles/revoke" -b cookies.txt -H "Origin: $APP" -H "x-workspace-id: $WS" -H "Content-Type: application/json" \
  -d '{"userId":"usr_123","roleId":"role_..."}'
```

Guard your own routes with it:

```ts
import { requirePermission } from "@poc/rbac-policy";

app.post("/api/invoices/:id/refund", requirePermission("billing", "refund"), async (c) => {
  /* only the owner, or a member holding billing:refund, billing:*, *:refund or *:* */
});
```

The brick is not part of the Reference AI SaaS template; add it to a blueprint after `multi-workspace`.
`test/conformance.workerd.test.ts` runs the shared brick conformance kit plus racing-write tests.

## Using outside the monorepo

See [Using bricks outside the monorepo](../../docs/using-bricks-outside-the-monorepo.md) for the whole flow.

- **Install from a tarball.** Nothing is published to a registry. Run `pnpm pack` here and in `packages/sdk`, then
  depend on both tarballs (`file:` paths) and override `@poc/sdk` to the sdk tarball. Runtime dependencies: `@poc/sdk`,
  `hono` and `zod`.
- **TypeScript sources.** `exports` point at `src/index.ts`; bundle with wrangler or esbuild.
- **Mount.** The routes and `requirePermission` need the verified workspace: put multi-workspace's
  `workspaceMiddleware` (and `requireNotSuspended`) in front of `/roles`, `/roles/*`, `/policies` and `/policies/*`
  under your prefix, as the manifest's `guardPaths` say, then `app.route("/v1", createRbacRoutes())`.
- **Migrate.** Apply the files listed under `migrations` in `brick.manifest.json`, in that order, to the D1 database
  bound as `DB`, after multi-workspace's.
- **Identity.** The brick authenticates no one. Your identity middleware sets `user` (`{ uid, email? }`).
