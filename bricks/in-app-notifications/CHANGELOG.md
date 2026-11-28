# Changelog

## 2.0.0 — conformance kit (story 3.2)

### Breaking

- Every error answer has the shared shape `{ error: { code, message } }` (codes `UNAUTHORIZED`, `FORBIDDEN`,
  `MISSING_WORKSPACE_CONTEXT`, `INVALID_JSON`, `VALIDATION_ERROR`, `NOT_A_MEMBER`, `NOT_FOUND`,
  `IDEMPOTENCY_KEY_REUSED`). Before, `error` was a plain string. Clients: read `body.error.code` (and `body.error.message`) instead of a string `body.error` or a top-level `code`.
- `PATCH /notifications/:id/read` and `DELETE /notifications/:id` need the verified workspace: without it they answer
  400 `MISSING_WORKSPACE_CONTEXT` (they are behind the workspace guard in an assembled app, so a guarded app sees no
  change). `NotificationService.markAsRead`, `existsForUser` and `delete` take a required `workspaceId`.

### Added

- `POST /notifications` honours an `Idempotency-Key` header (1 to 200 characters): the notification is stored once per
  key in the caller's workspace. A retry with the same content (user, title, body, type, action URL and metadata)
  answers 200 with the stored notification (`replayed: true`); the same key with different content answers 409
  `IDEMPOTENCY_KEY_REUSED`. Racing retries store one row. Without the header nothing changes. New
  `NotificationService.createOnce`.
- Migration 0002: `idempotency_key` and a unique index on `(workspace_id, idempotency_key)`. Additive.
- Runs the shared brick conformance kit (`test/conformance.workerd.test.ts`).

### Fixed

- `PATCH /notifications/:id/read` and `DELETE /notifications/:id` match only a notification of the caller's verified
  workspace (or a platform-wide one). Before, a user who belongs to two workspaces could mark read or delete their
  workspace A notification while acting in workspace B.

## 1.0.0 — initial versioned release
