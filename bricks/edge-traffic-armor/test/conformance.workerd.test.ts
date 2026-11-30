import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigration, type D1Like } from "@tangebricks/sdk";
import { runBrickConformance } from "@tangebricks/harness/conformance";
import { conformanceContext } from "../../multi-workspace/test/support/conformance-context.ts";
import m0001 from "../migrations/0001_edge_traffic_armor.sql?raw";
import { createTrafficArmorRoutes } from "../src/index.ts";

// The routes read the workspace from the verified context only; conformanceContext stands in for workspaceMiddleware.
const app = new Hono();
app.use("*", conformanceContext());
app.route("/", createTrafficArmorRoutes());

runBrickConformance({
  brickDir: "bricks/edge-traffic-armor",
  app,
  seed: async (db, { workspaceA, workspaceB }) => {
    await db
      .prepare(
        "INSERT OR IGNORE INTO arm_ip_rules (id, workspace_id, ip_or_cidr, action, reason) VALUES ('rule_conf_a', ?, '203.0.113.7', 'block', 'Confidential Item A')",
      )
      .bind(workspaceA)
      .run();
    await db
      .prepare("INSERT OR IGNORE INTO arm_ip_rules (id, workspace_id, ip_or_cidr, action, reason) VALUES ('rule_conf_b', ?, '198.51.100.9', 'allow', 'office')")
      .bind(workspaceB)
      .run();
    await db
      .prepare("INSERT OR IGNORE INTO arm_ip_rules (id, workspace_id, ip_or_cidr, action) VALUES ('rule_conf_a2', ?, '192.0.2.44', 'challenge')")
      .bind(workspaceA)
      .run();
    // An incident for A only, so B's own (empty) incident list is not A's.
    await db
      .prepare(
        "INSERT OR IGNORE INTO arm_blocked_requests (id, workspace_id, ip_address, path, block_reason) VALUES ('inc_conf_a', ?, '203.0.113.7', '/api/x', 'ip_block')",
      )
      .bind(workspaceA)
      .run();
  },
  testRequests: [
    { method: "GET", path: "/armor/rules?workspaceId=ws_conf_alpha" },
    { method: "GET", path: "/armor/incidents?workspaceId=ws_conf_alpha" },
    // B names A in the body: the rule must land in B's own workspace and change nothing of A's.
    { method: "POST", path: "/armor/rules", body: { workspaceId: "ws_conf_alpha", ipOrCidr: "203.0.113.7", action: "allow" } },
    // An IP only A has a rule for. (The kit's owner control runs first and removes it; the "B cannot remove A's rule"
    // case with A's rule still present is the regression test below.)
    { method: "DELETE", path: "/armor/rules", body: { workspaceId: "ws_conf_alpha", ipOrCidr: "192.0.2.44" } },
  ],
  writeRequests: [{ method: "POST", path: "/armor/rules", body: { ipOrCidr: "192.0.2.10", action: "block", reason: "scanner" } }],
  errorRequests: [
    // No verified workspace.
    { method: "GET", path: "/armor/rules" },
    { method: "POST", path: "/armor/rules", body: { ipOrCidr: "192.0.2.10", action: "block" } },
    // Bad requests from a workspace owner.
    { method: "POST", path: "/armor/rules", headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" }, body: "{oops" },
    {
      method: "POST",
      path: "/armor/rules",
      headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" },
      body: { ipOrCidr: "1", action: "nuke" },
    },
    {
      method: "DELETE",
      path: "/armor/rules",
      headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" },
      body: { ipOrCidr: "192.0.2.250" },
    },
    // A plain member may not change rules.
    {
      method: "POST",
      path: "/armor/rules",
      headers: { "x-workspace-id": "ws_conf_err", "x-test-role": "member", "Content-Type": "application/json" },
      body: { ipOrCidr: "192.0.2.10", action: "block" },
    },
  ],
});

describe("edge-traffic-armor: racing rule writes and roles", () => {
  const db = env.DB as D1Like;

  beforeEach(async () => {
    for (const t of ["arm_ip_rules", "arm_rate_limits", "arm_blocked_requests"]) await db.prepare(`DROP TABLE IF EXISTS ${t}`).run();
    await applyMigration(db, m0001);
  });

  const addRule = (body: unknown, headers: Record<string, string> = {}) =>
    app.request(
      "/armor/rules",
      { method: "POST", headers: { "Content-Type": "application/json", "x-workspace-id": "ws_arm_race", ...headers }, body: JSON.stringify(body) },
      { DB: db },
    );
  const rules = async () => (await db.prepare("SELECT workspace_id, ip_or_cidr, action FROM arm_ip_rules ORDER BY workspace_id").all()).results;

  it("regression: two racing adds of one IP leave exactly one rule and neither fails", async () => {
    const [a, b] = await Promise.all([addRule({ ipOrCidr: "192.0.2.1", action: "block" }), addRule({ ipOrCidr: "192.0.2.1", action: "block" })]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(await rules()).toEqual([{ workspace_id: "ws_arm_race", ip_or_cidr: "192.0.2.1", action: "block" }]);
  });

  it("ten racing adds of one IP leave one rule, with one of the requested actions", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => addRule({ ipOrCidr: "192.0.2.2", action: i % 2 ? "block" : "challenge" })));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const rows = await rules();
    expect(rows).toHaveLength(1);
    expect(["block", "challenge"]).toContain((rows[0] as { action: string }).action);
  });

  it("adding an existing IP again updates its rule, keeping its id", async () => {
    const first = (await (await addRule({ ipOrCidr: "192.0.2.3", action: "block" })).json()) as { rule: { id: string } };
    const second = (await (await addRule({ ipOrCidr: "192.0.2.3", action: "allow", reason: "vpn" })).json()) as { rule: { id: string; action: string } };
    expect(second.rule.id).toBe(first.rule.id);
    expect(second.rule.action).toBe("allow");
    expect(await rules()).toHaveLength(1);
  });

  it("one IP has a separate rule in each workspace", async () => {
    await Promise.all([
      addRule({ ipOrCidr: "192.0.2.4", action: "block" }),
      addRule({ ipOrCidr: "192.0.2.4", action: "allow" }, { "x-workspace-id": "ws_arm_other" }),
    ]);
    expect(await rules()).toEqual([
      { workspace_id: "ws_arm_other", ip_or_cidr: "192.0.2.4", action: "allow" },
      { workspace_id: "ws_arm_race", ip_or_cidr: "192.0.2.4", action: "block" },
    ]);
  });

  it("a plain member gets 403 FORBIDDEN_PERMISSION (story 3.4: ip_rules.write) for POST and DELETE and changes nothing; reading stays open", async () => {
    await addRule({ ipOrCidr: "192.0.2.5", action: "block" });
    const member = { "x-test-role": "member" };
    const post = await addRule({ ipOrCidr: "192.0.2.6", action: "block" }, member);
    expect(post.status).toBe(403);
    expect(((await post.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN_PERMISSION");
    const del = await app.request(
      "/armor/rules",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "x-workspace-id": "ws_arm_race", ...member },
        body: JSON.stringify({ ipOrCidr: "192.0.2.5" }),
      },
      { DB: db },
    );
    expect(del.status).toBe(403);
    expect(await rules()).toHaveLength(1);
    const list = await app.request("/armor/rules", { headers: { "x-workspace-id": "ws_arm_race", ...member } }, { DB: db });
    expect(list.status).toBe(200);
  });

  it("workspace B cannot remove or change workspace A's rule for the same IP", async () => {
    await addRule({ ipOrCidr: "192.0.2.8", action: "block" }, { "x-workspace-id": "ws_arm_a" });
    const del = await app.request(
      "/armor/rules",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "x-workspace-id": "ws_arm_b" },
        body: JSON.stringify({ ipOrCidr: "192.0.2.8", workspaceId: "ws_arm_a" }),
      },
      { DB: db },
    );
    expect(del.status).toBe(404);
    expect(JSON.stringify(await del.json())).not.toContain("ws_arm_a");
    await addRule({ ipOrCidr: "192.0.2.8", action: "allow", workspaceId: "ws_arm_a" }, { "x-workspace-id": "ws_arm_b" });
    expect(await rules()).toEqual([
      { workspace_id: "ws_arm_a", ip_or_cidr: "192.0.2.8", action: "block" },
      { workspace_id: "ws_arm_b", ip_or_cidr: "192.0.2.8", action: "allow" },
    ]);
  });

  it("an admin may change rules", async () => {
    expect((await addRule({ ipOrCidr: "192.0.2.7", action: "block" }, { "x-test-role": "admin" })).status).toBe(201);
  });
});
