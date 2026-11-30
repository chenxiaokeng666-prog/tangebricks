import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateEvidenceFiles } from "../check-evidence.ts";
import { brickTierDrift, committedEvidenceTierDrift, dirtyRefreshableEvidence } from "../lib/evidence-staleness.ts";

// Story 3.11: the committed brick tiers (Studio's badge data is built from them) must say what the current files derive,
// and committed evidence the refresh regenerates must come from a clean tree. A difference makes the evidence stale, so
// the evidence-refresh workflow fixes it instead of CI deadlocking on it.

const made: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "evidence-staleness-"));
  made.push(d);
  return d;
};
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

const put = (root: string, rel: string, body: unknown) => {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(body));
};
const prov = (gitDirty: boolean) => ({
  generatedAt: "2026-11-30T00:00:00.000Z",
  gitSha: "a".repeat(40),
  gitDirty,
  generator: "scripts/test.ts",
  inputKind: "measured",
});

describe("brickTierDrift", () => {
  it("names each brick whose derived tier or blockers changed, and bricks added or removed", () => {
    const committed = {
      bricks: [
        { id: "a", derivedTier: "production", blockers: [] },
        { id: "b", derivedTier: "beta", blockers: ["CONFORMANCE_KIT_MISSING"] },
        { id: "gone", derivedTier: "beta", blockers: [] },
      ],
    };
    const rows = [
      { id: "a", derivedTier: "beta" as const, blockers: ["ROUTE_PERMISSIONS_UNCHECKED"] },
      { id: "b", derivedTier: "beta" as const, blockers: ["CONFORMANCE_KIT_MISSING"] },
      { id: "new", derivedTier: "beta" as const, blockers: [] },
    ];
    expect(brickTierDrift(committed, rows)).toEqual([
      "a: committed production [], derives beta [ROUTE_PERMISSIONS_UNCHECKED]",
      "new: not in evidence/brick-tiers.json (derives beta [])",
      "gone: in evidence/brick-tiers.json but no longer a brick",
    ]);
    const same: Parameters<typeof brickTierDrift>[1] = [
      { id: "a", derivedTier: "production", blockers: [] },
      { id: "b", derivedTier: "beta", blockers: ["CONFORMANCE_KIT_MISSING"] },
      { id: "gone", derivedTier: "beta", blockers: [] },
    ];
    expect(brickTierDrift(committed, same)).toEqual([]);
  });

  it("derives from the committed tier evidence, whatever POC_TIER_EVIDENCE_PATH says", async () => {
    const root = tmp();
    put(root, "evidence/tier-evidence.json", { data: [{ id: "a", assertionCount: 48 }], provenance: prov(false) });
    put(root, "evidence/brick-tiers.json", { bricks: [{ id: "a", derivedTier: "production", blockers: [] }] });
    const seen: unknown[] = [];
    const drift = await committedEvidenceTierDrift(root, async (map) => {
      seen.push(map.get("a"));
      return [{ id: "a", derivedTier: "beta", blockers: ["ROUTE_PERMISSIONS_UNCHECKED"] }];
    });
    expect(seen).toEqual([{ id: "a", assertionCount: 48 }]);
    expect(drift).toEqual(["a: committed production [], derives beta [ROUTE_PERMISSIONS_UNCHECKED]"]);
  });
});

describe("dirty committed evidence", () => {
  it("dirtyRefreshableEvidence lists refreshable files stamped dirty; baselines and quarantine keep their own provenance", () => {
    const root = tmp();
    put(root, "evidence/clean.json", { provenance: prov(false) });
    put(root, "evidence/dirty.json", { provenance: prov(true) });
    put(root, "evidence/fidelity.baseline.json", { provenance: prov(true) });
    put(root, "evidence/quarantine/old.json", { provenance: { ...prov(true), quarantined: true } });
    expect(dirtyRefreshableEvidence(root)).toEqual(["evidence/dirty.json"]);
  });

  it("evidence:check refuses a dirty refreshable file only when asked to (CI), never a baseline", () => {
    const root = tmp();
    const dir = join(root, "evidence");
    put(root, "evidence/dirty.json", { provenance: prov(true) });
    put(root, "evidence/fidelity.baseline.json", { provenance: prov(true) });
    const reasons = (refuseDirty: boolean) =>
      validateEvidenceFiles(dir, { refuseDirty })
        .filter((f) => f.reason.includes("gitDirty is true"))
        .map((f) => f.file.replace(/^.*evidence[\\/]/, ""));
    expect(reasons(true)).toEqual(["dirty.json"]);
    expect(reasons(false)).toEqual([]);
  });
});
