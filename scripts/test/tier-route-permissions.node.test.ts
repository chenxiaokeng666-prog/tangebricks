import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { applyRoutePermissionBlockers } from "../catalog-tiers.ts";
import type { BrickTierRow } from "../catalog-tiers.ts";

// Story 3.11: a brick whose test evidence derives production but has a mutating route that checks no permission (the
// story 3.4 rule `pnpm lint:route-permissions` enforces on production bricks) derives beta, with a blocker, so the badge
// Studio shows from the derived tier never says Production for a brick the gate would refuse.

const repoRoot = resolve(import.meta.dirname, "..", "..");

const row = (id: string, derivedTier: BrickTierRow["derivedTier"]): BrickTierRow => ({
  id,
  tier: "beta",
  declaredTier: "beta",
  derivedTier,
  blockers: [],
  reason: null,
  behaviourTest: null,
  evidence: { gitSha: "0".repeat(40), runAt: "2026-11-30T00:00:00.000Z", assertionCount: 48 },
});

describe("tier derivation includes the route-permission rule", () => {
  it("downgrades a production derivation with an unchecked mutating route, and leaves a checked brick alone", async () => {
    // llm-gateway's POST /ai/generate and POST /ai/templates check no permission; core-auth's routes all do (or are exempt).
    const rows = await applyRoutePermissionBlockers([row("llm-gateway", "production"), row("core-auth", "production")], join(repoRoot, "bricks"), repoRoot);
    expect(rows.find((r) => r.id === "llm-gateway")).toMatchObject({ derivedTier: "beta", blockers: ["ROUTE_PERMISSIONS_UNCHECKED"] });
    expect(rows.find((r) => r.id === "core-auth")).toMatchObject({ derivedTier: "production", blockers: [] });
  });

  it("never raises a tier: a beta or experimental derivation is unchanged", async () => {
    const rows = await applyRoutePermissionBlockers([row("llm-gateway", "beta"), row("llm-gateway", "experimental")], join(repoRoot, "bricks"), repoRoot);
    expect(rows.map((r) => [r.derivedTier, r.blockers])).toEqual([
      ["beta", []],
      ["experimental", []],
    ]);
  });
});
