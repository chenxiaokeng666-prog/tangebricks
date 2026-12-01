# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) once it reaches 1.0.

## [Unreleased]

### Story 6.14: importer typed responses, pagination and name fidelity

Changed:

- **Collision-safe operation ids.** When several spec operations sanitize to the same id, every one of them (the first
  too) now gets `<base>_<method>` (then `_<method>_2`, ...): at most 64 characters with the suffix, never `__`, never an
  id another operation uses. Each is includable by its own id; naming the shared base id is still refused as
  `OPENAPI_IMPORT_AMBIGUOUS_OPERATION` with the candidates listed. Ids that collide with nothing are unchanged (the five
  packs' ids did not move). The cashfree-pg-min fixture now imports 2/2, Stripe 612/612 and GitHub 1254/1254.
- **OpenAPI auto-pagination.** `has_more`, `next_cursor`, `nextPageToken`, `next` and `Link` responses with the matching
  request parameter get `pagination` (`PAGINATION_MAPPED`). Detected pagination (OpenAPI and Discovery) carries
  `followPages: false` and `maxPages: 5`: one page per run, with `truncated` and `nextCursor`.
- **Path params by wire name.** `callOperation` substitutes a path placeholder from the param whose `wireName` is that
  placeholder, so an altered path param name reaches the wire as the spec wrote it.
- **Importer-aware fidelity checks.** `response_schema_ignored`, `pagination_unmodelled`, the three name classes and
  `op_id_collision_overwrites` are cleared only when the importer's output models them, with a degraded-import test per
  class. The committed baseline is ratcheted down: `response_schema_ignored` 2089 to 362 and `pagination_unmodelled`
  377 to 25 across the corpus; no count rose.

Added:

- **`followPages` node input** (optional boolean) on every paginated integration node, and a `followPages` option on
  `callOperation`; `nextCursor` is absolute (offset/page), and `link` / `bodyNextUrl` nodes get a `pageUrl` input to continue
  from it under the same `allowedHosts` checks. Studio import refuses a colliding base id with `IMPORT_AMBIGUOUS_OPERATION`.
  Curated pack pagination keeps following by default. The `truncated` and `nextCursor` ports lose their
  labels to keep paginated nodes inside the 250-token `get_node` budget.

### Story 6.13: import your own API from Studio and MCP

Added:

- **Import API in Studio and over MCP.** A builder imports an OpenAPI 3.x, Swagger 2.0 or Google Discovery spec, by https
  URL or uploaded file, into one project: `POST /api/projects/:project/integrations/import/preview` shows the importer's
  report (lenient mode, generated curation), `.../proposal` creates a pending proposal with the new human-only
  `set_integration` op (strict-mode manifest, every approximated or unsupported entry acknowledged; refused while a selected
  operation is blocking). The new MCP tool `import_api` (113 definition tokens; Session B 7859 of 8000) runs the same
  service from a URL and always ends in a pending proposal that only a human session can accept (AD-V8).
- **Safe fetch and caps.** Spec URLs only through the sdk's egress guard (https, public addresses, every redirect
  re-checked) with a timeout and a streamed 2 MiB cap; uploads capped while they stream. Private, loopback, metadata,
  plain-http and userinfo URLs are refused with stable codes before any request; a larger spec is 413
  `IMPORT_SPEC_TOO_LARGE`.
- **Per-project integrations** (`state.integrations`, blueprint): manifest, `specHash` and source only (never the spec,
  never a credential), at most 10 per project and 128 KiB each, sharing a 1 MiB content budget with static assets. They
  are merged over the shipped catalog wherever a project's catalog is read (`withProjectIntegrations`, assembler):
  `applyOps`, readiness, diff (`SemanticDiff.integrations`, requires human approval), semantic and build hashes, export
  and import, Studio's runtime executors, the MCP node index, studio-web's palette, the assembler
  (`project-integrations.json`) and the deploy bundle's Workflow registry.
- **Credential scrub** (`@tangebricks/integrations/worker`): sample values on security schemes and credential-named
  parameters and headers, server URL secrets and key-shaped values are removed from the manifest and the report.
- **Live drill** `--integration-import-check` on the reference app (offline tests; the owner runs the live drill).

Changed:

- `@tangebricks/integrations` gains a Worker entry (`./worker`) without the tokenizer or `node:crypto`
  (`importIntegrationCore`, `computeSpecHashWeb`); the CLI, `fidelity:check` and `openapi:import --all --check` are
  unchanged. `computeSpecHash` moved from `util.ts` to `spec-hash.ts` (same export from the package).
- Runtime: binding an integration executor no longer registers its manifest isolate-wide, and project-scoped catalog
  entries are never registered globally; `buildExecutorsFromCatalog` resolves the catalog's own operations first.

### Story 6.11: brick routes as MCP tools on built apps

Added:

- **Routes declared one by one** (assembler, generic). Manifest `httpRoutes`: each route's method, path (relative to the
  mount), `operationId`, summary, the `permission` it checks or its `exempt` kind, its query parameters, whether it reads
  an `Idempotency-Key` header, its JSON body (`body.from`, the zod schema it parses, and `body.schema`, that schema as
  JSON Schema) and `tool: false`. The schema refuses a duplicate route or operationId, a permission the brick does not
  declare, a write with neither a permission nor an exemption (or both), an exemption that is not exactly its
  `permissionExempt` entry, and a GET with an exemption, a body or an Idempotency-Key. A brick without `httpRoutes` is
  valid as before.
- **OpenAPI from declarations.** A declaring brick's operations replace its `GET`/`POST /api/<prefix>` placeholders: the
  declared `operationId`, the security of its guard (workspace header behind a workspace guard), path, query and
  `Idempotency-Key` parameters, the body schema, and `x-px-brick`, `x-px-permission`, `x-px-exempt`, `x-px-tool`,
  `x-px-idempotency-key`. Bricks without declarations keep the placeholders.
- **Brick routes as MCP tools.** `mcp-tools.json` adds every eligible declared route (fail closed: under the brick's own
  workspace-guard paths, not denylisted, not exempt of any kind, a write naming a declared permission, not `tool: false`,
  not the authenticator brick's, and a permission that one of the authenticator's `worker.mcpAuthenticator.keyRoles`
  holds by default, since a key is never granted more). Every `permissionExempt` route is excluded now, not only
  operator ones. Assembly fails, naming both operations, when two operations of an app share an `operationId` (an
  entity's CRUD id and a declared route's, say). `auth` exemptions are documented with no security, like webhook and
  public routes. A tool for a
  route that reads `Idempotency-Key` takes an `idempotencyKey` argument (sdk), sent as that header and nothing else.
  Tool calls still go through the existing `/mcp` sub-request path, so every guard runs unchanged.
- **The eight segment bricks declare every route:** core-auth 2.6.0, rbac-policy 3.1.0, subscription-plans 4.2.0,
  metered-usage 2.2.0, public-api-keys 3.2.0, edge-traffic-armor 3.1.0, platform-admin 2.2.0, in-app-notifications 3.1.0
  (their route body schemas are now exported). The reference template's app gains the subscription-plans, metered-usage
  and edge-traffic-armor tools; no operator, webhook, self, auth or key route is a tool.
- **Drift gate.** `pnpm lint:route-permissions` (in `ci:gates`) fails, for a declaring brick, when a registered route
  (GET included) is not declared or a declared one is not registered, naming it; when the declared permission, exemption,
  query names or Idempotency-Key header differ from the code; and when a declared body schema is not exactly
  `z.toJSONSchema(<from>, { io: "input" })` of the zod schema the brick's `src/routes.ts` exports (zod 4.6.7 generates
  it; `pnpm routes:schemas` writes them).
- **Attack suite.** `packages/assembler/test/brick-tools.attack.test.ts` calls every brick tool of the route-permissions
  app through `/mcp` and the same request over HTTP with the same key: the same status and body for an admin, member and
  read-only key, cross-tenant, an invalid body, the checkout's rate-limit bucket and Idempotency-Key replays.

### Story 6.18: passkeys and automatic plan detection for auth profiles

Added:

- **core-auth 2.5.0: passkeys** (Better Auth's `@better-auth/passkey` 1.7.27 on SimpleWebAuthn 13, all MIT apart from
  `asn1js` BSD-3-Clause, `reflect-metadata` Apache-2.0 and `tslib` 0BSD; WebCrypto only, tested in workerd and in the
  bundled reference app). On both profiles. A signed-in user adds one from a fresh session; anyone signs in with one (no
  email typed). User verification is required; challenges are single-use and expire after 5 minutes; the answer must
  name the app's origin and host; a user lists and deletes only their own. No passkey-first sign-up: every account keeps
  a verified email, and recovery is by emailed code. The relying party is `PX_APP_BASE_URL` (or a trusted request
  origin). Migration `0002_passkeys.sql` (the global `passkey` table, `credentialID` UNIQUE); per-IP rate limits on the
  ceremony routes. `GET /auth/methods` reports `passkeys: true`. The reference page offers "Sign in with a passkey" and,
  after a code sign-in, "Add a passkey", only where the browser has WebAuthn.
- **Plan detection, shown never applied.** Manifest `planHints` (assembler, generic): `{ setting, plan: "workers-paid",
  suggest, message }`. When the blueprint leaves that setting unset and no earlier lock fixed it, Studio's deploy plan
  (`accountPlan` in `POST .../environments/:env/plan`, shown in the plan dialog) and the CLI provisioner plan
  (`planDeploy`, `formatPlan`) read `GET /accounts/{id}/subscriptions` with the deploy token and show the message on
  Workers Paid. Without Billing Read (403), an unknown answer shape or Cloudflare unreachable: "plan unknown". Never a
  blocker; `deploy()` never reads it. core-auth's hint suggests `authProfile: "paid"`. The deploy code names no brick
  (`packages/deploy/src/account-plan.ts`).
- **Security review fixes:** adding, renaming or removing a passkey needs a verified email and a sign-in from the last 10
  minutes; adding one emails the owner; an unproven account's passkeys are removed when the mailbox owner first signs in;
  expired challenge rows are swept and sign-in options have a global cap; the SDK limiter counts IPv6 callers by /64 and
  has a `global` key; Studio keeps each account's plan probe 5 minutes, says "token unavailable" when the deploy token
  cannot be read, and caps the subscriptions answer at 256 KiB.
- **The live drill asks again for `/app.js`** (as it does for `/`) when it is not served yet right after the landing page:
  a changed file is a new asset hash, which can appear later.
- **`pnpm auth:cpu-bench`** measures the passkey register and sign-in requests through the library (about 4 ms of
  estimated CPU each, like the other passwordless paths).
- **`--auth-profile-check`** also registers a passkey on the code session (a software authenticator in the driver: an
  ES256 key, real verification on the live Worker), signs out and signs in with the passkey alone, inside the CPU tail.

### Story 6.17: auth profiles for Workers Free and Paid (passwordless on Free)

Changed:

- **core-auth 2.4.0: `authProfile`, `"free"` (the default for new apps) or `"paid"`.** On `free`, password sign-up,
  sign-in, reset and change answer 403 `PASSWORDS_DISABLED` (no OWASP password hash fits the Workers Free plan's 10 ms of
  CPU); people sign up and in with an emailed 6-digit code (Better Auth's `emailOTP`: stored encrypted, 5 minutes, 3
  guesses, rate-limited per IP and per email), a sign-in link, or GitHub/Google when their secrets are set. `free` needs
  an email sender (refused at assembly without one). `paid` adds story 6.10's passwords and needs Workers Paid.
  `passwords: true` with `free` is refused. Optional Turnstile on sending (`TURNSTILE_SECRET_KEY`), Google sign-in,
  `GET /auth/methods`. See core-auth's README and CHANGELOG.
- **Upgrades keep passwords.** An app that already ran an older core-auth gets `authProfile: "paid"` on upgrade (the
  setting's `upgradeDefault`), shown in the upgrade review; only new apps start passwordless.
- **Templates.** The reference template runs `free`; its landing page offers the emailed code (password forms only on
  `paid`). The ai-credits-saas, b2b-workspace-app, marketplace and stripe-discord-ops templates gain
  omnichannel-outbound, so every template has a sign-in method.

Added:

- **Manifest `settingRules`** (assembler, generic): a brick refuses a combination of its own settings (checked at assembly
  and by `checkBrickConfig`, so Studio and MCP refuse it too), or of a setting and whether the app provides a capability
  (`{ "capabilityProvided": "<capability>", "equals": false }`, checked at assembly).
- **Setting `upgradeDefault`** (assembler, generic): the value an app whose previous lock lists the brick but not the
  setting gets instead of `default`; it stays recorded in the lock. The upgrade review names the default new apps get.
- **`pnpm auth:cpu-bench`** (`scripts/measure-auth-cpu.ts`): the CPU of each sign-in path in workerd, outbound calls
  mocked. Passwordless paths estimate at 3 to 5 ms; a password sign-in about 170 ms.
- **The live reference drill signs in by emailed code** (read from the outbox with the access key) and checks that a
  password sign-up and a password reset are refused; the upgrade, rollback, eject and core-auth preview drills sign up by
  code too. `--auth-profile-check` adds a live tail of the preview Worker (Cloudflare's tail API on the run's own Worker;
  the token needs Workers Tail Read), opened before the auth traffic and the page-change redeploy, whose events must
  show no `exceededCpu` / 1102 on `/api/auth/*`.

Not in this story: passkeys (`@better-auth/passkey`), and reading the account's plan on deploy.

### Story 6.7: release notes and evidence per release

Added:

- **`pnpm release:prepare`** (`scripts/release-prepare.ts`, `scripts/lib/release-notes.ts`), run on a clean `main`
  before `pnpm release`. It moves the Unreleased content of this file into a new `## [0.x.y] - date` section, leaves a
  fresh Unreleased, and adds a "Bricks" subsection: each brick whose version changed since the previous release, quoting
  the brick's own CHANGELOG for the versions it gained (parsed with `parseChangelog`, as `catalog:build` parses them). It
  regenerates the README's "What works today" section, whose staleness reference is the newest release here. It writes
  `releases/v0.x.y.evidence.json`: the verdicts and inputsHash, the live evidence index of
  `evidence/deployed/integrity.json` (file, sha256, `commandStartedAt`, label), and the `release:check` result at
  preparation time, with stale and unlabelled runs listed. It commits nothing, and `--dry-run` writes nothing.
- **`pnpm release`** commits the catalog snapshot together with those prepared files. It refuses when the version was
  not prepared; when its prepared files are stale (HEAD moved, the evidence or README changed, the evidence snapshot
  was edited, or its date differs from the CHANGELOG section's); when the snapshot records live-evidence integrity
  errors or no verdicts; and when the tree has any other change. A failed `release:check` result is printed as a loud
  warning, not refused. The live upgrade drill prepares each release in its clone before cutting it. "Cutting a release"
  in CONTRIBUTING.md has the steps. Nothing is pushed or published.

Changed:

- **`release:check` uses the README's staleness rule.** A live run is stale for a release when it started before the
  release's day (`isStale`), and the release is the newest one in CHANGELOG.md at `--ref`. Before, the cut-off was the
  release commit's time, so a run from the release day itself counted as current in the README but failed
  release:check. `commitDateOf` is removed.

### Story 6.6: an ejected app goes live and keeps its data

Added:

- **The database hand-over.** Every ejected folder ships `scripts/adopt-database.mjs` (`npm run adopt-database --
  --remote`). It records the migrations a Tangebricks deploy ran (`_projectx_migrations`) in wrangler's own table
  (`d1_migrations`), so `wrangler d1 migrations apply` sees them as applied and runs nothing twice. It matches each
  migration without its counter, refuses with nothing written when a migration that ran is missing from `migrations/`
  or its sha256 differs from the file, writes only rows that are not there yet (a second run writes nothing), and has
  `--dry-run` and `--check`. Its source is `packages/cli/src/adopt-database.ts`, shipped with the types removed.
- **A deploy workflow** in every ejected folder, `.github/workflows/deploy.yml`: `npm ci`, type-check, build, stop on an
  unset `database_id` or a due hand-over, `wrangler d1 migrations apply`, `wrangler deploy`, with `CLOUDFLARE_API_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID` repository secrets that only the wrangler steps see. Checked offline (YAML and steps).
- **Eject from a Studio export**: `projectx eject <export.json>` ejects the blueprint Studio assembles and deploys.
- **The live eject drill**, `scripts/live-studio-deploy.ts --blueprint reference-ai-saas --eject-check`: deploy through
  Studio, write data, export and eject, hand over the same D1, deploy the ejected Worker with wrangler, check it, tear
  down. Wrangler reaches Cloudflare only through a local proxy into the run's guard (`scripts/lib/wrangler-proxy.ts`),
  with a one-run proxy token instead of the API token. Not run yet; its evidence will be
  `evidence/deployed/studio-eject-drill-result.json`.
- `pnpm eject:check` also checks the landing page and runs the hand-over with the folder's own wrangler on a local D1
  migrated the Tangebricks way.

Changed:

- Ejected apps serve their `public/` files themselves (`src/ejected-assets.ts`, wired in as the not-found handler) with
  the security headers the deploy wrapper added. Before, an ejected app with a landing page answered 404 on `/`.
- `.dev.vars.example` lists `POC_ACCESS_KEY` as an optional secret with what reads it (no gate stands in front of an
  ejected app); the README says which settings a Tangebricks deploy set by itself, that workflows do not run, and how
  to take a newer release (eject again and compare).
- Eject refuses a brick that runs isolated (`isolation: "dispatch"`), by name: it is a Worker of its own that eject does
  not write.
- The live runs' write guard accepts wrangler's spelling of a D1 binding (`id` as well as `database_id`); every id
  present must be one of the run's own databases. The fake Cloudflare accepts both too.
- `docs/eject.md` is the full Eject page.

Review fixes:

- An app with a landing page and no cron or queue (its entry ends `export default app;`) ejects again: the asset
  handler is wired in right after `const app = new Hono();`, which works for both entry shapes.
- The hand-over ships as a command (`scripts/adopt-database.mjs`) that calls `main` unconditionally, plus its code
  (`scripts/adopt-database.lib.mjs`). Before, a "was I run directly" check could make it exit 0 having done nothing
  when run through a symlink, junction or substituted drive.
- With `--remote` the hand-over prints the database id and checks with `wrangler d1 list` that `database_id` is the
  database `database_name` names; it refuses otherwise (`--force-database` overrides). It also refuses, in the
  hand-over and in `--check`, a migration file renumbered after wrangler recorded it under its old name, and says how
  to fix it.
- The deploy workflow: actions pinned to release commits (version in a comment); the job runs only on `main` (a run
  started by hand elsewhere deploys nothing); `npm ci --ignore-scripts` (`pnpm eject:check` and the drill install the
  same way, so wrangler, workerd and esbuild are proven to work without install scripts); the hand-over check names the
  database it migrates (`--database <binding>`); comments and README say migrations apply before the deploy and must
  only add. With `--no-lockfile` it installs with `npm install` and no npm cache; with `--allow-stub-identity` it only
  fails, saying why.
- The eject drill's child processes (npm, wrangler, the hand-over) get only an allowlisted environment (PATH, HOME,
  USERPROFILE, SystemRoot, TEMP, TMP, APPDATA, LOCALAPPDATA, plus the proxy's settings).

### Story 6.15: the packages are renamed to `@tangebricks/*`

Changed:

- **Every workspace package and brick is renamed from `@poc/<name>` to `@tangebricks/<name>`** (the `@poc` scope on npm
  belongs to someone else; the owner holds `@tangebricks`). Imports, dependencies, the assembler's emitted code, its
  emitted `package.json` and "Assembled by" headers, the catalog, the bundler's aliases, eject, the lint and import
  rules, the docs and the tests use the new names. Nothing is published to npm.
- Brick sources changed (package names only) without version bumps. The next release's snapshots will show those
  bricks with `sourceChanged` at the same version.
- Ejected apps: the README now says the `@tangebricks/*` packages are installed from `vendor/` (`file:`), not from npm.
- Unchanged: env, secret and binding names (`POC_ACCESS_KEY`, the `x-poc-key` header, `PX_*`, ...), the `poc:*`
  scripts, the `/poc/*` routes and the `projectx` bin.

Migration note (the only places the old names are still read):

- A project assembled before the rename has files that start with `// Assembled by @poc/assembler` or
  `// Emitted by @poc/assembler`. An upgrade still classifies them as generated (`classifyAssembledFile`).
- The bundler resolves every `@poc/<name>` import, from any importer and with or without `brickSourceRoot`, as the
  `@tangebricks/<name>` import it was renamed to. So a stored build assembled before the rename (promoted, rolled back
  to or served from a cached revision) is still bundled and deployed, and so is a release source tree cut before it
  (story 6.1).
- A brick manifest written before the rename names its `$import` module `@poc/...`. The manifest schema (and so
  `build-catalog`) and the assembler read it as `@tangebricks/...` (`normalizeImportSpecifier`); any other value is
  checked as before.
- H12's "no glue code" check compares the files it scans with the hashes the live run took. A scanned file that differs
  only by the rename (every `@tangebricks/` back to `@poc/` gives the recorded hash exactly) still matches; any other
  edit leaves the check unreported. This shim goes when story 6.16 re-records H12 live.
- Code outside this repository that imports `@poc/*` (a vendored tarball, an ejected app) keeps working with the copies
  it has. It switches names when it next takes packages from a commit with the rename.

### Story 6.5: `projectx eject`

Added:

- **`pnpm projectx eject <blueprint-or-preset> --out <dir>`** (new package `@poc/cli`, bin `projectx`) writes an app as a
  self-contained folder that builds and deploys with plain `npm` and `wrangler`, with nothing from this repository.
  - It vendors only the first-party packages the app's code reaches, file by file, into `vendor/<package>/`, with their
    licences. Each `workspace:*` dependency becomes `file:./vendor/<package>`. Third-party packages are pinned to the
    lockfile's exact versions. `wrangler`, `typescript` and `@cloudflare/workers-types` are pinned dev dependencies.
    Eject writes a `package-lock.json` with `npm install --package-lock-only --ignore-scripts`; `--no-lockfile` skips it.
  - Generated headers now read "Ejected from Tangebricks <catalog version> on <date>. This code is yours to edit."
    `project.json` is kept and marked `ejected`.
  - It also writes:
    - a README, with a warning that the `@poc` npm scope belongs to someone else;
    - `LICENSE`/`NOTICE` for the vendored code (the app itself is not stamped with a licence);
    - `tsconfig.json` and a `.gitignore`;
    - `.dev.vars.example`, with empty secret placeholders and every other setting the code reads.
  - **Readiness after plain wrangler.** The ejected `wrangler.jsonc` names `migrations_table: d1_migrations`. The ejected
    `/readyz` accepts migrations recorded there as well as those a Tangebricks deploy recorded. What the assembler emits
    for Tangebricks deploys is unchanged.
  - **Safe `--force`.** The marker records every written file's sha256. `--force` refuses a folder with `.git`, an invalid
    marker, or any file that is unknown or changed, and lists them; only then does it remove eject's own files.
    `--out` inside the repository is refused, and relative paths are read from the user's folder (`INIT_CWD`).
  - It refuses the `stub` identity unless `--allow-stub-identity` is passed. Bricks that reach `@poc/assembler` at run
    time are refused by name with the import chain: webhook-gateway, integration-connections and identity-federation.
  - Its self-check fails on any `workspace:` dependency, any path out of the folder, any `@poc/*` import not resolved
    from `vendor/`, and the repository's or home folder's path in any spelling.
  - SQL migrations are kept byte for byte, so they match what ran on a database a Tangebricks deploy migrated.
  - See [docs/eject.md](docs/eject.md).
- **CI job `eject`** (`pnpm eject:check`, required through `cp0`). It ejects the reference app to a folder outside the
  checkout and installs it with `npm ci`. It builds with `npx wrangler deploy --dry-run --outdir dist`, applies the
  migrations with `wrangler d1 migrations apply --local`, and checks that `/readyz` answers 503 before them and 200 after.
  It fails if any installed (at any depth) or bundled file resolves into the repository, or if `npm run typecheck` fails.

Changed:

- `@poc/sdk` declares `hono` as a peer dependency (`^4`); it imports hono's types.
- The assembled `src/index.ts` types the scheduled and queue handlers' `env.DB` as `D1Like` (it was `unknown`), so the
  generated code type-checks against the Workers types. Three spots in `@poc/sdk` now type-check against them too:
  `TextDecoder` options, a timer that may be unset, and associated data copied into a fresh `ArrayBuffer`. Behaviour is
  unchanged.

### Story 6.4: honest rollback

Changed:

- **A rollback restores the code and keeps the data by default.** The previous Worker build goes back, and no migration
  runs. The rollback plan (`dryRun`) carries `rollback`: `kind: "code"`, `dataKept: true`, and a note that older code runs
  on the current schema, which only grew. If a migration since the target is not purely additive, the code-only rollback
  is refused with 422 `ROLLBACK_NEEDS_DATA_RESTORE`. Not purely additive means a drop, a rewrite, a rebuilt table, a
  `NOT NULL` column with no default, or SQL that is not on record. The answer names each such migration and why.
  `reviewRollbackSchema` and `describeDataRestoreWindow` are in `@poc/deploy`.
- **The data restore is opt-in and says what it loses.** `restoreData` goes back to the D1 Time Travel bookmark taken
  before the migrations of the deployment being undone. The plan states the loss window: "Restoring data loses every write
  made since 14:02 UTC on 2026-11-30 (about 37 minutes ago)."
  - The owner confirms by typing the environment's name (`confirmDataLoss`). Without it the answer is 422
    `DATA_RESTORE_CONFIRMATION_REQUIRED`.
  - An agent needs the owner's approval. The approval states the loss window and binds the bookmark.
  - A missing bookmark is 409 `NO_RESTORE_POINT`. One past Time Travel's retention (30 days on Workers Paid, 7 on Free,
    with a warning past 7) is 409 `RESTORE_POINT_EXPIRED`. Each says why and offers the code-only rollback.
- **Studio's rollback dialog** shows the code rollback (data kept, or refused with the reason), then the data restore as a
  separate checkbox with its loss window and a typed confirmation. The pending approval shows an agent's data restore and
  its loss window.
- **MCP.** `deploy_plan` with `rollbackTo` reviews a rollback. `deploy_apply` with `rollbackTo` runs it: code only, or
  with `restoreData`, which waits for the owner's approval. Both return the same review as Studio.
- **Recorded migrations.** A code rollback now leaves the newer migrations on record for the environment, as the database
  still has them. Before, it recorded the target's migrations.

Review fixes:

- **Additive is an allowlist.** A migration counts as additive only when every statement is one of: a new `CREATE TABLE`;
  a non-unique `CREATE INDEX`; an `ADD COLUMN` that is nullable or has a default, with no `CHECK` or `REFERENCES`; or a
  plain `INSERT INTO` a table the same migration created. Anything else is "statement not recognised as additive".
- **A target the database is behind is refused.** Rolling back to a deployment whose migrations the database no longer
  has (for example after a data restore) gives 422 `ROLLBACK_TARGET_NEEDS_MIGRATIONS`. Deploy it forward instead.
- **Restores are checked before and after.**
  - Before any code changes, Studio asks Cloudflare for the bookmark at the restore point's time. A refusal gives 409
    `RESTORE_POINT_UNVERIFIED` and nothing changes.
  - A failed restore is checked against the database's own migrations:
    - if it actually happened (only the answer was lost), it is recorded as restored;
    - if it did not happen and the code-only rollback was refused, the code it replaced is uploaded again;
    - if the database cannot be read, the environment is marked unknown and deploys are refused (409
      `ENVIRONMENT_STATE_UNKNOWN`) until a rollback review reconciles it.
- **Restore point checks.** A restore point of another database (the environment's database was recreated) gives
  `NO_RESTORE_POINT`. The 30-day retention limit keeps a one-hour margin, and the retention warning appears in the
  approval too.
- **Who can review.** A rollback review (dry run) is allowed for any MCP token scope, `read` included.
- **MCP lists.** The MCP lists are capped and appear only once.
- **Studio.** The dialog and the approval work out "how long ago" when they are shown, and show a readable UTC time.
  - The disabled confirm button says why.
  - Ticking the data restore moves focus to the confirmation field.
  - The approval's data restore box is a labelled group.
- **The live drill** now does a forward deploy after the code rollback and again after the restore. After the restore it
  also tries a rollback back to B, which must be refused. The Time Travel exception in the write guard covers only the
  data-restore phase and the production database.

Removed:

- **Generated "down" SQL.** `computeRollbackPlan` no longer builds `DROP TABLE` / `DROP COLUMN` statements or placeholder
  undo SQL from the migrations, and returns no `downgradeMigrations`. A rollback never runs generated SQL, so it no longer
  asks for `confirmDestructive`; the field is accepted and ignored.

Added:

- **The live rollback drill** (`scripts/live-studio-deploy.ts --blueprint reference-ai-saas --rollback-check`). B adds one
  additive migration, a fixture patch cut in the drill's clone only. The drill proves that a code rollback keeps both rows
  and the newer column, and that the confirmed data restore takes the row written after the bookmark away. Only this drill
  may send a Time Travel restore, and only for its own database. See `docs/live-deploy.md`.

### Story 6.3: the upgrade review

Added:

- **Release notes from the bricks.** `pnpm catalog:build` reads each brick's `CHANGELOG.md` (`## <x.y.z>` sections
  only: `Unreleased` and prerelease headings are left out; newest first, each version cut to 2,000 characters) into
  `catalog.json` and into `packages/assembler/changelogs.generated.ts`, which only Studio's API imports. They are kept out
  of `catalog.generated.ts`, which the MCP Worker bundles, and out of the catalogVersion hash, so fixing a changelog typo
  is not a new catalog release.
- **The review on the API.** `GET .../environments/:env/upgrades` (the next new revision; `?acknowledgeUpgrades=` marks
  given acknowledgements) and the plan's `upgrades` (exactly the build that plan deploys, a cached or promoted one too)
  carry `review`: per brick whose version moves from the upgrade baseline (the deployed lock plus high-water marks), its
  version change and kind with the acknowledgement a major needs (and whether it was given), the changelog excerpt for the
  versions after `from` up to `to` (null notes when the changelog has no section), the migrations it adds that have not
  run in the environment (by the planner's rule, keyed without the counter; a destructive one flagged with the deploy
  plan's own analysis over everything applied, and still blocked until confirmed), and the settings that are added,
  removed, changed, change their default, need a value or hold a value the new version refuses (`settingsUnknown` when
  Studio's catalog does not serve the version). `buildUpgradeReview` in `@poc/assembler`, reusing `checkSettingsUpgrade`.
  GET upgrades reads the environment's build history only when a brick was re-added, and then only each build's
  `project.json`, for its latest 500 deployments, cached per build.
- **Studio.** The upgrade badge opens a "Review upgrade" dialog that names the environment it reviewed and continues to
  that environment's deploy plan; the deploy plan offers the review (of the next new revision until its plan loads, then
  of the plan's own build) next to the story 6.2 acknowledgement panel, and shows given acknowledgements. The dialog keeps
  focus inside and closes on its own Escape. Release notes are the changelog's markdown, shown as text, never as HTML.
- **MCP.** `deploy_plan` returns the same review in a compact form (`upgrades.review`; on an `UPGRADE_MAJOR_REQUIRES_ACK`,
  `UPGRADE_REFUSED` or `BRICK_DOWNGRADE_REFUSED` refusal, `upgradeReview`, with the agent's acknowledgements), bounded:
  the newest 3 versions per brick, notes cut to 280 characters, at most 4,000 characters in all with a "more" marker.

Fixed:

- **Renumbered migrations no longer run twice.** The assembler numbers an app's migrations with one counter across all
  bricks, so a brick that adds a migration renumbers every later one. Studio's BYOC plan and apply, the sandbox plan and
  apply, `computeDeployPlan`, the rollback plan, drift, the sandbox dispatcher, the mock control plane and Studio's own
  applied-migrations record matched applied migrations by full file name: a renumbered `ALTER TABLE ... ADD COLUMN` ran
  again, failed, and left D1 half-migrated. They now decide by `migrationKey` (the name without its counter) on both
  sides, so existing ledgers with full names still match (`AppliedMigrationSet`, `packages/deploy/src/migration-key.ts`),
  as the provisioner already did. The mock D1 now fails a migration that already ran under another counter, as D1 would.

### Story 6.2: major-upgrade acknowledgement in Studio and MCP

Added:

- **Acknowledging a major in Studio.** When a plan, deploy, promotion or rollback is refused with
  `UPGRADE_MAJOR_REQUIRES_ACK`, the deploy plan and rollback dialogs list each brick as `<brick>: <from> → <to> (major)`
  with a reminder to read its release notes, one checkbox per brick and a confirm that sends the refused action again with
  `acknowledgeUpgrades`. An acknowledgement covers its own brick only: an unchecked brick stays refused. Before this, the
  refusal was a dead end in the UI.
- **The owner sees what an agent acknowledges.** An agent's deploy, promotion or rollback that carries acknowledgements
  records them in its approval as `acknowledgedMajors` (each with its brick, from and to), the pending-approvals bar
  shows them in their own block, and the `APPROVAL_REQUIRED` message names them. They were already bound into the
  approval's fingerprint (story 6.1): a retry with other acknowledgements is `APPROVAL_STALE`.
- **MCP.** `deploy_plan` and `deploy_apply` say how to pass `acknowledgeUpgrades`. A refusal answers
  `requiresAcknowledgement` and an `UPGRADE_MAJOR_REQUIRES_ACK` issue whose fix names the acknowledgements and the owner's
  approval, instead of the generic "validate the blueprint" hint.

### Story 6.1: tracer, two releases, one upgrade, one rollback

Added:

- **`pnpm release`.** Cuts a local release: `releases/v0.x.y.json` (each brick's id, version and source hash, and the
  catalogVersion), a signed-off commit of it and a local tag `v0.x.y`. It never pushes and never publishes.
- **Upgrade available.** `GET /api/projects/:project/environments/:env/upgrades` compares the environment's deployed lock
  with Studio's catalog (per brick from, to, and patch, minor or major). The plan answer carries it as `upgrades`, MCP's
  `deploy_plan` shows it, and the Studio top bar shows "Upgrade available".
- **Upgrade refusals.** Studio's plan, deploy and promote (and MCP's deploy tools) pass the deployed lock as
  `previousLock`: a major nobody acknowledged is refused with `UPGRADE_MAJOR_REQUIRES_ACK`, a downgrade with
  `BRICK_DOWNGRADE_REFUSED`, before anything is built or written. `acknowledgeUpgrades: ["<brick>@<major>"]` acknowledges
  a major. A first deploy is unchanged. Before this, a Studio redeploy could move a brick across a major silently.
- **`diffAssembledProjects`** in `@poc/assembler`: an upgrade's diff may touch only the lock and generated files.
- **Stored builds keep their code.** A promotion, rollback or cached build is bundled again only when the bundler resolves
  exactly the brick versions of its lock (`BUILD_SOURCE_MISMATCH` otherwise). An unreadable deployed lock refuses the
  deploy (`DEPLOYED_LOCK_UNREADABLE`); a brick removed and added back is checked against the highest version the
  environment ran; majors are acknowledged brick by brick in the shared planner. A rollback must target its own
  environment (`ROLLBACK_TARGET_OTHER_ENVIRONMENT`), and one that moves a brick forward across a major needs the
  acknowledgement. `pnpm release` refuses branches other than `main` (unless `--allow-branch`) and never leaves a
  half-cut release.
- **Secrets before the smoke check.** Studio puts a Worker's access key last, and again after any other changed secret, so
  its keyed smoke check proves every secret of the deploy is on the serving version (a promotion could otherwise answer
  500 on a sign-up made right after it, before `BETTER_AUTH_SECRET` reached the serving version). The upgrade drill
  records a failing answer's status, `cf-ray` and body (redacted) in its stop reason.
- **`--upgrade-check`** for `scripts/live-studio-deploy.ts --blueprint reference-ai-saas`: the live drill (releases A and B
  cut in a temporary clone, an upgrade proposed by an agent, accepted, previewed and promoted, a simulated major refused,
  a rollback to A with the data intact). `bundleWorker` takes `brickSourceRoot` to bundle a build with its own release's
  brick sources, and `createStudioApiApp` takes the `catalog` it serves.

### Story 3.11: refactor sweep (Phase 2a deferrals)

Fixed:

- **Local test runs no longer change tracked files.** The clean-tree test reset `evidence/` with `git checkout` after
  each test (discarding uncommitted evidence) and staged a marker file in the real index; it now compares `evidence/`
  byte for byte and proves the dirty-tree refusal in a throwaway git repository. Tests that seed files into the tree or
  run whole-repo gates (knip, dependency-cruiser, oxlint, lefthook, evidence stamp, proof-check tamper, the clean-tree
  and verify-run tests) run in a `node-serial` vitest project: one file at a time, after every other project
  (`vitest.node-serial.config.ts`). `pnpm mcp:budget` (in `ci:gates`) and `pnpm catalog:tiers` (`ci:tiers`) only check
  unless asked to write: `--write` updates `evidence/`, and `evidence:refresh` still writes through `POC_EVIDENCE_DIR`.
  `catalog:tiers` now derives tiers from the evidence its own test run measured, not from the previous committed file.
- **Catalog and tier evidence agree.** llm-gateway's test evidence derived production (conformance kit, 48 assertions),
  so Studio's badge said Production for a brick that is not: two of its mutating routes (`POST /ai/generate`,
  `POST /ai/templates`) check no permission, which story 3.4's gate refuses in a production brick. The tier derivation
  in `pnpm catalog:tiers` now applies that rule (blocker `ROUTE_PERMISSIONS_UNCHECKED`, or `ROUTE_PERMISSIONS_INVALID`
  for the gate's other problems), so llm-gateway derives beta, as declared. `catalog:tiers` fails when the committed
  tiers differ from what it derives (a warning only while the evidence is stale); `evidence:stale` also reports tier
  drift and dirty committed evidence; `evidence:refresh` rebuilds the catalog and the refresh workflow commits it; and
  in CI `evidence:check` refuses committed evidence stamped from a dirty tree. A manifest may no longer set a host
  option (`gateway`, `clientVerifyCredits` and the like) as a route option. `evidence/brick-tiers.json` and the catalog are regenerated from the current files; no build depends on
  an older tiers file any more.
- **Data Browser reload race.** The rows load keys on the active table's name, so a catalog reload no longer starts a
  second rows load; a load with nothing to show invalidates any still in flight. The test waits until the view is quiet.
- **Accessibility.** The axe audit covers the public page files section of a review (an added, a changed and a removed
  file).
- **Versions.** checkout-gateway 1.2.0 and credit-wallet 2.0.0 release the story 3.7 entries.
- **credit-wallet 2.0.0 (breaking):** a host-passed `gateway` is credited only by the verified webhook unless the host
  opts in with `clientVerifyCredits: true`. See `bricks/credit-wallet/CHANGELOG.md` for the required host change.

Re-deferred, with reasons:

- **Live sign-up 500 (seen once in 3.8).** core-auth hashes with Better Auth's scrypt (N=16384, r=16, p=1, 64-byte key;
  about 32 MiB and tens of milliseconds of CPU per sign-up or sign-in, through workerd's native `node:crypto`). That can
  exceed the Workers Free plan's 10 ms CPU limit, which is enforced loosely, so an occasional failure fits. The stored
  hash does not record its parameters, so lowering them would lock out every existing password; a safe change needs a
  versioned hash format with rehash-on-login. Not reproduced in about eight live runs since; the next live run should
  record the Worker's outcome (`exceededCpu`) if it recurs.
- **A free-plan cap for llm-gateway (`unpaidDailyCallCap`).** The wallet capability llm-gateway receives
  (`balanceMilli`, `debit`, `refund`, `settled`) cannot tell whether a workspace was ever paid for: `settled` needs an
  exact key, and paid credits sit under per-order keys. It needs a new capability method and a definition of "paid"
  (plan upgrade, top-up, test mode), so it becomes a new story.
- **Brick routes as MCP tools (3.8).** Needs per-route manifest declarations; a new story.
- **Anthropic provider for llm-gateway (3.5).** Deferred by owner decision.
- **Stripe live test-mode check (3.6).** An optional owner step.
- **Recommended follow-up reviews (3.1, 3.2, 3.3, 3.4, 3.8, 3.9).** Moved to the release review before the epic 4
  launch.

## [0.3.0] - 2026-11-24

Phase 0 (trust fixes) is complete. The exit check is recorded in [docs/phase-0-exit.md](docs/phase-0-exit.md).

- 0.2: Apache-2.0 licence, SECURITY.md and secret and dependency scanners.
- 0.3: Threat model and a security sweep of the code the audit had not read.
- 0.4: Every brick uses the verified workspace, never one supplied by the caller.
- 0.5: Cross-tenant attack suite that attacks real sub-routes, with a known-failures registry.
- 0.6: Every admin and mutating route is authorised.
- 0.7: Workspace-scoped unique keys and a tenant lint that parses WHERE clauses.
- 0.8: No fallback secrets in source; SSRF guards on user-supplied URLs.
- 0.9: No fabricated success; the checkout "complete" bypass is removed.
- 0.11: Unsafe and stub bricks are quarantined and hidden from the default catalog.
- 0.15: Per-project scoped MCP tokens replace the shared bearer.
- 0.16: Every studio-api query is scoped to its organisation and project.
- 0.17: Generated apps' entity tables live outside the Studio database.
- 0.18: `poc_graphs` is workspace-scoped; no shared-key graph writes.
- 0.12: Honest README with an evidence-generated "What works today" section, live-evidence integrity record and check, `release:check`, and this changelog.
- 0.14: Hardened auth sessions: secure cookies, hashed session tokens, stricter JWT checks, CSRF, CORS and WebSocket origin checks.
- 0.1: CI green on GitHub Actions and required on `main` (branch protection, admins included).
- 0.22: CI split into parallel jobs behind one required `cp0` check; about 3.5 minutes instead of about 28.
- 0.19: rbac-policy blocks grant escalation: no granting beyond your own permissions, no self-assignment, members only.
- 0.20: cron-alarms starts only Workflow bindings listed in `CRON_WORKFLOW_TARGETS`.
- 0.21: Rate limiting on login, signup, password reset, wallet, checkout and inbound webhooks; cron catch-up capped at 10 per tick.

Public repository:

- The project is public as `tangebricks/tangebricks`, starting from a single import commit of the private proof-of-concept repository. Earlier commits, tags and pull request numbers refer to that private history.
- Frozen evidence that cites private commits is listed in `scripts/pre-public-commits.json`; `evidence:check` accepts those SHAs only for the files listed.
- Retired `docs:stats` and its frozen 2026-10 stats line in the README; the generated "What works today" section replaces it.
- Retired the central task file and the internal planning notes; `stories:gate` skips the task file when it is absent.

## [0.1.0] - 2026-11-21

- Proof of concept merged to `main` in the private pre-public repository (story 0.1): the hypothesis register, its evidence and `PROOF.md`, the bricks, assembler, runtime, deploy tooling, MCP endpoint and studio, with a green CI gate.

[Unreleased]: https://github.com/tangebricks/tangebricks/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/tangebricks/tangebricks/releases/tag/v0.3.0
