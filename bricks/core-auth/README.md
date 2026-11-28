# @poc/core-auth

Email and password sign-up and sign-in (and optional GitHub sign-in) on Better Auth, with sessions in D1. A session is
an `HttpOnly` cookie for browsers or a bearer token for other clients; session tokens are stored only as SHA-256
digests. `sessionMiddleware` (the manifest's `worker.guard`) sets `user` on every `/api` request that carries a valid
session, and answers 401 to a forged or expired one.

Exports: `createAuthRoutes`, `sessionMiddleware`, `requireAuth`, `createBetterAuth`, `resolveAuthSession` and the types.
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

## Conformance

`test/conformance.workerd.test.ts` runs the shared brick conformance kit (migrations, idempotent writes, the error
contract, secret scope; tenant isolation has no workspace data to probe, so the routes are declared global) plus racing
sign-up tests and user-to-user session isolation tests.
