# G1 private beta gate

Phase 1 (real proof) closes with release `v0.5.0`, the private beta. This page records the G1 check: what was run, on which commit, and what each check returned. Checked 2026-12-03 on `main` at `70e80108` (the merge of story 1.39). CI and Security are green on that commit.

## Checks

| Check | Result |
|---|---|
| `pnpm proof:check` | pass: offline hypotheses re-measured, inputsHash verified, PROOF.md matches, live evidence matches `integrity.json` |
| `pnpm evidence:check` | pass: 17 evidence files have valid provenance |
| `pnpm readme:check`, `pnpm release:check --ref HEAD` | pass: every live run older than 0.4.0 is labelled stale in the README |
| `pnpm lint:tenant` | 0 violations across 43 bricks (193 files) |
| `pnpm lint:workspace-id` | no client workspace-id reads in 193 brick source files |
| `pnpm lint:route-permissions` | 159 mutating routes; every route of the 11 production bricks checks a permission or is exempt with a reason |
| Attack suites (`packages/assembler/test/*attack*.test.ts`, `cross-tenant.fuzz.test.ts`, `apps/studio-api/test/control-plane-attack.test.ts`, `packages/sdk/test/scoped-attacks.test.ts`) | 13 files, 59 tests passed; both known-failure registries hold 0 entries |
| Branch protection on `main` | required checks `cp0`, `gitleaks`, `osv-scanner`, `licenses`; admins included; force-push off |

## G1 items

| ID | Item | Verdict | Shown by |
|---|---|---|---|
| S1 | Threat model | done | [docs/threat-model.md](threat-model.md) |
| S2 | Workspace only from a verified session | done | attack suites; `lint:workspace-id` |
| S3 | Workspace-scoped unique keys and id reads | done | `lint:tenant`; id-guess cases in the cross-tenant fuzz |
| S4 | Role checks on admin and mutating routes | done | `lint:route-permissions`; route-permission and RBAC attack tests |
| S5 | Control-plane isolation | done | `control-plane-attack.test.ts` |
| S6 | Auth hardening (G1 part; MFA is G2) | done | `apps/studio-api/test/session-hardening.test.ts`; core-auth and oidc-verify suites |
| S7 | No fallback secrets; boot fails without keys | done | `test/missing-secrets.test.ts` |
| S8 | Cloudflare tokens verified and revocable | done | `evidence/deployed/studio-deploy-result.json` (live) |
| S9 | SSRF guard on user URLs | done | egress-guard, http-request SSRF and cron-target tests |
| D1 | Time Travel bookmark before migrations | done | `evidence/deployed/studio-rollback-drill-result.json` (live) |
| D2 | Timed restore drill on a real account (once) | done | `evidence/deployed/restore-drill-result.json` (live) |
| R1 | Real executors and a verified workspace in deployed workflows | done | `studio-deploy-result.json`: a signed run debits the wallet; no or bad workspace is refused |
| R2 | No fake success | done | MCP `NO_TARGET` tests; no fabricated 200 from `core.http_request` |
| R3 | Workspace-scoped idempotency on money and external calls | done | wallet H5 tests, workspace-scoped keys, deploy idempotency key |
| O1 | Workspace-keyed logs and metrics | done | telemetry suite |
| E1 | Required CI gates on `main`; CI green | done | branch protection; green runs on `70e80108` |
| E2 | Work merged to `main` often; one branch per story | done | one pull request per story, merged daily |
| E3 | Preview and production on a live account | done | `studio-deploy-result.json` |
| E7 | Changelog, regular releases, honest README | done | `CHANGELOG.md`; `readme:check` |
| E8 | Evidence integrity | done, one half stale | edits are detected (`proof:check`, `evidence:check`). Re-run live on 2026-12-03 after v0.5.0: H5 (hosted D1), H10, H11, H12 and the Studio deploy (S8, R1, E3) are current. H9's deployed MCP Worker half stays labelled stale: since proposals by default (AD-V8) the standalone MCP Worker has no reviewer surface to accept the wallet brick, so its measurement cannot run (a deferred item) |
| M3 | Checkout "complete" bypass removed (G1 part) | done | `bricks/checkout-gateway/test`: forged webhook refused, duplicate issues no invoice |
| L1 | Licence and DCO | done | `LICENSE`, `NOTICE`, `CONTRIBUTING.md`, DCO workflow |
| L3 | Beta terms | moved to the product track | the README states the as-is, test-mode-only terms |
| U1 | Issues, Discussions, links in the README | done | Discussions on; issue forms; [README: Beta terms and support](../README.md#beta-terms-and-support) |

## Real-app proof

The owner's own production app has run its audit log and rate limiting on bricks since 2026-11-27, with no rise in errors over the week check.

## Kill or pivot

- **Rule 1 (the agent builds the briefs end to end):** after iteration 4 failed, the owner fixed the pass mark at 75% of applicable lines before the next runs. Iteration 6 passes in both start modes on all five briefs, and the brief that asks for agent access scores 10 of 12 lines as written. See [docs/benchmark.md](benchmark.md). **Not triggered.**
- **Rule 2 (3 of 5 developers would try it):** read out after the first beta conversations. Deferred to after the beta opens.
