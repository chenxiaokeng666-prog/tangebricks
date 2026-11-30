import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyRoutePermissionBlockers } from "../catalog-tiers.ts";
import type { BrickTierRow } from "../catalog-tiers.ts";

// Story 3.11: a brick whose test evidence derives production but would fail the story 3.4 route-permission gate
// (`pnpm lint:route-permissions`) derives beta, with a blocker naming why, so the badge Studio shows from the derived
// tier never says Production for a brick the gate would refuse. The bricks here are fixtures in a temporary folder.

const PERMISSIONS = [{ id: "things.write", description: "Write things", defaultRoles: ["owner", "admin"] }];
const TABLE = `export const thingsPermissions = { brick: "BRICK", permissions: { "things.write": { description: "Write things", defaultRoles: ["owner", "admin"] } } };\n`;

const routes = (handler: string) =>
  [
    `import { Hono } from "hono";`,
    `import { requirePermission } from "@tangebricks/sdk";`,
    `export function create() {`,
    `  const app = new Hono();`,
    `  app.post("/things", async (c) => {`,
    handler,
    `    return c.json({ ok: true }, 201);`,
    `  });`,
    `  return app;`,
    `}`,
  ].join("\n");
const CHECKED = `    const denied = await requirePermission(c, TABLE, "things.write");\n    if (denied) return denied;\n    const body = await c.req.json();`;
const UNCHECKED = `    const body = await c.req.json();`;

let root: string;
const bricksDir = () => join(root, "bricks");

function writeBrick(id: string, routesText: string, extra: Record<string, unknown> = {}): void {
  const dir = join(bricksDir(), id, "src");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(bricksDir(), id, "brick.manifest.json"), JSON.stringify({ id, ui: { maturity: "beta" }, permissions: PERMISSIONS, ...extra }));
  writeFileSync(join(dir, "routes.ts"), routesText);
  writeFileSync(join(dir, "permissions.ts"), TABLE.replace("BRICK", id));
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "tier-route-permissions-"));
  writeBrick("checked", routes(CHECKED));
  writeBrick("unchecked", routes(UNCHECKED));
  writeBrick("exempt", routes(`    const ok = guardThings(c);\n${UNCHECKED}`), {
    permissionExempt: [{ method: "POST", path: "/things", reason: "guarded by its own signature check", guard: "guardThings" }],
  });
  writeBrick("bad-exemption", routes(CHECKED), {
    permissionExempt: [{ method: "PUT", path: "/nowhere", reason: "an exemption that matches no route", guard: "guardThings" }],
  });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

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
  it("labels an unchecked route UNCHECKED, another gate problem INVALID, and leaves checked or exempt bricks alone", async () => {
    const ids = ["checked", "unchecked", "exempt", "bad-exemption"];
    const rows = await applyRoutePermissionBlockers(
      ids.map((id) => row(id, "production")),
      bricksDir(),
      root,
    );
    const byId = Object.fromEntries(rows.map((r) => [r.id, [r.derivedTier, r.blockers]]));
    expect(byId).toEqual({
      checked: ["production", []],
      unchecked: ["beta", ["ROUTE_PERMISSIONS_UNCHECKED"]],
      exempt: ["production", []],
      "bad-exemption": ["beta", ["ROUTE_PERMISSIONS_INVALID"]],
    });
  });

  it("never raises a tier: a beta or experimental derivation is unchanged", async () => {
    const rows = await applyRoutePermissionBlockers([row("unchecked", "beta"), row("unchecked", "experimental")], bricksDir(), root);
    expect(rows.map((r) => [r.derivedTier, r.blockers])).toEqual([
      ["beta", []],
      ["experimental", []],
    ]);
  });
});
