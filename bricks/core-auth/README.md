# @tangebricks/core-auth

Email and password sign-up and sign-in (and optional GitHub sign-in) on Better Auth, with sessions in D1. A session is
an `HttpOnly` cookie for browsers or a bearer token for other clients; session tokens are stored only as SHA-256
digests. `sessionMiddleware` (the manifest's `worker.guard`) sets `user` on every `/api` request that carries a valid
session, and answers 401 to a forged or expired one.

Exports: `createAuthRoutes`, `sessionMiddleware`, `requireAuth`, `createBetterAuth`, `resolveAuthSession`, `emailLinkOrigin`
and the types.
Tables: `user`, `session`, `account`, `verification`, all global (identity exists before and across workspaces).
Secrets: `BETTER_AUTH_SECRET` (Studio generates it), and `GITHUB_CLIENT_ID` with `GITHUB_CLIENT_SECRET` for GitHub
sign-in. The brick's own routes answer errors as `{ error: { code, message } }`; Better Auth's endpoints keep Better
Auth's `{ code, message }` for its client.

## Using it

The Reference AI SaaS template (`presets/reference-ai-saas`) uses core-auth as its identity, mounted at `/api`. Its
landing page (`public/app.js`) signs up and in through Better Auth's endpoints; the brick's JSON routes do the same for
any other client:

```sh
# Sign up: 201 { token, user, session } and the session cookie. The same email again: 409 USER_ALREADY_EXISTS.
curl -X POST "$APP/api/auth/signup" -c cookies.txt -H "Content-Type: application/json" \
  -d '{"email":"ada@example.com","password":"correct-horse-battery-staple","displayName":"Ada"}'

# Sign in: 200 { token, user, session }. A wrong password: 401 INVALID_CREDENTIALS.
curl -X POST "$APP/api/auth/login" -c cookies.txt -H "Content-Type: application/json" \
  -d '{"email":"ada@example.com","password":"correct-horse-battery-staple"}'

curl "$APP/api/auth/me" -b cookies.txt                     # { user, session }; no session: 401 UNAUTHENTICATED
curl "$APP/api/auth/me" -H "Authorization: Bearer $TOKEN"  # the same with the bearer token
curl -X POST "$APP/api/auth/logout" -b cookies.txt -H "Origin: $APP"
```

Better Auth's own endpoints are there too, under `/api/auth/*` (`sign-up/email`, `sign-in/email`, `sign-out`,
`get-session`, GitHub's `sign-in/social`). Cookie-authenticated writes must come from an allowed origin (the app's own,
plus `PX_ALLOWED_ORIGINS`); see `createHttpGuard` in the sdk.

- Sign-up is safe to retry: an email (in any letter case) belongs to one user, so a repeated or racing sign-up makes
  no second user and answers 409.
- Each sign-in mints a new session. Signing out ends only that session.

## Password reset and email sign-in links (story 3.3)

core-auth sends no email itself. Its route option `mailer` takes the `transactional-email` capability: the assembler
wires it whenever an enabled brick provides that capability (omnichannel-outbound does), and core-auth never imports
the provider. Without one, `request-password-reset` answers Better Auth's 400 `RESET_PASSWORD_DISABLED` and there is no
magic-link endpoint.

With omnichannel-outbound and no provider configured, the mail goes to its **outbox**: stored in the app's own D1 for 24
hours and delivered to nobody. Read it with the deployment's access key (or as a platform operator) on
`GET /api/message-outbox?recipient=<email>` (see omnichannel-outbound's README). To reach real inboxes, configure a real
provider there.

```sh
# Ask for a reset link: always 200 { status: true, message } for a known and an unknown email alike (no mail for an
# unknown one).
curl -X POST "$APP/api/auth/request-password-reset" -H "Origin: $APP" -H "Content-Type: application/json" \
  -d '{"email":"ada@example.com"}'

# The email holds $APP/#reset-token=<token>: the app's page, with the token in the fragment (never sent to a server).
# The page posts it in the body with the new password (it works once):
curl -X POST "$APP/api/auth/reset-password" -H "Origin: $APP" -H "Content-Type: application/json" \
  -d '{"token":"<token>","newPassword":"a-new-long-password"}'

# Email me a sign-in link: 200 { status: true } for any email; mail only to an existing account.
curl -X POST "$APP/api/auth/sign-in/magic-link" -H "Origin: $APP" -H "Content-Type: application/json" \
  -d '{"email":"ada@example.com"}'

# The email holds $APP/#magic-token=<token>. The page asks the user to confirm, then posts it from the app's origin:
# 200 { ok, user } and the session cookie; a second use is 400 INVALID_TOKEN.
curl -X POST "$APP/api/auth/magic-link/confirm" -H "Origin: $APP" -H "Content-Type: application/json" \
  -d '{"token":"<token>"}'
```

- **Tokens.** A reset link works for 30 minutes, a sign-in link for 5. Each works once (consumed atomically). The
  emailed links carry the token only in the URL fragment, which browsers never send to a server, so it is in no request
  URL, Worker log, Logpush record or tail; no answer and no log line carries it either. Sign-in link tokens are stored
  hashed. (Better Auth's own `GET /auth/reset-password/:token` and `GET /auth/magic-link/verify?token=` still work for
  clients that use them, but core-auth's emails never point at them.)
- **Login CSRF (sign-in links).** Opening a link never signs anyone in: the page asks the user to confirm, then posts
  the token to `/auth/magic-link/confirm`, which refuses another `Origin` (403 `ORIGIN_REFUSED`). On that route and on
  `GET /auth/magic-link/verify` the rule is: `Sec-Fetch-Site: cross-site` or `same-site` is refused (403
  `CROSS_SITE_REFUSED`); `same-origin`, `none` (the user opened the address) and no header (not a browser) pass.
  Residual risk: someone who gets a victim to open the attacker's own sign-in link AND press "Sign in" on the app's page
  signs the victim into the attacker's account. The page says to continue only for a link the user asked for; there is
  no stronger check without binding the link to the browser that asked for it.
- **No account enumeration.** A known and an unknown email get the same status and body. The timing is close but not
  equal: a known email stores a token (one D1 write) where an unknown one reads (one D1 read), and the mail itself is
  sent after the answer (the Worker's `waitUntil`) where there is one, so the provider's latency is not in it. The
  mitigation for the remaining difference is the per-email rate limit (3 requests per email per hour). A sign-in link
  never creates an account (`disableSignUp`): sign-up keeps its own limits.
- **Link origin.** Links point at `PX_APP_BASE_URL` when it is set (an http(s) origin; Studio binds the Worker's
  workers.dev address on deploy). Unset, at the URL the request was served at, but only when that origin is in
  `PX_ALLOWED_ORIGINS` (or is a loopback dev server); otherwise no link is mailed, the answer is the same generic 200 and
  an error is logged. A malformed `PX_APP_BASE_URL` does the same: auth keeps working, only email links stop. Links never
  come from a `Host` or `X-Forwarded-Host` header, and `PX_APP_BASE_URL` shapes email links only: Better Auth's own base
  URL (and so the GitHub OAuth redirect URI) stays the request's origin.
- **Sessions.** A completed reset ends every session of that user and marks the email verified (the reset proved
  control of the mailbox), so a later sign-in link keeps the new password. The first sign-in by link to an account whose
  email was never verified removes its password and other sign-in methods and ends its sessions (Better Auth's defence
  against an account someone else pre-registered with that email), then marks the email verified. A browser still
  holding a revoked session cookie can use core-auth's own `/api/auth/*` endpoints (sign in again); every other route
  answers it 401 `INVALID_SESSION`.
- **Rate limits** (manifest, per IP and per email, failing closed): reset requests 5/hour per IP and 3/hour per email;
  sign-in link requests 5/hour per IP and 3/hour per email; completing a reset 10 per 10 minutes per IP; confirming a
  sign-in link 20 per 10 minutes per IP; opening Better Auth's reset and sign-in link routes 20 per 10 minutes per IP.
  Password sign-in (`/auth/login`, `/auth/sign-in/email`) 20 per 10 minutes per IP and 10 per 10 minutes per email;
  sign-up (`/auth/signup`, `/auth/sign-up/email`) 5/hour per IP and 5/hour per email. Each bucket's numbers can be
  changed per app with `PX_RATE_LIMITS`. Better Auth's own limiter adds 3 per 10 s on `/sign-in/*`.

## Password hashes (story 6.10)

Each stored password hash says how it was made, so the parameters can change without locking anyone out:

```text
v2$scrypt$ln=13,r=8,p=10$<salt: 16 bytes hex>$<key: 32 bytes hex>     current (ln is log2 of N)
<salt: 32 hex>:<key: 128 hex>                                           legacy: Better Auth's default, N=2^14 r=16 p=1
```

- **Rehash on sign-in.** When a password sign-in (`/auth/login`, `/auth/sign-in/email`) verifies a legacy hash, or a
  v2 hash with older parameters, core-auth hashes the password again with the current parameters and stores it for that
  user, after the answer (`waitUntil`) where the Worker has one, so its CPU does not delay the sign-in. The update is
  scoped to the user and replaces only the exact hash that verified (a password changed meanwhile is never
  overwritten), and sets `updatedAt`. It is best-effort: a failure is logged as `REHASH_FAILED` and the sign-in still
  succeeds. Other checks of the current password (`/verify-password`, delete-user) never rehash. Every write of a new
  password (sign-up, reset, change) stores the current format; a sign-in link stores no password.
- **Equal work on failure.** Every failed verification spends the scrypt work of one current hash: a malformed stored
  hash hashes the password once, and a failure on a cheaper legacy or older hash is topped up with a throwaway scrypt.
  An unknown email costs the same (Better Auth hashes once). So a failed sign-in's timing does not tell which format an
  account's hash is in. The tests check this by work factor (N·r·p), not by the clock.
- **Strict parsing.** Anything that is not exactly one of the two formats does not verify, and never throws: a corrupt
  stored hash is a failed sign-in (401), not a 500. A v2 hash's parameters must stay within 32 MiB of scrypt memory
  (128·N·r) and 2^20 work (N·r·p), checked before scrypt runs, so a tampered row cannot make a sign-in allocate or spin
  without bound. Keys are compared in constant time. Nothing logs a password or a hash.
- **Accounts that never sign in again** keep their legacy hash, which still verifies. A password reset also replaces it.
  Only the canonical legacy form verifies (lowercase hex, a 32-character salt and a 128-character key, as Better Auth
  writes it); any other row does not, and that user must reset the password.

### Why these parameters

Measured in workerd (Miniflare) with `pnpm auth:hash-bench`, one hash per request, median of 15 (one developer
machine; the platform's CPU is in the same range but not identical):

| Candidate | ms | OWASP (2026) | Note |
| --- | ---: | --- | --- |
| scrypt N=2^14 r=16 p=1 (legacy, Better Auth's default) | 74 | below: 2/5 of the minimum work | 32 MiB |
| scrypt N=2^14 r=8 p=1 | 39 | below: 1/5 of the minimum work | 16 MiB |
| **scrypt N=2^13 r=8 p=10 (current)** | **154** | **minimum** | **8 MiB** |
| scrypt N=2^14 r=8 p=5 | 161 | minimum | 16 MiB |
| scrypt N=2^15 r=8 p=3 | 199 | minimum | 32 MiB |
| PBKDF2-SHA256 600,000 (WebCrypto) | 295 | minimum | above the platform's PBKDF2 iteration cap (reported as 100,000) |
| PBKDF2-SHA256 100,000 (WebCrypto) | 51 | below: 1/6 of the minimum | |
| PBKDF2-SHA512 220,000 (WebCrypto) | 137 | minimum | above the platform's PBKDF2 iteration cap |

The trade-off, honestly: **no option that meets OWASP's current minimum is cheaper in CPU than the legacy hash.**
OWASP's scrypt minimums all ask for N·r·p of about 2^19.3 to 2^20, and the legacy default is 2^18, so it was already
below the minimum; the cheaper candidates are further below it. The current parameters are the cheapest OWASP scrypt
minimum: about twice the legacy CPU per hash (one sign-up or sign-in, about 155 ms), with a quarter of its memory
(8 MiB instead of 32 MiB). Verifying a legacy hash still allocates its 32 MiB, so until those accounts have signed in
once (or reset), their sign-ins keep that peak. PBKDF2 at OWASP's
counts is either slower or beyond what the platform accepts. No password hash at an OWASP minimum fits the Workers
Free plan's 10 ms CPU limit; an app that signs people up should run on a plan with a higher CPU limit. Changing
`CURRENT_SCRYPT` in `src/password.ts` is safe at any time: existing hashes keep verifying and move to the new
parameters on their next sign-in.

## Conformance

`test/conformance.workerd.test.ts` runs the shared brick conformance kit (migrations, idempotent writes, the error
contract, secret scope; tenant isolation has no workspace data to probe, so the routes are declared global) plus racing
sign-up tests and user-to-user session isolation tests.

## Permissions

These writes check no workspace permission, each for its reason (manifest `permissionExempt`):

| Route | Why | Guarded by |
| --- | --- | --- |
| `POST /auth/signup` | auth endpoint: creates an account before any session or workspace exists | `auth.api.signUpEmail` |
| `POST /auth/login` | auth endpoint: signs in with a password before any session or workspace exists | `auth.api.signInEmail` |
| `POST /auth/logout` | auth endpoint: ends the caller's own session (requireAuth), outside any workspace | `requireAuth` |
| `POST /auth/magic-link/confirm` | auth endpoint: completes a sign-in link, authorised by its single-use token from the app's own origin | `crossSiteRefusal` |
| `ALL /auth/*` | auth endpoints: Better Auth's own handler (sign-in, password reset, sessions), outside any workspace | `auth.handler` |
