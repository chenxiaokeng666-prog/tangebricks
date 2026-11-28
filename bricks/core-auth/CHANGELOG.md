# Changelog

## 2.0.0 — conformance kit (story 3.2)

### Breaking

- The brick's own error answers (`/auth/signup`, `/auth/login`, `/auth/logout`, `/auth/me`, `sessionMiddleware`,
  `requireAuth`) have the shared shape `{ error: { code, message } }`, with codes `VALIDATION_ERROR` (keeps `issues`
  alongside), `USER_ALREADY_EXISTS` (409), `SIGNUP_FAILED` (or Better Auth's code), `INVALID_CREDENTIALS`,
  `INVALID_SESSION` and `UNAUTHENTICATED`. Before, `error` was a plain string. Clients: read `body.error.code` (and `body.error.message`) instead of a string `body.error` or a top-level `code`. Better Auth's own endpoints
  behind the `/auth/*` catch-all keep Better Auth's shape for its client.

### Added

- Runs the shared brick conformance kit (`test/conformance.workerd.test.ts`), with racing sign-up tests (one email, one
  user, whatever the letter case) and user-to-user session isolation tests. Tenant isolation is skipped with its reason
  recorded: every route and table is global identity data.

## 1.0.0 — initial versioned release
