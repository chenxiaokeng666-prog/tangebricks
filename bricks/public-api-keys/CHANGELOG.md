# Changelog

## 3.0.0 — permissions (story 3.4: rbac-policy on every mutating route)

### Breaking

- A caller who may not manage keys now gets 403 `FORBIDDEN_PERMISSION` (with `permission`, for example
  `"public-api-keys/api_keys.create"`) instead of `FORBIDDEN`. Clients: match `FORBIDDEN_PERMISSION`; the status is still 403.

### Added

- Key management checks `public-api-keys/api_keys.read`, `api_keys.create` and `api_keys.revoke` (owner or admin by
  default, as before) with the sdk's `requirePermission`. Creating a key still needs the creator to be an owner or admin,
  whatever a resolver allows: a key never acts above its creator.
  With rbac-policy installed, a custom role passes only through an exact grant of the qualified permission (resource `<brick>/<resource>`, action `<action>`); wildcard and unqualified grants never count, and an owner-only permission is never delegated.
- Manifest `permissions` and `permissionHelpers` (`keyManager`).

## 2.0.0 — conformance kit (story 3.2)

### Breaking

- Every error answer of the routes, `apiKeyIdentity`, `apiKeyMiddleware` and `requireScope` (their 401, 403, 429 and
  503 included) has the shared shape `{ error: { code, message } }` (`requireScope` keeps `requiredScope` alongside).
  Before, `error` was a string and the code, when there was one, sat at the top level. The codes are unchanged
  (`INVALID_API_KEY`, `API_KEY_SCOPE`, `API_KEY_FORBIDDEN`, `API_KEY_AUTH_UNAVAILABLE`, `FORBIDDEN`), plus
  `MISSING_WORKSPACE_CONTEXT`, `INVALID_JSON`, `VALIDATION_ERROR`, `ROLE_ABOVE_CREATOR`, `NOT_FOUND`, `UNAUTHORIZED`
  and `RATE_LIMITED` where there was none. Clients: read `body.error.code` (and `body.error.message`) instead of a string `body.error` or a top-level `code`.
- `ApiKeyService.createKey` returns the `CreateKeyResult` union: on success `replayed` tells a new key (`rawKey: string`)
  from a replay (`rawKey: null`); failures carry `errorCode`. Callers must narrow on `ok` and `replayed` before using
  `rawKey`.

### Added

- `POST /api-keys` honours an `Idempotency-Key` header (1 to 200 characters): one key per header value in the
  workspace. A retry with the same name, scopes, role, expiry and creator answers 200 with the stored key,
  `rawKey: null` and `replayed: true`; anything else with that header value answers 409 `IDEMPOTENCY_KEY_REUSED`, and a
  retry after the key it made was revoked answers 409 `IDEMPOTENCY_KEY_USED_BY_REVOKED_KEY` (send a new
  Idempotency-Key). Racing retries create one key. Without the header nothing changes. `createKey` takes
  `idempotencyKey`.
- Migration 0003: `idempotency_key`, `idempotency_request` and a unique index on `(workspace_id, idempotency_key)`.
  Additive.
- Runs the shared brick conformance kit (`test/conformance.workerd.test.ts`).

## 1.0.0 — initial versioned release
