# Changelog

## 2.0.0 — conformance kit (story 3.2)

### Breaking

- Every error answer of the routes and the IP-rule check has the shared shape `{ error: { code, message } }` (codes
  `MISSING_WORKSPACE_CONTEXT`, `INVALID_JSON`, `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`, and `IP_BLOCKED` for the
  middleware's 403). Before, `error` was a plain string. Clients: read `body.error.code` (and `body.error.message`) instead of a string `body.error` or a top-level `code`. The rate limiter's 429 is the SDK's and is unchanged.
- `POST /armor/rules` and `DELETE /armor/rules` are owner/admin only (403 `FORBIDDEN` for a plain member). Before, any
  member could block the owner's own IP. Reading rules and incidents is unchanged.

### Added

- Runs the shared brick conformance kit (`test/conformance.workerd.test.ts`).

### Fixed

- Two racing `POST /armor/rules` for one IP in one workspace could fail with a 500 (the second insert hit the unique
  `(workspace_id, ip_or_cidr)` key). The loser now updates the winner's rule: one rule, both answer 201.

## 1.1.0 — named buckets, per-user key, packable

- `trafficArmorMiddleware({ rateLimit })` takes `bucket` (default `armor`), so an app can mount the middleware several
  times with separate counts, and `key: "user"` (the signed-in user's `uid` or `id`, falling back to the IP). The
  defaults are unchanged: bucket `armor`, keyed by IP.
- The package can be packed and installed outside the monorepo: a `files` list, `license` Apache-2.0 with `LICENSE` and
  `NOTICE`, and a README with a "Using outside the monorepo" section.

## 1.0.0 — initial versioned release
