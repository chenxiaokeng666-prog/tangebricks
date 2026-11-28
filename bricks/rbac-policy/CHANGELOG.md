# Changelog

## 2.0.0 — conformance kit (story 3.2)

### Breaking

- Every error answer has the shared shape `{ error: { code, message } }`, with detail fields beside `error`.
  `requirePermission` answers 403 `{ error: { code: "PERMISSION_DENIED", message: "Permission denied" }, required }`;
  `GRANT_EXCEEDS_CALLER` keeps `missing`, `INVALID_PERMISSION` / `UNKNOWN_PERMISSION` keep `invalid`. New codes:
  `UNAUTHORIZED`, `MISSING_WORKSPACE_CONTEXT`, `CUSTOM_ROLES_DISABLED`, `INVALID_JSON`, `VALIDATION_ERROR`,
  `ROLE_NOT_FOUND`, `MEMBERSHIP_UNAVAILABLE`, `INTERNAL_ERROR`. Before, `error` was a plain string and `code` sat
  beside it. Clients: read `body.error.code` (and `body.error.message`) instead of a string `body.error` or a top-level `code`.
- `POST /roles/revoke` for a role that does not exist in the caller's workspace answers 404 `ROLE_NOT_FOUND`, as assign
  does. Before, it answered 200 `{ success: false }` (nothing of the other workspace changed).
- `RbacService.createRole` writes `rbac_roles.idempotency_key`, so migration 0002 must be applied before this version
  runs (an assembled app applies it with the rest).

### Added

- `POST /roles` honours an `Idempotency-Key` header (1 to 200 characters): the role is stored once per key in the
  caller's workspace. A retry with the same role answers 200 with the stored role (`replayed: true`); the same key for a
  different role answers 409 `IDEMPOTENCY_KEY_REUSED`. Racing retries store one role. New `RbacService.createRoleOnce`.
- Migration 0002: `rbac_roles.idempotency_key` and a unique index on `(workspace_id, idempotency_key)`. Additive. The
  key is never returned by `GET /roles`.
- Runs the shared brick conformance kit (`test/conformance.workerd.test.ts`).

### Fixed

- Two racing assigns of the same role to the same user failed the second with a 500 (check, then insert).
  `assignRole` now inserts with `INSERT OR IGNORE` on the primary key: both succeed and one row is stored.
- `createRole` writes the role and its permissions in one batch, so a failed permission insert no longer leaves a role
  without its permissions.

## 1.0.1 — packable (story 2.8)

- The package can be packed and installed outside the monorepo: a `files` list, `license` Apache-2.0 with `LICENSE` and
  `NOTICE`, and a README with a "Using outside the monorepo" section. No behaviour change.

## 1.0.0 — initial versioned release
