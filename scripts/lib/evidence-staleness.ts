import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { BrickTierRow } from "../catalog-tiers.ts";
import { getAllEvidenceJsonFiles } from "../check-evidence.ts";
import { computeInputsHash } from "../proof-inputs.ts";
import { isRefreshable } from "./refresh-evidence-core.ts";

/**
 * Story 3.11: when the committed evidence needs `pnpm evidence:refresh`. `pnpm evidence:stale` reports it (the
 * evidence-refresh workflow refreshes on `stale`), and `pnpm catalog:tiers` uses it to decide whether a tier difference is
 * one the refresh will fix. Stale when any of these holds:
 *   - evidence/verdicts.json's inputsHash no longer matches the proof inputs;
 *   - the brick tiers derived from the committed tier evidence, the current manifests and the route-permission rule differ
 *     from evidence/brick-tiers.json (a change the inputs hash does not cover, such as a brick's routes);
 *   - a committed file the refresh regenerates was stamped from a dirty tree (`gitDirty: true`).
 * The tier derivation is passed in (catalog-tiers.ts' loadBrickTiers and applyRoutePermissionBlockers), so this module
 * does not import catalog-tiers.ts, which imports it while its own top-level await is still running.
 */

/** Derives the brick tier rows from a tier-evidence map, the current manifests and the route-permission rule. */
export type DeriveBrickTiers = (tierEvidence: Map<string, any>) => Promise<ReadonlyArray<Pick<BrickTierRow, "id" | "derivedTier" | "blockers">>>;

type CommittedTiers = { bricks?: Array<{ id: string; derivedTier?: string; blockers?: string[] }> } | null;

export function readCommittedBrickTiers(root: string): CommittedTiers {
  const path = join(root, "evidence", "brick-tiers.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as CommittedTiers;
  } catch {
    return null;
  }
}

/** Each brick whose derived tier or blockers differ between the committed report and `rows`, one line per brick. */
export function brickTierDrift(committed: CommittedTiers, rows: ReadonlyArray<Pick<BrickTierRow, "id" | "derivedTier" | "blockers">>): string[] {
  const before = new Map((committed?.bricks ?? []).map((b) => [b.id, b]));
  const lines: string[] = [];
  for (const row of rows) {
    const was = before.get(row.id);
    before.delete(row.id);
    const now = `${row.derivedTier} [${row.blockers.join(", ")}]`;
    if (!was) {
      lines.push(`${row.id}: not in evidence/brick-tiers.json (derives ${now})`);
      continue;
    }
    const then = `${was.derivedTier} [${(was.blockers ?? []).join(", ")}]`;
    if (then !== now) lines.push(`${row.id}: committed ${then}, derives ${now}`);
  }
  for (const id of before.keys()) lines.push(`${id}: in evidence/brick-tiers.json but no longer a brick`);
  return lines;
}

/** The committed evidence/tier-evidence.json as a map, whatever POC_EVIDENCE_DIR or POC_TIER_EVIDENCE_PATH say. */
function committedTierEvidence(root: string): Map<string, any> {
  const map = new Map<string, any>();
  const path = join(root, "evidence", "tier-evidence.json");
  if (!existsSync(path)) return map;
  try {
    const content = JSON.parse(readFileSync(path, "utf8"));
    const rows = Array.isArray(content) ? content : Array.isArray(content?.data) ? content.data : [];
    for (const row of rows) if (row && typeof row === "object" && row.id) map.set(row.id, row);
  } catch {
    // An unreadable file derives nothing, so every brick shows as drifted.
  }
  return map;
}

/** How the tiers the committed tier evidence derives today (no test run) differ from evidence/brick-tiers.json. */
export async function committedEvidenceTierDrift(root: string, derive: DeriveBrickTiers): Promise<string[]> {
  return brickTierDrift(readCommittedBrickTiers(root), await derive(committedTierEvidence(root)));
}

/** Committed files the refresh regenerates that were stamped from a dirty tree. */
export function dirtyRefreshableEvidence(root: string): string[] {
  const dir = join(root, "evidence");
  const out: string[] = [];
  for (const file of getAllEvidenceJsonFiles(dir)) {
    const rel = relative(dir, file).replace(/\\/g, "/");
    if (!isRefreshable(rel)) continue;
    try {
      if (JSON.parse(readFileSync(file, "utf8"))?.provenance?.gitDirty === true) out.push(`evidence/${rel}`);
    } catch {
      // An unreadable file is check-evidence's to report.
    }
  }
  return out;
}

export async function evidenceStaleness(root: string, derive: DeriveBrickTiers): Promise<{ stale: boolean; reasons: string[] }> {
  const reasons: string[] = [];
  let committed: string | undefined;
  try {
    committed = (JSON.parse(readFileSync(join(root, "evidence", "verdicts.json"), "utf8")) as { inputsHash?: string }).inputsHash;
  } catch {
    committed = undefined;
  }
  const { inputsHash: current } = computeInputsHash(root);
  if (!committed || committed !== current) reasons.push(`committed inputsHash ${committed ?? "missing"}, current ${current}`);
  const drift = await committedEvidenceTierDrift(root, derive);
  if (drift.length > 0) reasons.push(`brick tiers differ from evidence/brick-tiers.json for ${drift.length} brick(s)`);
  const dirty = dirtyRefreshableEvidence(root);
  if (dirty.length > 0) reasons.push(`stamped from a dirty tree: ${dirty.join(", ")}`);
  return { stale: reasons.length > 0, reasons };
}
