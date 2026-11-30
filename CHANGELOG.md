# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) once it reaches 1.0.

## [Unreleased]

### Story 6.3: the upgrade review

Added:

- **Release notes in the catalog.** `pnpm catalog:build` reads each brick's `CHANGELOG.md` into the catalog as
  `changelog` (`{ "<x.y.z>": "<title and notes>" }`, newest first, each version cut to 2,000 characters; `Unreleased`
  sections are left out). The catalogVersion changes with it.
- **The review on the API.** `GET .../environments/:env/upgrades` and the plan's `upgrades` carry `review`: per brick
  whose version moves from the upgrade baseline (the deployed lock plus high-water marks) to the next build, its version
  change and kind with the acknowledgement a major needs (and whether it was given), the changelog excerpt for the
  versions after `from` up to `to` (null notes when the changelog has no section), the migrations it adds by name (a
  destructive one flagged with the deploy plan's own analysis, and still blocked until confirmed), and the settings that
  are added, removed, change their default or need a value (`buildUpgradeReview` in `@poc/assembler`, reusing
  `checkSettingsUpgrade`).
- **Studio.** The upgrade badge opens a "Review upgrade" dialog that continues to the deploy plan (preview first, then
  promote); the deploy plan offers the review of the selected environment before deploying, next to the story 6.2
  acknowledgement panel, and shows given acknowledgements. Release notes are shown as plain text, never as HTML.
- **MCP.** `deploy_plan` returns the same review in a compact form (`upgrades.review`; on an `UPGRADE_MAJOR_REQUIRES_ACK`
  refusal, `upgradeReview`), with each version's notes cut to 280 characters.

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
