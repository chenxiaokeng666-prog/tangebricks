// Story 3.2: the shared brick conformance kit for platform-admin, against the real migrations of the bricks whose
// capabilities it is handed (audit-trail's auditRecorder, credit-wallet's walletCharger, feature-flags' flagOverrides)
// and multi-workspace's registry, as in the assembled app. Without them every change would answer 503 or 404 and the
// idempotency check would pass on nothing.
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigration, isPlatformOperator, type D1Like } from "@tangebricks/sdk";
import { runBrickConformance } from "@tangebricks/harness/conformance";
import { auditRecorder } from "@tangebricks/audit-trail";
import { flagOverrides } from "@tangebricks/feature-flags";
import { walletCharger } from "@tangebricks/credit-wallet";
import type { BrickManifestFile } from "@tangebricks/assembler";
import { catalog } from "@tangebricks/assembler/catalog";
import { conformanceContext, CONFORMANCE_USER } from "../../multi-workspace/test/support/conformance-context.ts";
import { createPlatformAdminRoutes } from "../src/index.ts";

type CatalogEntry = { manifest: BrickManifestFile; files: Record<string, string> };
const bricks = catalog.bricks as Record<string, CatalogEntry>;

/** The bricks an app with platform-admin carries: its own, plus the owners of the capabilities it is handed. */
const WITH = ["platform-admin", "multi-workspace", "audit-trail", "credit-wallet", "feature-flags"];

/** The workspaces the kit's requests name, in the registry, plus a flag the override route can set. */
const REGISTRY_FIXTURE = `
INSERT OR IGNORE INTO mw_workspaces (id, name, owner_id) VALUES
  ('ws_conf_alpha', 'Workspace A', 'usr_owner_a'),
  ('ws_conf_beta', 'Workspace B', 'usr_owner_b'),
  ('ws_conf_idemp', 'Idempotency', 'usr_owner_i'),
  ('ws_conf_err', 'Errors', 'usr_owner_e'),
  ('ws_conf_scope', 'Scope', 'usr_owner_s');
INSERT OR IGNORE INTO flag_definitions (key, description) VALUES ('beta_ui', 'The beta interface');
`;

const migrations: Record<string, string> = {};
for (const id of WITH) {
  for (const [file, sql] of Object.entries(bricks[id]!.files)) migrations[`${id}/${file}`] = sql;
}
migrations["zz-conformance/registry_fixture.sql"] = REGISTRY_FIXTURE;

// Tables without a workspace_id, each declared global by its own brick's manifest, plus multi-workspace's registry
// (mw_workspaces: a workspace row is keyed by its own id, which is the workspace).
const globalTables = ["mw_workspaces", ...WITH.flatMap((id) => (bricks[id]!.manifest.globalTables ?? []).map((g: { table: string }) => g.table))];

/** A host's operator check (`isOperator`, story 2.8): the conformance user, else the default PX_PLATFORM_OPERATORS list. */
const OPERATOR = CONFORMANCE_USER;
const NOBODY = "usr_conf_not_operator";
const isOperator = (hostEnv: unknown, userId: string) => userId === OPERATOR || isPlatformOperator(hostEnv, userId);

const app = new Hono();
app.use("*", conformanceContext());
app.route(
  "/",
  createPlatformAdminRoutes({
    maxGrantCredits: 1000,
    requireUserApproval: true,
    auditRecorder,
    charger: walletCharger,
    flagOverrides,
    flagOverridesAllowed: true,
    isOperator,
  }) as unknown as Hono,
);

const ops = (ws: string, user = OPERATOR) => ({ "x-workspace-id": ws, "x-test-user": user, "Content-Type": "application/json" });

runBrickConformance({
  brickDir: "bricks/platform-admin",
  app,
  migrations,
  globalTables,
  // Every route is the platform operator console: it acts across workspaces by design (that is its job), sits outside
  // the workspace guard, and admits platform operators only. There is no "own workspace" to stay inside.
  globalRoutes: ["/platform"],
  skip: {
    CONF_TENANT_ISOLATION:
      "Global routes only (the platform operator console, /platform); isolation is covered by the test 'a non-operator, " +
      "acting as owner of workspace B, is refused 403 on every route about workspace A and changes nothing' below",
  },
  // PX_PLATFORM_OPERATORS is the host's platform operator list, read by the sdk's isPlatformOperator when a caller is
  // not admitted by the host's own check. It is platform configuration every app may set (the studio, metered-usage,
  // subscription-plans and feature-flags read the same list), not a secret of this brick.
  allowedBindings: ["PX_PLATFORM_OPERATORS"],
  writeRequests: [
    {
      method: "POST",
      path: "/platform/workspaces/ws_conf_idemp/credits",
      body: { amount: 25, reason: "conformance grant", idempotencyKey: "conf-grant-1" },
    },
    { method: "POST", path: "/platform/workspaces/ws_conf_idemp/suspend", body: { reason: "conformance suspension" } },
    { method: "PUT", path: "/platform/workspaces/ws_conf_idemp/flags/beta_ui", body: { enabled: true, reason: "conformance flag" } },
    { method: "POST", path: "/platform/users/usr_conf_applicant/approve", body: { reason: "verified" } },
  ],
  errorRequests: [
    // No identity at all.
    { method: "GET", path: "/platform/workspaces" },
    { method: "POST", path: "/platform/workspaces/ws_conf_err/suspend", body: { reason: "x" } },
    // Signed in, but not an operator (a workspace owner of ws_conf_err, by the stub's default role).
    { method: "GET", path: "/platform/workspaces/ws_conf_err", headers: ops("ws_conf_err", NOBODY) },
    {
      method: "POST",
      path: "/platform/workspaces/ws_conf_err/credits",
      headers: ops("ws_conf_err", NOBODY),
      body: { amount: 1, reason: "x", idempotencyKey: "k" },
    },
    // An operator with a bad request.
    { method: "POST", path: "/platform/workspaces/ws_conf_err/credits", headers: ops("ws_conf_err"), body: "{not json" },
    { method: "POST", path: "/platform/workspaces/ws_conf_err/credits", headers: ops("ws_conf_err"), body: { amount: 1 } },
    { method: "POST", path: "/platform/workspaces/ws_conf_err/credits", headers: ops("ws_conf_err"), body: { amount: 5000, reason: "x", idempotencyKey: "k" } },
    { method: "POST", path: "/platform/workspaces/ws_conf_missing/suspend", headers: ops("ws_conf_err"), body: { reason: "x" } },
    { method: "PUT", path: "/platform/workspaces/ws_conf_err/flags/no_such_flag", headers: ops("ws_conf_err"), body: { enabled: true, reason: "x" } },
    { method: "GET", path: "/platform/users?status=maybe", headers: ops("ws_conf_err") },
    { method: "POST", path: "/platform/users/usr_x/reject", headers: ops("ws_conf_err"), body: {} },
  ],
  scopeRequests: [
    { method: "GET", path: "/platform/workspaces", headers: { "x-test-user": NOBODY } },
    { method: "GET", path: "/platform/workspaces" },
    { method: "GET", path: "/platform/workspaces/ws_conf_scope" },
    { method: "GET", path: "/platform/users" },
    { method: "GET", path: "/platform/audit/pending" },
    { method: "POST", path: "/platform/workspaces/ws_conf_scope/credits", body: { amount: 1, reason: "x", idempotencyKey: "scope" } },
    { method: "POST", path: "/platform/workspaces/ws_conf_scope/suspend", body: { reason: "x" } },
    { method: "PUT", path: "/platform/workspaces/ws_conf_scope/flags/beta_ui", body: { enabled: true, reason: "x" } },
    { method: "POST", path: "/platform/users/usr_x/approve", body: { reason: "x" } },
  ],
});

// Isolation for an operator console, and racing operator writes (story 3.2).
describe("platform-admin: non-operators reach no workspace, and racing writes have one effect", () => {
  const db = env.DB as D1Like;
  const WS_A = "ws_conf_alpha";

  beforeEach(async () => {
    const tables = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'")
      .all<{ name: string }>();
    for (const { name } of tables.results ?? []) await db.prepare(`DROP TABLE IF EXISTS ${name}`).run();
    for (const key of Object.keys(migrations).sort()) await applyMigration(db, migrations[key]!);
  });

  /** Every row of workspace A in the tables platform-admin changes through its capabilities, plus the approvals. */
  async function snapshot(): Promise<string> {
    const parts: string[] = [];
    for (const t of ["mw_workspaces", "credit_wallets", "credit_ledger", "flag_overrides", "audit_events"]) {
      const col = t === "mw_workspaces" ? "id" : "workspace_id";
      parts.push(JSON.stringify((await db.prepare(`SELECT * FROM ${t} WHERE ${col} = ? ORDER BY rowid`).bind(WS_A).all()).results));
    }
    parts.push(JSON.stringify((await db.prepare("SELECT * FROM pa_user_approvals ORDER BY user_id").all()).results));
    return parts.join("\n");
  }

  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, { DB: db });

  it("a non-operator, acting as owner of workspace B, is refused 403 on every route about workspace A and changes nothing", async () => {
    // Workspace A has a wallet and an override, so a leak would have something to show.
    expect((await call("POST", `/platform/workspaces/${WS_A}/credits`, ops(WS_A), { amount: 10, reason: "seed", idempotencyKey: "seed" })).status).toBe(200);
    expect((await call("PUT", `/platform/workspaces/${WS_A}/flags/beta_ui`, ops(WS_A), { enabled: true, reason: "seed" })).status).toBe(200);
    const before = await snapshot();

    const fromB = { ...ops("ws_conf_beta", NOBODY), "x-test-role": "owner" };
    const probes: Array<[string, string, unknown?]> = [
      ["GET", "/platform/workspaces"],
      ["GET", `/platform/workspaces/${WS_A}`],
      ["GET", "/platform/users?status=pending"],
      ["GET", "/platform/audit/pending"],
      ["POST", `/platform/workspaces/${WS_A}/credits`, { amount: 999, reason: "steal", idempotencyKey: "x" }],
      ["POST", `/platform/workspaces/${WS_A}/suspend`, { reason: "x" }],
      ["POST", `/platform/workspaces/${WS_A}/unsuspend`, { reason: "x" }],
      ["PUT", `/platform/workspaces/${WS_A}/flags/beta_ui`, { enabled: false, reason: "x" }],
      ["DELETE", `/platform/workspaces/${WS_A}/flags/beta_ui`, { reason: "x" }],
      ["POST", `/platform/users/${NOBODY}/approve`, { reason: "self" }],
    ];
    for (const [method, path, body] of probes) {
      const res = await call(method, path, fromB, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: { code: "NOT_PLATFORM_OPERATOR", message: "Platform operators only" } });
      expect(text).not.toContain(WS_A);
    }
    expect(await snapshot()).toBe(before);
  });

  it("two racing grants with one idempotency key grant once and write one pending audit row", async () => {
    const grant = () => call("POST", `/platform/workspaces/${WS_A}/credits`, ops(WS_A), { amount: 7, reason: "race", idempotencyKey: "race-1" });
    const results = await Promise.all([grant(), grant(), grant()]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const bodies = (await Promise.all(results.map((r) => r.json()))) as Array<{ balanceMilli: number; auditId: string }>;
    expect(new Set(bodies.map((b) => b.auditId)).size).toBe(1);
    const wallet = await db.prepare("SELECT balance_milli FROM credit_wallets WHERE workspace_id = ?").bind(WS_A).first<{ balance_milli: number }>();
    expect(wallet?.balance_milli).toBe(7000);
    const pending = await db
      .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE workspace_id = ? AND action = 'platform.credits.grant'")
      .bind(WS_A)
      .first<{ n: number }>();
    expect(pending?.n).toBe(1);
  });

  it("racing suspensions of one workspace change it once and write one audit row", async () => {
    const suspend = () => call("POST", `/platform/workspaces/${WS_A}/suspend`, ops(WS_A), { reason: "abuse" });
    const results = await Promise.all([suspend(), suspend(), suspend()]);
    const bodies = (await Promise.all(results.map((r) => r.json()))) as Array<{ changed: boolean }>;
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(bodies.filter((b) => b.changed)).toHaveLength(1);
    const rows = await db
      .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE workspace_id = ? AND action = 'platform.workspace.suspend'")
      .bind(WS_A)
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });

  it("racing approvals of one user decide once and write one audit row", async () => {
    const approve = () => call("POST", "/platform/users/usr_conf_racer/approve", ops(WS_A), { reason: "verified" });
    const results = await Promise.all([approve(), approve(), approve()]);
    expect(results.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    for (const r of results) expect([200, 409]).toContain(r.status);
    const rows = await db
      .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'platform.user.approve' AND target_id = 'usr_conf_racer'")
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
    const approval = await db.prepare("SELECT status FROM pa_user_approvals WHERE user_id = 'usr_conf_racer'").first<{ status: string }>();
    expect(approval?.status).toBe("approved");
  });

  it("an approval repeated later changes nothing and writes no second audit row", async () => {
    const approve = () => call("POST", "/platform/users/usr_conf_again/approve", ops(WS_A), { reason: "verified" });
    expect((await approve()).status).toBe(200);
    const again = await approve();
    expect(again.status).toBe(200);
    const body = (await again.json()) as { changed: boolean; auditId: string | null; user: { status: string } };
    expect(body.changed).toBe(false);
    expect(body.auditId).toBeNull();
    expect(body.user.status).toBe("approved");
    const rows = await db
      .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'platform.user.approve' AND target_id = 'usr_conf_again'")
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });
});
