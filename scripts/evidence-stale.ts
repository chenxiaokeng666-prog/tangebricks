// Prints whether the committed evidence is stale, without re-running anything, else `fresh`. Stale (story 3.11, see
// scripts/lib/evidence-staleness.ts) when evidence/verdicts.json's inputsHash no longer matches the current proof inputs
// (the comparison proof-check makes), when the brick tiers the committed tier evidence derives today differ from
// evidence/brick-tiers.json, or when a file the refresh regenerates was stamped from a dirty tree. Always exits 0 on
// either answer, so CI can branch on it; exits 1 only when the committed hash cannot be read.
// With GITHUB_OUTPUT set (GitHub Actions), it also writes `stale=true|false` there.
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyRoutePermissionBlockers, loadBrickTiers } from "./catalog-tiers.ts";
import { evidenceStaleness } from "./lib/evidence-staleness.ts";

const repoRoot = resolve(import.meta.dirname, "..");

try {
  JSON.parse(readFileSync(join(repoRoot, "evidence", "verdicts.json"), "utf8"));
} catch (error) {
  console.error(`evidence-stale: cannot read evidence/verdicts.json: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const { stale, reasons } = await evidenceStaleness(repoRoot, (tierEvidence) =>
  applyRoutePermissionBlockers(loadBrickTiers(repoRoot, tierEvidence), join(repoRoot, "bricks"), repoRoot),
);
console.log(stale ? `stale (${reasons.join("; ")})` : "fresh");
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `stale=${stale}\n`);
