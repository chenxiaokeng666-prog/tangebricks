// Story 3.9: `pnpm app:audit` (scripts/app-audit.ts) and benchmark line 11's judge (scripts/lib/app-audit-check.ts), against
// a small app made of the real pieces: audit-trail's own routes and recorder on SQLite, the sdk's MCP handler with the
// tools the assembler derives, and an API-key identity that sets the caller as public-api-keys does (`apikey:<keyId>`,
// the key's workspace and role; a read key may only GET). Nothing leaves the process.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { catalog } from "../../packages/assembler/catalog.generated.ts";
import { generateOpenApiSpec } from "../../packages/assembler/src/openapi.ts";
import { deriveMcpTools } from "../../packages/assembler/src/mcp-tools.ts";
import { PX_RATE_LIMITS_DDL, applyMigration, createAppMcpHandler } from "../../packages/sdk/src/index.ts";
import type { D1Like } from "../../packages/sdk/src/index.ts";
import { auditRecorder, createAuditRoutes } from "../../bricks/audit-trail/src/index.ts";
import { openSqliteD1 } from "../lib/sqlite-d1.ts";
import { secondAgentViaMcp } from "../lib/mcp-second-agent.ts";
import { auditCliCheck } from "../lib/app-audit-check.ts";
import { auditApiKey, callsFromRows, checkBaseUrl, main } from "../app-audit.ts";

const ENTITY = { name: "books", fields: [{ name: "title", type: "text", required: true }] };
const ROUTES = [
  { method: "GET", path: "/api/books" },
  { method: "POST", path: "/api/books" },
  { method: "GET", path: "/api/books/{id}" },
  { method: "PATCH", path: "/api/books/{id}" },
  { method: "DELETE", path: "/api/books/{id}" },
];
const MIGRATIONS = ["0001_audit_trail.sql", "0002_capability_rows.sql"].map((f) =>
  readFileSync(join(import.meta.dirname, "../../bricks/audit-trail/migrations", f), "utf8"),
);
const FULL = `sk_live_${"f".repeat(48)}`;
const READ = `sk_live_${"r".repeat(48)}`;
const OTHER_WS = `sk_live_${"o".repeat(48)}`;
const ORIGIN = "https://app.example";

/** The app; `seen` records every URL the audit route was asked for. */
function makeApp() {
  const keys = new Map<string, { id: string; ws: string; scopes: string[] }>([
    [FULL, { id: "key_full", ws: "ws_a", scopes: ["*"] }],
    [READ, { id: "key_read", ws: "ws_a", scopes: ["read"] }],
    [OTHER_WS, { id: "key_other", ws: "ws_b", scopes: ["*"] }],
  ]);
  const db = openSqliteD1(":memory:") as unknown as D1Like;
  const ready = (async () => {
    await db.prepare(PX_RATE_LIMITS_DDL).run();
    for (const sql of MIGRATIONS) await applyMigration(db, sql);
  })();
  const rows = new Map<string, Record<string, unknown>>();
  const seen: string[] = [];
  const api = new Hono<{ Bindings: { DB: D1Like }; Variables: Record<string, unknown> }>();
  api.use("/api/*", async (c, next) => {
    const bearer = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const key = bearer ? keys.get(bearer) : undefined;
    if (!key) return c.json({ error: { code: "INVALID_API_KEY", message: "Invalid, expired, or revoked API key" } }, 401);
    if (!key.scopes.includes("*") && c.req.method !== "GET") return c.json({ error: { code: "API_KEY_SCOPE", message: "This API key may only read" } }, 403);
    const userId = `apikey:${key.id}`;
    c.set("user", { uid: userId });
    c.set("ctx", Object.freeze({ userId, workspaceId: key.ws, role: "member" }));
    c.set("workspace", { id: key.ws, role: "member", suspended: false });
    if (c.req.path === "/api/audit/events") seen.push(c.req.url);
    await next();
  });
  api.post("/api/books", async (c) => {
    const item = { id: randomBytes(6).toString("hex"), ...((await c.req.json()) as Record<string, unknown>) };
    rows.set(item.id, item);
    return c.json({ item }, 201);
  });
  api.get("/api/books", (c) => c.json({ items: [...rows.values()] }, 200));
  api.get("/api/books/:id", (c) => {
    const item = rows.get(c.req.param("id"));
    return item ? c.json({ item }, 200) : c.json({ error: { code: "NOT_FOUND" } }, 404);
  });
  api.route("/api", createAuditRoutes() as never);
  const env = { DB: db };
  const mcp = createAppMcpHandler({
    tools: deriveMcpTools(
      generateOpenApiSpec({ project: "p", bricks: ["multi-workspace", "dynamic-entities"], entities: [ENTITY] } as never, catalog as never),
      { routes: ROUTES },
    ),
    authenticate: async (token) => {
      const k = keys.get(token);
      return k
        ? { ok: true, caller: { keyId: k.id, workspaceId: k.ws, actorId: `apikey:${k.id}`, allowsMethod: (m) => k.scopes.includes("*") || m === "GET" } }
        : { ok: false, status: 401, code: "INVALID_API_KEY", message: "no" };
    },
    audit: auditRecorder,
    dispatch: (request) => api.fetch(request, env),
    db: () => db,
  });
  const fetch = async (request: Request): Promise<Response> => {
    await ready;
    return new URL(request.url).pathname === "/mcp" ? mcp({ req: { raw: request }, env }) : api.fetch(request, env);
  };
  return { fetch, seen };
}

async function mcpCall(fetch: (r: Request) => Promise<Response>, key: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  return (await res.json()) as { result?: { structuredContent?: { status: number; body: { item?: { id: string } } } } };
}

async function runCli(argv: string[], env: Record<string, string>, fetch: (r: Request) => Promise<Response>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, env, { out: (t) => out.push(t), err: (t) => err.push(t), fetch });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("pnpm app:audit (story 3.9)", () => {
  test("a read-only key that made 3 MCP calls: the CLI lists exactly those 3 (tool, status, time), as a table or --json, and never the key", async () => {
    const app = makeApp();
    // The full key works first (its calls must not show up in the read key's audit), then the read key makes three calls.
    const created = await mcpCall(app.fetch, FULL, "create_books", { body: { title: "Dune" } });
    const id = created.result!.structuredContent!.body.item!.id;
    await mcpCall(app.fetch, READ, "list_books", {});
    await mcpCall(app.fetch, READ, "get_books", { id });
    await mcpCall(app.fetch, READ, "create_books", { body: { title: "nope" } }); // over scope: sent, refused 403
    // A key in another workspace with the same tool names: never listed.
    await mcpCall(app.fetch, OTHER_WS, "list_books", {});

    const json = await runCli(["--json", ORIGIN], { APP_API_KEY: READ }, app.fetch);
    expect(json.code, json.err).toBe(0);
    const result = JSON.parse(json.out) as { actor: string; workspaceId: string; calls: Array<{ tool: string; status: number; time: string; result: string }> };
    expect(result.actor).toBe("apikey:key_read");
    expect(result.workspaceId).toBe("ws_a");
    expect(result.calls.map((c) => [c.tool, c.status, c.result])).toEqual([
      ["list_books", 200, "answered"],
      ["get_books", 200, "answered"],
      ["create_books", 403, "answered"],
    ]);
    expect(result.calls.every((c) => !Number.isNaN(Date.parse(c.time)))).toBe(true);
    // Only the key's own actor is ever asked for.
    expect(app.seen.length).toBeGreaterThan(0);
    expect(app.seen.every((u) => new URL(u).searchParams.get("actor") === "self")).toBe(true);

    const table = await runCli([ORIGIN], { APP_API_KEY: READ }, app.fetch);
    expect(table.code).toBe(0);
    expect(table.out).toContain("actor apikey:key_read in workspace ws_a");
    expect(table.out).toContain("3 MCP tool call(s), 0 other event(s)");
    expect(table.out).toMatch(/list_books\s+200\s+GET \/api\/books/);
    expect(table.out).toMatch(/create_books\s+403 \(over-scope\)\s+POST \/api\/books/);
    for (const text of [json.out, json.err, table.out, table.err]) {
      expect(text).not.toContain(READ);
      expect(text).not.toContain(FULL);
    }

    // The full key's own audit: its one create, nothing of the read key's.
    const full = await runCli(["--json", ORIGIN], { APP_API_KEY: FULL }, app.fetch);
    expect((JSON.parse(full.out) as { calls: Array<{ tool: string; status: number }> }).calls).toEqual([
      expect.objectContaining({ tool: "create_books", status: 201 }),
    ]);
  });

  test("an invalid key: exit 1 with a clear error, and the key is not printed", async () => {
    const app = makeApp();
    const bad = `sk_live_${"x".repeat(48)}`;
    const run = await runCli([ORIGIN], { APP_API_KEY: bad }, app.fetch);
    expect(run.code).toBe(1);
    expect(run.err).toContain("the app refused the key: it is invalid, expired or revoked (401 INVALID_API_KEY)");
    expect(run.out + run.err).not.toContain(bad);
  });

  test("http is refused except on loopback; credentials in the URL are refused; nothing is sent", async () => {
    let sent = 0;
    const counting = async () => {
      sent += 1;
      return new Response(JSON.stringify({ events: [] }), { status: 200 });
    };
    const refused = await runCli(["http://app.example"], { APP_API_KEY: READ }, counting);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("refusing http://app.example: only https is accepted, except for a loopback address");
    expect((await runCli(["ftp://app.example"], { APP_API_KEY: READ }, counting)).code).toBe(1);
    expect((await runCli(["https://user:pw@app.example"], { APP_API_KEY: READ }, counting)).code).toBe(1);
    expect(sent).toBe(0);
    for (const ok of ["http://localhost:8787", "http://127.0.0.1:8787", "http://[::1]:8787", "https://app.example"]) expect(checkBaseUrl(ok).ok, ok).toBe(true);
    expect(checkBaseUrl("http://10.0.0.1").ok).toBe(false);
    // Only localhost itself, 127.0.0.0/8 and [::1]: a *.localhost name is not loopback here.
    for (const notLoopback of ["http://app.localhost:8787", "http://localhost.evil.example", "http://128.0.0.1"])
      expect(checkBaseUrl(notLoopback).ok, notLoopback).toBe(false);
    expect(checkBaseUrl("http://127.9.8.7").ok).toBe(true);
    expect((await runCli(["http://127.0.0.1:8787"], { APP_API_KEY: READ }, counting)).code).toBe(0);
    expect(sent).toBe(1);
  });

  test("the key only ever comes from APP_API_KEY: an argument that looks like a key is refused unechoed; no key is exit 1", async () => {
    const app = makeApp();
    const asArg = await runCli([ORIGIN, READ], {}, app.fetch);
    expect(asArg.code).toBe(2);
    expect(asArg.err).toContain("refusing an API key on the command line");
    expect(asArg.err).not.toContain(READ);
    const missing = await runCli([ORIGIN], {}, app.fetch);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("APP_API_KEY is not set");
    expect((await runCli([], { APP_API_KEY: READ }, app.fetch)).code).toBe(2);
    // A key in any option or option value is refused before anything else, and never echoed or sent.
    let sent = 0;
    const counting = async (request: Request) => {
      sent += 1;
      return app.fetch(request);
    };
    for (const argv of [
      [`--api-key=${READ}`, ORIGIN],
      ["--api-key", READ, ORIGIN],
      ["--prefix", `/api/${READ}`, ORIGIN],
      [`--prefix=${READ}`, ORIGIN],
      ["--json", ORIGIN, `Bearer ${READ}`],
      [`${ORIGIN}/?k=${READ}`],
      ["--prefix", "/x/sk_live_anything", ORIGIN],
    ]) {
      const run = await runCli(argv, { APP_API_KEY: READ }, counting);
      expect(run.code, argv.join(" ")).toBe(2);
      expect(run.err).toContain("refusing an API key on the command line");
      expect(run.err + run.out).not.toContain(READ);
      expect(run.err + run.out).not.toContain("sk_live_anything");
    }
    expect(sent).toBe(0);
    // An unknown option is named, never its value; --prefix must be a plain path prefix.
    const unknown = await runCli(["--token=hunter2-secret", ORIGIN], { APP_API_KEY: READ }, counting);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("unknown option --token");
    expect(unknown.err).not.toContain("hunter2-secret");
    expect((await runCli(["-x", ORIGIN], { APP_API_KEY: READ }, counting)).err).not.toContain("hunter2");
    for (const prefix of ["/api?actor=x", "/api/../admin", "https://evil.example", "/api#x", "/a b"]) {
      const run = await runCli(["--prefix", prefix, ORIGIN], { APP_API_KEY: READ }, counting);
      expect(run.code, prefix).toBe(2);
      expect(run.err).toContain("--prefix must be a path prefix");
    }
    expect(sent).toBe(0);
    expect((await runCli(["--prefix", "/v1/api", ORIGIN], { APP_API_KEY: READ }, counting)).err).toContain("no audit route at /v1/api/audit/events");
  });

  test("an app without audit-trail (404) says so; the preview access key goes in its header and is never printed", async () => {
    const headers: Array<string | null> = [];
    const noAudit = async (request: Request) => {
      headers.push(request.headers.get("x-poc-key"));
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    };
    const run = await runCli([ORIGIN], { APP_API_KEY: READ, APP_ACCESS_KEY: "access-key-value-123" }, noAudit);
    expect(run.code).toBe(1);
    expect(run.err).toContain("the app has no audit route at /api/audit/events (is audit-trail enabled?)");
    expect(headers).toEqual(["access-key-value-123"]);
    expect(run.err).not.toContain("access-key-value-123");
  });

  /** `count` rows of one key, newest first as the route orders them; `limit` and `offset` honoured. */
  const pagedApp = (count: number, options: { actor?: (i: number) => string; overlap?: number } = {}) => {
    const rows = Array.from({ length: count }, (_, i) => ({
      id: `aud_${String(i).padStart(4, "0")}`,
      actor_id: options.actor?.(i) ?? "apikey:k",
      workspace_id: "ws",
      action: "mcp.tool_call",
      target_id: "list_books",
      created_at: new Date(Date.UTC(2026, 10, 29, 0, 0, i)).toISOString(),
      via_capability: true,
      metadata: { tool: "list_books", keyId: "k", phase: i % 2 === 0 ? "attempt" : "outcome", status: i % 2 === 0 ? undefined : 200 },
    }));
    const limits: number[] = [];
    const fetch = async (request: Request) => {
      const url = new URL(request.url);
      const limit = Number(url.searchParams.get("limit"));
      limits.push(limit);
      // `overlap` re-sends that many rows of the previous page at the start of each later one (a row arrived meanwhile).
      const offset = Math.max(0, Number(url.searchParams.get("offset")) - (Number(url.searchParams.get("offset")) > 0 ? (options.overlap ?? 0) : 0));
      return new Response(JSON.stringify({ events: rows.slice(offset, offset + limit) }), { status: 200 });
    };
    return { fetch, limits };
  };

  test("pages through the audit route; --max cuts exactly, and truncated means a row beyond --max exists", async () => {
    const all = await auditApiKey({ baseUrl: ORIGIN, key: READ, fetch: pagedApp(250).fetch });
    expect(all.ok && [all.rowsRead, all.calls.length, all.truncated]).toEqual([250, 125, false]);
    const fifty = pagedApp(80);
    const capped = await auditApiKey({ baseUrl: ORIGIN, key: READ, fetch: fifty.fetch, maxEvents: 50 });
    expect(capped.ok && [capped.rowsRead, capped.truncated]).toEqual([50, true]);
    expect(fifty.limits).toEqual([51]);
    const exact = pagedApp(100);
    const hundred = await auditApiKey({ baseUrl: ORIGIN, key: READ, fetch: exact.fetch, maxEvents: 100 });
    expect(hundred.ok && [hundred.rowsRead, hundred.truncated]).toEqual([100, false]);
    expect(exact.limits).toEqual([100, 1]);
    const over = await auditApiKey({ baseUrl: ORIGIN, key: READ, fetch: pagedApp(101).fetch, maxEvents: 100 });
    expect(over.ok && [over.rowsRead, over.truncated]).toEqual([100, true]);
    const cli = await runCli(["--json", "--max", "50", ORIGIN], { APP_API_KEY: READ }, pagedApp(80).fetch);
    expect((JSON.parse(cli.out) as { rowsRead: number; truncated: boolean }).truncated).toBe(true);
  });

  test("a row repeated across a page boundary is listed once (rows are kept by id)", async () => {
    const overlapping = await auditApiKey({ baseUrl: ORIGIN, key: READ, fetch: pagedApp(230, { overlap: 2 }).fetch });
    expect(overlapping.ok && overlapping.rowsRead).toBe(230);
    expect(overlapping.ok && overlapping.calls.length).toBe(115);
  });

  test("audit-trail older than 1.3.0 (actor=self ignored): rows of other actors are refused, never attributed to the key", async () => {
    for (const actor of [(i: number) => (i === 7 ? "usr_alice" : "apikey:k"), () => "usr_alice", (i: number) => (i < 5 ? "apikey:k" : "apikey:other")]) {
      const run = await runCli([ORIGIN], { APP_API_KEY: READ }, pagedApp(10, { actor }).fetch);
      expect(run.code).toBe(1);
      expect(run.err).toContain("this app's audit-trail is older than 1.3.0 (no actor=self); upgrade");
      expect(run.out).toBe("");
    }
    // One actor, but its MCP rows name another key: refused too.
    const otherKey = async () =>
      new Response(
        JSON.stringify({
          events: [
            {
              id: "a1",
              actor_id: "apikey:k",
              action: "mcp.tool_call",
              via_capability: true,
              created_at: "2026-11-29T00:00:00.000Z",
              metadata: { tool: "t", keyId: "x", phase: "refused" },
            },
          ],
        }),
        { status: 200 },
      );
    expect((await runCli([ORIGIN], { APP_API_KEY: READ }, otherKey)).code).toBe(1);
  });

  test("a redirect is never followed (it would carry the key): any 3xx is an error", async () => {
    const modes: string[] = [];
    for (const status of [301, 302, 307, 308]) {
      const redirecting = async (request: Request) => {
        modes.push(request.redirect);
        return new Response(null, { status, headers: { location: "https://elsewhere.example/steal" } });
      };
      const run = await runCli([ORIGIN], { APP_API_KEY: READ, APP_ACCESS_KEY: "access-key-value-123" }, redirecting);
      expect(run.code).toBe(1);
      expect(run.err).toContain(`the app answered with a redirect (${status}); refusing to follow it with the key`);
    }
    expect(new Set(modes)).toEqual(new Set(["manual"]));
  });

  test("pairing: attempt then outcome is one call; a refusal is a call never sent; an attempt alone has no outcome; rows not written by the app are ignored", () => {
    const row = (t: number, phase: string, tool: string, extra: Record<string, unknown> = {}, via = true) => ({
      action: "mcp.tool_call",
      target_id: tool,
      created_at: `2026-11-29T00:00:0${t}.000Z`,
      via_capability: via,
      metadata: { tool, phase, ...extra },
    });
    const calls = callsFromRows([
      row(3, "outcome", "get_books", { status: 404 }),
      row(1, "attempt", "get_books"),
      row(1, "outcome", "create_books", { status: 201 }),
      row(1, "attempt", "create_books"), // same instant as its outcome: still one call
      row(4, "refused", "nope", { reason: "unknown-tool" }),
      row(5, "attempt", "list_books"),
      row(6, "outcome", "forged", { status: 200 }, false),
    ]);
    expect(calls.map((c) => [c.tool, c.result, c.status, c.reason])).toEqual([
      ["get_books", "answered", 404, null],
      ["create_books", "answered", 201, null],
      ["nope", "refused", null, "unknown-tool"],
      ["list_books", "no-outcome", null, null],
    ]);
  });
});

describe("benchmark line 11: pnpm app:audit lists the calls each key made (story 3.9)", () => {
  test("pass when the second agent's full and read-only keys' calls are listed exactly", async () => {
    const app = makeApp();
    const report = await secondAgentViaMcp({ origin: ORIGIN, key: FULL, readKey: READ, fetch: app.fetch });
    expect(report.outcome, report.evidence).toBe("pass");
    expect(report.detail.calls.full.map((c) => `${c.tool} ${c.status}`)).toEqual(["create_books 201", "get_books 200"]);
    expect(report.detail.calls.readOnly.map((c) => `${c.tool} ${c.status}`)).toEqual(["create_books 403"]);
    const line11 = await auditCliCheck({
      origin: ORIGIN,
      fetch: app.fetch,
      keys: [
        { label: "full key", key: FULL, calls: report.detail.calls.full },
        { label: "read-only key", key: READ, calls: report.detail.calls.readOnly },
      ],
    });
    expect(line11.outcome, line11.evidence).toBe("pass");
    expect(line11.evidence).toContain("full key: 2 call(s) listed (create_books 201, get_books 200), the calls it made");
    expect(line11.evidence).toContain("read-only key: 1 call(s) listed (create_books 403), the calls it made");
    expect(line11.evidence).not.toContain(FULL);
  });

  test("fail when the listed calls differ from the known ones, when the key is refused, or when no call was made", async () => {
    const app = makeApp();
    await mcpCall(app.fetch, READ, "list_books", {});
    const differs = await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: [] }] });
    expect(differs.outcome).toBe("fail");
    expect(differs.evidence).toContain("read-only key: 1 call(s) listed (list_books 200), but it made 0 (none)");
    const known = [{ tool: "list_books", status: 200 }];
    expect((await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: known }] })).outcome).toBe("pass");
    const bad = `sk_live_${"z".repeat(48)}`;
    const refused = await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "full key", key: bad, calls: known }] });
    expect(refused.outcome).toBe("fail");
    expect(refused.evidence).toContain("full key: exit 1");
    expect(refused.evidence).not.toContain(bad);
    const none = await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "full key", key: FULL, calls: [] }] });
    expect(none.outcome).toBe("fail");
    expect(none.evidence).toContain("no known call to compare");
  });

  test("a call with no status back (no structured result) or whose client threw is matched by tool, whatever the audit lists", async () => {
    const app = makeApp();
    // A tool error with no structured result (invalid arguments: refused before it is sent).
    await mcpCall(app.fetch, READ, "get_books", {});
    await mcpCall(app.fetch, READ, "list_books", {});
    const loose = [
      { tool: "get_books", status: null },
      { tool: "list_books", status: 200 },
    ];
    expect((await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: loose }] })).outcome).toBe("pass");
    const thrown = [
      { tool: "get_books", status: null, attempted: true as const },
      { tool: "list_books", status: 200 },
    ];
    expect((await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: thrown }] })).outcome).toBe("pass");
    // A wildcard never stands in for another tool, and the counts must still agree.
    const wrongTool = [
      { tool: "create_books", status: null },
      { tool: "list_books", status: 200 },
    ];
    expect((await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: wrongTool }] })).outcome).toBe("fail");
    expect(
      (await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "read-only key", key: READ, calls: [{ tool: "list_books", status: 200 }] }] }))
        .outcome,
    ).toBe("fail");
  });

  test("the second agent records a call whose client throws as attempted, and line 11 still matches the rows the app wrote", async () => {
    const app = makeApp();
    const report = await secondAgentViaMcp({
      origin: ORIGIN,
      key: FULL,
      fetch: async (request) => {
        const body = request.method === "POST" ? await request.clone().text() : "";
        const answer = await app.fetch(request);
        // The app ran the call and wrote its rows; the answer never reaches the client.
        if (body.includes('"get_books"')) throw new Error("connection reset after the app answered");
        return answer;
      },
    });
    expect(report.outcome).toBe("fail");
    expect(report.detail.calls.full).toEqual([
      { tool: "create_books", status: 201 },
      { tool: "get_books", status: null, attempted: true },
    ]);
    expect(report.evidence).toContain("a tool call failed");
    const line11 = await auditCliCheck({ origin: ORIGIN, fetch: app.fetch, keys: [{ label: "full key", key: FULL, calls: report.detail.calls.full }] });
    expect(line11.outcome, line11.evidence).toBe("pass");
  });
});
