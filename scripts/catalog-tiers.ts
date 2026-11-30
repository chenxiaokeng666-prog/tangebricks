import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IntegrationManifestSchema, ManifestSchema } from "../packages/assembler/src/schemas.ts";
import type { BrickMaturity } from "../packages/assembler/src/schemas.ts";
import { checkAllBricks, checkIntegrationConformance, formatViolationLine, loadTierEvidenceMap } from "./check-manifests.ts";
import { deriveTier, loadTierPolicy } from "./lib/derive-tier.ts";
import { checkBrick } from "./lib/route-permissions-core.ts";
import { collectBricks } from "./lint-route-permissions.ts";
import { gateEvidenceDir, getGitSha, stampEvidence, writeEvidence } from "./lib/evidence-stamp.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface BrickTierEvidence {
  gitSha: string;
  runAt: string;
  assertionCount: number;
  liveVerifiedAt?: string | null;
  fidelity?: any | null;
}

export interface BrickTierRow {
  id: string;
  tier: BrickMaturity;
  declaredTier: BrickMaturity;
  derivedTier: BrickMaturity;
  blockers: string[];
  reason: string | null;
  behaviourTest: string | null;
  evidence: BrickTierEvidence;
}

export interface BrickTiersReport {
  generatedBy: string;
  counts: {
    total: number;
    production: number;
    beta: number;
    experimental: number;
  };
  presets: Record<string, string[]>;
  bricks: BrickTierRow[];
  integrations?: BrickTierRow[];
}

export function loadIntegrationTiers(rootDir = ROOT): BrickTierRow[] {
  const integrationsDir = join(rootDir, "integrations");
  if (!existsSync(integrationsDir)) return [];
  const apps = readdirSync(integrationsDir)
    .filter((name) => {
      const full = join(integrationsDir, name);
      return statSync(full).isDirectory() && existsSync(join(full, "integration.json"));
    })
    .sort();

  const tierEvidenceMap = loadTierEvidenceMap(rootDir);
  const policy = loadTierPolicy(existsSync(join(rootDir, "scripts", "tier-policy.json")) ? join(rootDir, "scripts", "tier-policy.json") : undefined);
  const headSha = getGitSha(rootDir);
  const now = new Date().toISOString();

  const evidenceDir = process.env.POC_EVIDENCE_DIR
    ? resolve(process.env.POC_EVIDENCE_DIR)
    : // Committed evidence unless a run directory is named explicitly (evidence:refresh sets POC_EVIDENCE_DIR).
      // A leftover .evidence-run/ from an earlier step is never picked up implicitly.
      join(rootDir, "evidence");

  const rows: BrickTierRow[] = [];
  for (const app of apps) {
    const integrationDir = join(integrationsDir, app);
    const manifestPath = join(integrationDir, "integration.json");
    const manifest = IntegrationManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));

    const canaryPath = join(evidenceDir, "live-canary", `${manifest.app}.json`);
    let liveCanary: any = null;
    if (existsSync(canaryPath)) {
      try {
        liveCanary = JSON.parse(readFileSync(canaryPath, "utf8"));
      } catch {}
    }

    const reportPath = join(integrationDir, "import-report.json");
    let fidelityReport: any = null;
    if (existsSync(reportPath)) {
      try {
        const report = JSON.parse(readFileSync(reportPath, "utf8"));
        const lossEntries = (report.entries ?? []).filter(
          (e: any) => e.status === "approximated" || e.status === "unsupported" || (typeof e.code === "string" && e.code.endsWith("_LOSS")),
        );
        const curationPath = existsSync(join(integrationDir, "curation.config.json"))
          ? join(integrationDir, "curation.config.json")
          : join(integrationDir, "curation.json");
        let unackCount = 0;
        if (lossEntries.length > 0) {
          const acks = new Set<string>();
          if (existsSync(curationPath)) {
            try {
              const curation = JSON.parse(readFileSync(curationPath, "utf8"));
              const rawAcks = Array.isArray(curation.acknowledge)
                ? curation.acknowledge
                : Array.isArray(curation.acknowledgements)
                  ? curation.acknowledgements
                  : [];
              for (const ack of rawAcks) {
                acks.add(`${ack.op ?? "<doc>"}:${ack.code}`);
                if (ack.pointer) {
                  acks.add(`${ack.op ?? "<doc>"}:${ack.code}:${ack.pointer}`);
                }
              }
            } catch {}
          }
          unackCount = lossEntries.filter(
            (e: any) => !acks.has(`${e.op ?? "<doc>"}:${e.code}`) && !acks.has(`${e.op ?? "<doc>"}:${e.code}:${e.pointer ?? ""}`),
          ).length;
        }
        fidelityReport = {
          reportPresent: true,
          unacknowledgedLosses: unackCount,
          ...report,
        };
      } catch {}
    }

    const tierEvidence = tierEvidenceMap.get(app);
    const derived = deriveTier(manifest, tierEvidence, fidelityReport, liveCanary, policy);
    const declaredTier = manifest.ui.maturity as BrickMaturity;
    const derivedTier = derived.tier as BrickMaturity;

    rows.push({
      id: manifest.app,
      tier: declaredTier,
      declaredTier,
      derivedTier,
      blockers: derived.blockers,
      reason: manifest.ui.maturityReason ?? null,
      behaviourTest: manifest.ui.behaviourTest ?? null,
      evidence: {
        gitSha: headSha,
        runAt: now,
        assertionCount: tierEvidence?.assertionCount ?? 0,
        liveVerifiedAt: liveCanary?.verifiedAt ?? null,
        fidelity: manifest.fidelity ?? null,
      },
    });
  }
  return rows;
}

export function loadBrickTiers(rootDir = ROOT, tierEvidenceMap: Map<string, any> = loadTierEvidenceMap(rootDir)): BrickTierRow[] {
  const bricksDir = join(rootDir, "bricks");
  const ids = readdirSync(bricksDir)
    .filter((name) => {
      const full = join(bricksDir, name);
      return statSync(full).isDirectory() && existsSync(join(full, "brick.manifest.json"));
    })
    .sort();

  const policy = loadTierPolicy(existsSync(join(rootDir, "scripts", "tier-policy.json")) ? join(rootDir, "scripts", "tier-policy.json") : undefined);
  const headSha = getGitSha(rootDir);
  const now = new Date().toISOString();

  const rows: BrickTierRow[] = [];
  for (const id of ids) {
    const manifestPath = join(bricksDir, id, "brick.manifest.json");
    const manifest = ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
    if (!manifest.ui?.maturity) {
      throw new Error(`${id}: missing ui.maturity`);
    }
    const tierEvidence = tierEvidenceMap.get(id);
    const derived = deriveTier(manifest, tierEvidence, null, null, policy);
    const declaredTier = manifest.ui.maturity as BrickMaturity;
    const derivedTier = derived.tier as BrickMaturity;

    rows.push({
      id,
      tier: declaredTier,
      declaredTier,
      derivedTier,
      blockers: derived.blockers,
      reason: manifest.ui.maturityReason ?? null,
      behaviourTest: manifest.ui.behaviourTest ? `bricks/${id}/${manifest.ui.behaviourTest}` : null,
      evidence: {
        gitSha: headSha,
        runAt: now,
        assertionCount: tierEvidence?.assertionCount ?? 0,
      },
    });
  }
  return rows;
}

export function verifyPresetTiers(rows: BrickTierRow[], rootDir = ROOT): Record<string, string[]> {
  const tierById = new Map(rows.map((r) => [r.id, r.tier]));
  const presetNames = ["ai-credits-saas", "b2b-workspace-app", "marketplace", "stripe-discord-ops"];
  const presets: Record<string, string[]> = {};

  for (const name of presetNames) {
    const presetPath = join(rootDir, "presets", `${name}.blueprint.json`);
    const blueprint = JSON.parse(readFileSync(presetPath, "utf8")) as {
      bricks: Array<string | { id: string }>;
    };
    const brickIds = blueprint.bricks.map((b) => (typeof b === "string" ? b : b.id));
    for (const id of brickIds) {
      const tier = tierById.get(id);
      if (tier !== "production" && tier !== "beta") {
        throw new Error(`Preset "${name}" includes non-production/beta brick "${id}" (tier: ${tier ?? "unknown"})`);
      }
    }
    presets[name] = brickIds;
  }

  return presets;
}

export function printTierTable(rows: BrickTierRow[]): void {
  const header = ["id".padEnd(22), "declared".padEnd(12), "derived".padEnd(12), "blockers".padEnd(32), "behaviourTest".padEnd(48), "reason"].join(" | ");
  console.log(header);
  console.log("-".repeat(150));
  for (const row of rows) {
    console.log(
      [
        row.id.padEnd(22),
        row.declaredTier.padEnd(12),
        row.derivedTier.padEnd(12),
        (row.blockers.join(",") || "-").padEnd(32),
        (row.behaviourTest ?? "-").padEnd(48),
        row.reason ?? "-",
      ].join(" | "),
    );
  }
}

/**
 * Story 3.11: production also requires that every mutating route checks a permission (story 3.4,
 * `pnpm lint:route-permissions`, which fails a brick declared production otherwise). deriveTier sees only test evidence,
 * so a brick could derive production that the gate would refuse, and Studio's badge (which shows the derived tier) said
 * Production for it. A brick that derives production but would fail that gate derives beta here instead:
 * ROUTE_PERMISSIONS_UNCHECKED when a mutating route checks no permission and is not exempt (`checked === false`), and
 * ROUTE_PERMISSIONS_INVALID for the gate's other problems (an exemption without a reason or guard, or matching no route).
 */
export async function applyRoutePermissionBlockers(rows: BrickTierRow[], bricksDir: string, rootDir = ROOT): Promise<BrickTierRow[]> {
  const blockersById = new Map<string, string[]>();
  for (const brick of await collectBricks(bricksDir, rootDir)) {
    const { routes, problems } = checkBrick(brick);
    const unexempt = routes.filter((r) => r.checked === false && !brick.exempt.some((e) => e.method.toUpperCase() === r.method && e.path === r.path)).length;
    const blockers: string[] = [];
    if (unexempt > 0) blockers.push("ROUTE_PERMISSIONS_UNCHECKED");
    // Each unchecked, unexempt route is one problem; anything beyond those is another kind of problem.
    if (problems.length > unexempt) blockers.push("ROUTE_PERMISSIONS_INVALID");
    if (blockers.length > 0) blockersById.set(brick.id, blockers);
  }
  return rows.map((row) => {
    const extra = blockersById.get(row.id);
    return row.derivedTier === "production" && extra ? { ...row, derivedTier: "beta", blockers: [...row.blockers, ...extra] } : row;
  });
}

/** Where the behaviour-test run's reporter writes tier-evidence.json: POC_EVIDENCE_DIR, or the untracked .evidence-run/. */
function runTierEvidencePath(): string {
  return process.env.POC_EVIDENCE_DIR ? join(resolve(process.env.POC_EVIDENCE_DIR), "tier-evidence.json") : join(ROOT, ".evidence-run", "tier-evidence.json");
}

async function main(): Promise<void> {
  const skipTests = process.argv.includes("--no-run");

  // First collect behaviour tests from manifests
  const rawBrickRows = loadBrickTiers(ROOT);
  const rawIntegrationRows = loadIntegrationTiers(ROOT);

  const conformanceTestFiles: string[] = [];
  const bricksDir = join(ROOT, "bricks");
  if (existsSync(bricksDir)) {
    for (const b of readdirSync(bricksDir)) {
      const cf = join("bricks", b, "test", "conformance.workerd.test.ts");
      if (existsSync(join(ROOT, cf))) {
        conformanceTestFiles.push(cf.replace(/\\/g, "/"));
      }
    }
  }

  const testFiles = [
    ...new Set([
      ...rawBrickRows.filter((r) => (r.declaredTier === "production" || r.declaredTier === "beta") && r.behaviourTest !== null).map((r) => r.behaviourTest!),
      ...rawIntegrationRows
        .filter((r) => (r.declaredTier === "production" || r.declaredTier === "beta") && r.behaviourTest !== null)
        .map((r) => r.behaviourTest!),
      ...conformanceTestFiles,
    ]),
  ];

  if (!skipTests) {
    const vitestCli = join(ROOT, "node_modules", "vitest", "vitest.mjs");
    const run = spawnSync(
      process.execPath,
      [vitestCli, "run", "-c", "vitest.workers.config.ts", "--reporter=default", "--reporter=./reporters/evidence-reporter.ts", ...testFiles],
      { cwd: ROOT, stdio: "inherit" },
    );
    if (run.status !== 0) {
      console.error("FAIL: One or more brick behaviour tests failed.");
      process.exit(run.status ?? 1);
    }
    // Derive the tiers from the evidence this run just measured, not from the committed evidence/tier-evidence.json (which
    // a plain run without POC_EVIDENCE_DIR would otherwise read, and which is the previous run's).
    if (!process.env.POC_TIER_EVIDENCE_PATH) process.env.POC_TIER_EVIDENCE_PATH = runTierEvidencePath();
  }

  // 1. Conformance check (validates ui.maturity, ui.maturityReason, deriveTier)
  const violations = [...checkAllBricks(join(ROOT, "bricks"))];
  const integrationsDir = join(ROOT, "integrations");
  if (existsSync(integrationsDir)) {
    for (const app of readdirSync(integrationsDir)) {
      const appDir = join(integrationsDir, app);
      if (statSync(appDir).isDirectory() && existsSync(join(appDir, "integration.json"))) {
        violations.push(...checkIntegrationConformance(appDir, app));
      }
    }
  }

  if (violations.length > 0) {
    console.error("Manifest conformance violations found:");
    for (const v of violations) {
      console.error(`  ${formatViolationLine(v)}`);
    }
    process.exit(1);
  }

  // 2. Load fresh rows with derived tiers and evidence
  const rows = await applyRoutePermissionBlockers(loadBrickTiers(ROOT), join(ROOT, "bricks"));
  const integrationRows = loadIntegrationTiers(ROOT);
  if (rows.length < 40) {
    console.error(`Expected at least 40 bricks, found ${rows.length}`);
    process.exit(1);
  }
  const presets = verifyPresetTiers(rows, ROOT);

  // 3. Print the tables
  console.log(`\n=== Catalog Brick Maturity Tiers (${rows.length} Bricks) ===`);
  printTierTable(rows);

  if (integrationRows.length > 0) {
    console.log(`\n=== Curated Integration Pack v1 Tiers (${integrationRows.length} Integrations) ===`);
    printTierTable(integrationRows);
  }

  const counts = {
    total: rows.length,
    production: rows.filter((r) => r.tier === "production").length,
    beta: rows.filter((r) => r.tier === "beta").length,
    experimental: rows.filter((r) => r.tier === "experimental").length,
  };
  console.log(
    `\nSummary: ${counts.total} bricks (${counts.production} production, ${counts.beta} beta, ${counts.experimental} experimental), ${integrationRows.length} integrations`,
  );

  // 4. Write brick-tiers.json, only when asked: into POC_EVIDENCE_DIR (evidence:refresh) or evidence/ with --write. A plain
  // run (as in `pnpm ci:tiers`) checks and prints, and changes no tracked file (story 3.11).
  const evidenceDir = gateEvidenceDir();
  if (!evidenceDir) {
    // Story 3.11: the committed brick tiers (which Studio's badge data is built from) must say what this run derives. While
    // the committed evidence is stale, the evidence-refresh workflow regenerates it (and the catalog) and CI runs again on
    // its commit, so a difference is only a warning then; with fresh evidence it fails.
    const { brickTierDrift, evidenceStaleness, readCommittedBrickTiers } = await import("./lib/evidence-staleness.ts");
    const drift = brickTierDrift(readCommittedBrickTiers(ROOT), rows);
    if (drift.length > 0) {
      const staleness = await evidenceStaleness(ROOT, (tierEvidence) => applyRoutePermissionBlockers(loadBrickTiers(ROOT, tierEvidence), join(ROOT, "bricks")));
      if (staleness.stale) {
        console.warn(`WARN: evidence/brick-tiers.json differs from this run, and the evidence is stale (${staleness.reasons.join("; ")}).`);
        console.warn("The evidence refresh regenerates it; CI checks again on that commit.");
        for (const line of drift) console.warn(`  ${line}`);
      } else {
        console.error("FAIL: evidence/brick-tiers.json does not match the tiers this run derives:");
        for (const line of drift) console.error(`  ${line}`);
        console.error("Regenerate it with `pnpm evidence:refresh` (or `pnpm catalog:tiers --write`, then `pnpm catalog:build`).");
        process.exit(1);
      }
    }
    console.log("Check only; no evidence written (pass --write to update evidence/brick-tiers.json and evidence/tier-evidence.json).");
    return;
  }
  const report: BrickTiersReport = {
    generatedBy: "node scripts/catalog-tiers.ts",
    counts,
    presets,
    bricks: rows,
    integrations: integrationRows,
  };
  mkdirSync(evidenceDir, { recursive: true });
  const outPath = join(evidenceDir, "brick-tiers.json");
  const prov = stampEvidence("scripts/catalog-tiers.ts", "measured");
  writeEvidence(outPath, report, prov);
  console.log(`Wrote ${outPath}`);

  // UC5.6: Copy freshly measured tier-evidence.json to evidenceDir so evidence/tier-evidence.json is updated
  const measuredPath = runTierEvidencePath();
  const targetTierEvidencePath = join(evidenceDir, "tier-evidence.json");
  if (!skipTests && existsSync(measuredPath) && measuredPath !== targetTierEvidencePath) {
    copyFileSync(measuredPath, targetTierEvidencePath);
    console.log(`Wrote ${targetTierEvidencePath}`);
  }
}

if (import.meta.main) {
  await main();
}
