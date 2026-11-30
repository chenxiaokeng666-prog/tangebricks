import { env } from "cloudflare:workers";
import { Hono, type MiddlewareHandler } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigration, type D1Like } from "@tangebricks/sdk";
import { runBrickConformance } from "@tangebricks/harness/conformance";
import { conformanceContext } from "../../multi-workspace/test/support/conformance-context.ts";
import m0001 from "../migrations/0001_metered_usage.sql?raw";
import m0002 from "../migrations/0002_workspace_scoped_idempotency.sql?raw";
import { createMeteringRoutes, getCurrentWindow } from "../src/index.ts";

/**
 * The meter catalog is global and written only by a platform operator (POST /meters). In an assembled app the operator
 * defines the meters once, before any workspace sends usage; this stands in for that, so every kit write is a real
 * ingest against a defined meter and not a 400 for an unknown one.
 */
const operatorDefinedMeters: MiddlewareHandler = async (c, next) => {
  const db = (c.env as { DB: D1Like }).DB;
  await db.prepare("INSERT OR IGNORE INTO meter_definitions (key, name, aggregation) VALUES ('api_calls', 'API calls', 'sum')").run();
  return await next();
};

// The routes read the workspace from the verified context only; conformanceContext stands in for the identity and
// workspace middleware.
const app = new Hono();
app.use("*", conformanceContext());
app.use("*", operatorDefinedMeters);
app.route("/", createMeteringRoutes());

runBrickConformance({
  brickDir: "bricks/metered-usage",
  app,
  // GET/POST /meters is the platform-wide meter catalog (manifest globalTables: meter_definitions): every workspace reads
  // the same meters, and only a platform operator writes them (tested below and in metering.test.ts).
  globalRoutes: ["/meters"],
  // PX_PLATFORM_OPERATORS is the host's platform operator list, read by the sdk's platformOperatorRefusal on POST /meters.
  // It is platform configuration every app may set, not a secret of this brick.
  allowedBindings: ["PX_PLATFORM_OPERATORS"],
  seed: async (db, { workspaceA, workspaceB }) => {
    await db.prepare("INSERT OR IGNORE INTO meter_definitions (key, name, aggregation) VALUES ('api_calls', 'API calls', 'sum')").run();
    const window = getCurrentWindow();
    // Different totals in A and B, so B's own summary can be told from a leak of A's.
    await db
      .prepare("INSERT OR IGNORE INTO meter_events (id, workspace_id, meter_key, value, idempotency_key) VALUES ('evt_conf_a', ?, 'api_calls', 40, 'seed-a')")
      .bind(workspaceA)
      .run();
    await db
      .prepare("INSERT OR IGNORE INTO meter_aggregates (workspace_id, meter_key, window_period, total_value, event_count) VALUES (?, 'api_calls', ?, 40, 1)")
      .bind(workspaceA, window)
      .run();
    await db
      .prepare("INSERT OR IGNORE INTO meter_aggregates (workspace_id, meter_key, window_period, total_value, event_count) VALUES (?, 'api_calls', ?, 3, 1)")
      .bind(workspaceB, window)
      .run();
  },
  testRequests: [
    { method: "GET", path: "/usage?workspaceId=ws_conf_alpha" },
    // B names A's workspace in the body; the event must land in B's own verified workspace, and A's usage stays as it was.
    { method: "POST", path: "/events", body: { workspaceId: "ws_conf_alpha", meterKey: "api_calls", value: 5 } },
    // B replays A's own idempotency key: keys belong to a workspace, so this is B's event and never A's duplicate.
    { method: "POST", path: "/events", body: { workspaceId: "ws_conf_alpha", meterKey: "api_calls", value: 40, idempotencyKey: "seed-a" } },
  ],
  writeRequests: [{ method: "POST", path: "/events", body: { meterKey: "api_calls", value: 2 } }],
  errorRequests: [
    // No identity or workspace.
    { method: "GET", path: "/usage" },
    { method: "POST", path: "/events", body: { meterKey: "api_calls" } },
    { method: "POST", path: "/meters", body: { key: "k", name: "n" } },
    // A signed-in caller with a bad request.
    { method: "POST", path: "/events", headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" }, body: "{not json" },
    {
      method: "POST",
      path: "/events",
      headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" },
      body: { meterKey: "api_calls", value: -1 },
    },
    { method: "POST", path: "/events", headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" }, body: { meterKey: "no_such_meter" } },
    {
      method: "POST",
      path: "/events",
      headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json", "Idempotency-Key": "a" },
      body: { meterKey: "api_calls", idempotencyKey: "b" },
    },
    // A workspace owner who is not a platform operator cannot write the global catalog.
    { method: "POST", path: "/meters", headers: { "x-workspace-id": "ws_conf_err", "Content-Type": "application/json" }, body: { key: "k", name: "n" } },
  ],
});

// Concurrency and idempotency of the write path (story 3.2).
describe("metered-usage: racing writes and the Idempotency-Key header", () => {
  const db = env.DB as D1Like;
  const WS = "ws_conf_race";

  beforeEach(async () => {
    await db.prepare("DROP TABLE IF EXISTS meter_aggregates").run();
    await db.prepare("DROP TABLE IF EXISTS meter_events").run();
    await db.prepare("DROP TABLE IF EXISTS meter_definitions").run();
    await applyMigration(db, m0001);
    await applyMigration(db, m0002);
  });

  const post = async (body: unknown, headers: Record<string, string> = {}, ws = WS) =>
    app.request(
      "/events",
      { method: "POST", headers: { "Content-Type": "application/json", "x-workspace-id": ws, ...headers }, body: JSON.stringify(body) },
      { DB: db },
    );
  const total = async (ws = WS) =>
    (await db
      .prepare("SELECT total_value, event_count FROM meter_aggregates WHERE workspace_id = ? AND meter_key = 'api_calls'")
      .bind(ws)
      .first<{ total_value: number; event_count: number }>()) ?? { total_value: 0, event_count: 0 };
  const events = async (ws = WS) =>
    Number((await db.prepare("SELECT COUNT(*) AS n FROM meter_events WHERE workspace_id = ?").bind(ws).first<{ n: number }>())?.n ?? 0);

  it("two racing POSTs with one Idempotency-Key header record one event and count it once", async () => {
    const [a, b] = await Promise.all([
      post({ meterKey: "api_calls", value: 7 }, { "Idempotency-Key": "race-1" }),
      post({ meterKey: "api_calls", value: 7 }, { "Idempotency-Key": "race-1" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const ja = (await a.json()) as { eventId: string };
    const jb = (await b.json()) as { eventId: string };
    expect(ja.eventId).toBe(jb.eventId);
    expect(await events()).toBe(1);
    expect(await total()).toEqual({ total_value: 7, event_count: 1 });
  });

  it("ten racing POSTs with one key still count once", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => post({ meterKey: "api_calls", value: 3 }, { "Idempotency-Key": "burst" })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(9);
    expect(await total()).toEqual({ total_value: 3, event_count: 1 });
  });

  it("the header and the body's idempotencyKey are the same key", async () => {
    expect((await post({ meterKey: "api_calls", value: 4, idempotencyKey: "same" })).status).toBe(201);
    const replay = await post({ meterKey: "api_calls", value: 4 }, { "Idempotency-Key": "same" });
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { duplicate: boolean }).duplicate).toBe(true);
    expect(await total()).toEqual({ total_value: 4, event_count: 1 });
  });

  it("the same key with a different value is refused with 409 and counts nothing", async () => {
    expect((await post({ meterKey: "api_calls", value: 4 }, { "Idempotency-Key": "k-reuse" })).status).toBe(201);
    const res = await post({ meterKey: "api_calls", value: 400 }, { "Idempotency-Key": "k-reuse" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await total()).toEqual({ total_value: 4, event_count: 1 });
  });

  it("a header and body key that disagree are a 400 and record nothing", async () => {
    const res = await post({ meterKey: "api_calls", idempotencyKey: "body-key" }, { "Idempotency-Key": "header-key" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
    expect(await events()).toBe(0);
  });

  it("a key belongs to its workspace: the same header key in another workspace is a different event", async () => {
    expect((await post({ meterKey: "api_calls", value: 1 }, { "Idempotency-Key": "shared" })).status).toBe(201);
    expect((await post({ meterKey: "api_calls", value: 1 }, { "Idempotency-Key": "shared" }, "ws_conf_other")).status).toBe(201);
    expect(await events()).toBe(1);
    expect(await events("ws_conf_other")).toBe(1);
  });

  it("racing events without a key all count (no lost update)", async () => {
    await Promise.all(Array.from({ length: 8 }, () => post({ meterKey: "api_calls", value: 2 })));
    expect(await total()).toEqual({ total_value: 16, event_count: 8 });
  });

  it("an event names its workspace only through the verified context: a body workspaceId is ignored", async () => {
    expect((await post({ meterKey: "api_calls", value: 9, workspaceId: "ws_conf_victim" })).status).toBe(201);
    expect(await events("ws_conf_victim")).toBe(0);
    expect(await total()).toEqual({ total_value: 9, event_count: 1 });
  });
});
