# Changelog

## 2.3.0 — versioned password hashes, rehashed on sign-in (story 6.10)

### Changed

- New password hashes (sign-up, password reset, change password) carry their algorithm and parameters:
  `v2$scrypt$ln=13,r=8,p=10$<salt>$<key>`, scrypt at N=2^13, r=8, p=10 (one of OWASP's equivalent scrypt minimums;
  8 MiB of memory instead of 32 MiB). Hashing goes through Better Auth's `emailAndPassword.password.hash`/`verify`
  options; nothing is forked.
- A hash with no version prefix (Better Auth's default: scrypt N=2^14, r=16, p=1) still verifies with those parameters.
  When it, or a v2 hash with older parameters, verifies on a password sign-in (`/auth/login`, `/auth/sign-in/email`),
  the password is rehashed with the current parameters for that user (scoped by `userId`, compare-and-set on the old
  hash, `updatedAt` set), after the answer (`waitUntil`) where the Worker has one. A failed rehash is logged as
  `REHASH_FAILED` and never fails the sign-in. `/verify-password` and delete-user never rehash.
- Only canonical legacy rows verify: lowercase hex, a 32-character salt and a 128-character key, exactly as Better
  Auth writes them. A non-canonical legacy row (uppercase hex, another salt or key length, surrounding whitespace) no
  longer verifies, and that user must reset the password.
- Every failed verification spends one current hash's scrypt work (a malformed hash hashes the password once; a legacy
  or older hash is topped up with a throwaway scrypt), the same as an unknown email, so timing does not reveal a hash's
  format.
- The parser is strict: a stored hash that is not exactly one of the two formats, or whose scrypt parameters exceed the
  limits (at most 32 MiB of memory and 2^20 work), does not verify. A malformed stored hash is now a 401 on sign-in,
  where Better Auth's default threw (a 500). Keys are compared in constant time.
- CPU: a current hash takes about twice the time of the legacy one (measured with `pnpm auth:hash-bench`; see the
  README). A legacy account's first sign-in after this release also rehashes once (after the answer where it can).
  Memory: 8 MiB per current hash; verifying a legacy hash still allocates 32 MiB until that account migrates.
- Rate limits: sign-up (`/auth/signup`, `/auth/sign-up/email`) gains a per-email limit, 5/hour, beside the existing
  5/hour per IP. Password sign-in keeps 20 per 10 minutes per IP and 10 per 10 minutes per email. All are manifest
  buckets, changeable per app with `PX_RATE_LIMITS`.

## Unreleased — story 3.8

- Manifest only: each `permissionExempt` entry names its `kind` (`"auth"`), so the app's MCP tools exclude routes by type
  rather than by reading the guard's text. No route or behaviour change; the version is unchanged.

## 2.2.0 — permissions (story 3.4: rbac-policy on every mutating route)

- Manifest `permissionExempt`: the auth endpoints (`POST /auth/signup`, `/auth/login`, `/auth/logout`,
  `/auth/magic-link/confirm` and Better Auth's `/auth/*`) check no workspace permission, each with its reason and the
  guard that protects it, so the route-permission gate (`scripts/lint-route-permissions.ts`) accepts them. No behaviour change.

## 2.1.0 — password reset and email sign-in links (story 3.3)

### Added

- Route option `mailer`, the `transactional-email` capability (`$capability: transactional-email.transactionalEmail`,
  `requiredWhen: "provided"`): wired when an enabled brick provides it, never imported. With it, Better Auth's password
  reset (`/auth/request-password-reset`, `/auth/reset-password`) and the magic-link plugin are on, plus
  `POST /auth/magic-link/confirm` (completes a sign-in link from the app's page). Without it nothing changes.
- Emailed links point at the app's page with the token in the URL fragment (`/#reset-token=`, `/#magic-token=`), never
  in a server-visible URL. A sign-in link signs in only after the user confirms on the page; the confirm route refuses
  another `Origin`, and it and `GET /auth/magic-link/verify` refuse `Sec-Fetch-Site: cross-site`/`same-site`.
- Reset links expire after 30 minutes and sign-in links after 5; both are single-use, and sign-in link tokens are stored
  hashed. A completed reset ends the user's sessions and marks the email verified. Sign-in links never create an
  account, and an unknown email gets the same answer as a known one and no mail. Mail is sent after the answer
  (`waitUntil`) where the Worker has one.
- `PX_APP_BASE_URL` (optional; Studio binds the workers.dev address): the origin of links in emails only. Unset, the
  request's origin is used only when it is in `PX_ALLOWED_ORIGINS`; an untrusted origin or a malformed value mails no
  link (generic 200, logged) and never breaks auth. Better Auth's own base URL stays the request's origin.
- Rate limits: magic-link requests (5/hour per IP, 3/hour per email), completing a reset (10 per 10 minutes per IP),
  confirming a sign-in link and opening Better Auth's link routes (20 per 10 minutes per IP).
- `createBetterAuth` takes a fifth argument, `{ mailer, background }`; `emailLinkOrigin` is exported.

### Changed

- `sessionMiddleware` ignores a stale session (revoked by a password reset, or ended elsewhere) on core-auth's own
  `/api/auth/*` endpoints instead of answering 401, so a browser still holding that cookie can sign in, sign out, ask
  for a reset or open a link. `/auth/me` and `/auth/logout` still answer 401 `INVALID_SESSION` to it, and so does every
  other `/api` route.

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
