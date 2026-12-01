import { env } from "cloudflare:workers";
import { describe, expect, test, vi } from "vitest";
import { applyMigration } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import { assemble } from "../../assembler/src/index.ts";
import { catalog } from "../../assembler/catalog.generated.ts";
import { ASSET_SECURITY_HEADERS, DEMO_PATH, KEY_HEADER, createGatedWorker, isPublicRequest } from "../src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../src/worker/proof-routes.ts";
import referenceBlueprint from "../../../presets/reference-ai-saas.blueprint.json" with { type: "json" };

// Story 3.1: public app mode. A project whose identity is a real guard is deployed with `publicMode`: its own /api routes
// and GET /healthz are served without the access key, and everything the deploy adds (the signed /__px control-plane
// routes, the graph Workflow trigger, the /poc proof routes) and every other path keeps needing the key. Runs in workerd.

const KEY = "public-mode-access-key-0123456789";

function setup(publicMode: boolean) {
  const app = {
    fetch: vi.fn(
      async (request: Request) =>
        new Response(JSON.stringify({ reached: new URL(request.url).pathname }), { status: 200, headers: { "content-type": "application/json" } }),
    ),
  };
  const extra = vi.fn(async (request: Request) => (new URL(request.url).pathname.startsWith("/__px/") ? new Response("deploy route", { status: 202 }) : null));
  const worker = createGatedWorker({ app, demoHtml: "<p>demo</p>", extra, publicMode });
  const call = (path: string, init: RequestInit = {}, envOverride: Record<string, unknown> = { POC_ACCESS_KEY: KEY }) =>
    worker.fetch(new Request(`https://x.example${path}`, init), envOverride, {});
  return { app, extra, call };
}

describe("public mode: what skips the key", () => {
  test.each([
    ["GET", "/api/workspaces"],
    ["POST", "/api/auth/sign-up/email"],
    ["GET", "/api"],
    ["DELETE", "/api/api-keys/1"],
    ["GET", "/healthz"],
    ["HEAD", "/healthz"],
  ])("%s %s reaches the project without a key", async (method, path) => {
    const { app, extra, call } = setup(true);
    const res = await call(path, { method });
    expect(res.status).toBe(200);
    expect(app.fetch).toHaveBeenCalledTimes(1);
    expect(extra).not.toHaveBeenCalled();
  });

  test("the project's own routes are served even when no access key is configured", async () => {
    const { call } = setup(true);
    expect((await call("/api/workspaces", {}, {})).status).toBe(200);
    expect((await call("/readyz", {}, {})).status).toBe(503);
  });
});

describe("public mode: everything else still needs the key", () => {
  test.each([
    ["POST", WORKFLOW_RUNS_PATH],
    ["GET", "/__px/events"],
    ["GET", "/__px/data/workspaces"],
    ["POST", "/__px/runs"],
    ["GET", "/poc/wallet"],
    ["GET", "/readyz"],
    ["GET", "/openapi.json"],
    ["GET", DEMO_PATH],
    ["GET", "/"],
    ["POST", "/healthz"],
    ["GET", "/API/workspaces"],
    ["GET", "/apix"],
    ["GET", "/api.json"],
    ["GET", "//api/workspaces"],
    ["GET", "/healthz/extra"],
  ])("%s %s without a key is 401 and reaches nothing", async (method, path) => {
    const { app, extra, call } = setup(true);
    const res = await call(path, { method });
    expect(res.status).toBe(401);
    expect(app.fetch).not.toHaveBeenCalled();
    expect(extra).not.toHaveBeenCalled();
  });

  test("with the key, the deploy's routes answer as before", async () => {
    const { extra, call } = setup(true);
    const res = await call(WORKFLOW_RUNS_PATH, { method: "POST", headers: { [KEY_HEADER]: KEY } });
    expect(res.status).toBe(202);
    expect(extra).toHaveBeenCalledTimes(1);
  });

  test("the demo page is not served in public mode, with or without the key", async () => {
    const { call } = setup(true);
    expect((await call(DEMO_PATH)).status).toBe(401);
    expect(await (await call(DEMO_PATH, { headers: { [KEY_HEADER]: KEY } })).text()).not.toBe("<p>demo</p>");
  });

  test("isPublicRequest matches only /api, /api/*, exactly /mcp (story 3.8) and GET or HEAD /healthz", () => {
    const check = (method: string, path: string) => isPublicRequest(new Request(`https://x.example${path}`, { method }), new URL(`https://x.example${path}`));
    expect(check("GET", "/api/x")).toBe(true);
    expect(check("GET", "/api")).toBe(true);
    expect(check("GET", "/healthz")).toBe(true);
    expect(check("GET", "/api%2Fx")).toBe(false);
    expect(check("GET", "/readyz")).toBe(false);
    expect(check("PUT", "/healthz")).toBe(false);
    expect(check("POST", "/mcp")).toBe(true);
    expect(check("POST", "/mcp/x")).toBe(false);
    expect(check("POST", "/mcpx")).toBe(false);
  });
});

describe("without public mode (the stub identity) the gate is unchanged", () => {
  test.each(["/api/workspaces", "/healthz", "/api/auth/sign-up/email"])("%s without a key is 401", async (path) => {
    const { app, call } = setup(false);
    expect((await call(path)).status).toBe(401);
    expect(app.fetch).not.toHaveBeenCalled();
  });

  test("the demo page is still served without a key", async () => {
    const { call } = setup(false);
    expect(await (await call(DEMO_PATH)).text()).toBe("<p>demo</p>");
  });
});

// The real reference app (core-auth identity) behind the public gate: the identity guard, not the key, refuses a caller with
// no session; a cookie client signs up, signs in and creates a workspace; the deploy's routes still need the key.
type WorkerApp = { fetch(request: Request, env: unknown, ctx?: unknown): Response | Promise<Response> };
const emitted = import.meta.glob("../../../out/reference-ai-saas/src/index.ts", { eager: true }) as Record<string, { default: WorkerApp }>;
const referenceApp = Object.values(emitted)[0]?.default;
const db = env.DB as unknown as D1Like;

async function resetAndMigrate(): Promise<void> {
  for (let pass = 0; pass < 3; pass += 1) {
    const tables = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '%_fts_%'")
      .all<{ name: string }>();
    if (tables.results.length === 0) break;
    for (const row of [...tables.results].reverse()) {
      try {
        await db.prepare(`DROP TABLE IF EXISTS "${row.name}"`).run();
      } catch {
        // a parent table: dropped on the next pass
      }
    }
  }
  const assembled = assemble(referenceBlueprint, catalog);
  if (!assembled.ok) throw new Error(assembled.errors.join("; "));
  for (const [path, sql] of Object.entries(assembled.files).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (path.startsWith("migrations/")) await applyMigration(db, sql);
}

describe("the reference app in public mode (workerd, real core-auth)", () => {
  test("no key needed for the app's own routes; the identity guard refuses a caller with no session; proof and workflow routes need the key", async () => {
    expect(referenceApp, "out/reference-ai-saas was assembled by the global setup").toBeDefined();
    await resetAndMigrate();
    const extra = vi.fn(async () => new Response("deploy route", { status: 202 }));
    const worker = createGatedWorker({ app: referenceApp!, demoHtml: "", extra, publicMode: true });
    const origin = "https://ref.example";
    const send = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${origin}${path}`, init), { ...env, POC_ACCESS_KEY: KEY }, {});
    const json = (body: unknown, cookie?: string): RequestInit => ({
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });

    // brick data with no session: 401 from the identity guard (the key is not what refuses it)
    const noSession = await send("/api/workspaces");
    expect(noSession.status).toBe(401);
    expect((await send("/api/wallet")).status).toBe(401);
    expect((await send("/api/workspaces", json({ name: "x" }))).status).toBe(401);

    // liveness without a key
    expect((await send("/healthz")).status).toBe(200);

    // a cookie client, no key: sign up by emailed code (story 6.17: the reference app runs core-auth's "free" profile, so a
    // password sign-up is refused), sign in, create a workspace. The code is read from the app's outbox table.
    const email = `public-${crypto.randomUUID().slice(0, 8)}@example.test`;
    const passwordSignUp = await send("/api/auth/sign-up/email", json({ email, password: "public-mode-pass-1234", name: "Public" }));
    expect(passwordSignUp.status).toBe(403);
    const codeSent = await send("/api/auth/email-otp/send-verification-otp", json({ email, type: "sign-in" }));
    expect(codeSent.status).toBe(200);
    const mail = await db
      .prepare("SELECT body_text FROM msg_transactional_outbox WHERE recipient = ? AND kind = 'email-otp'")
      .bind(email)
      .first<{ body_text: string }>();
    const otp = /\b(\d{6})\b/.exec(mail?.body_text ?? "")?.[1] ?? "";
    expect(otp).toMatch(/^\d{6}$/);
    const signIn = await send("/api/auth/sign-in/email-otp", json({ email, otp, name: "Public" }));
    expect(signIn.status).toBe(200);
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("better-auth.session_token=");
    const created = await send("/api/workspaces", json({ name: "Public Workspace" }, cookie));
    expect(created.status).toBe(201);
    expect(((await created.json()) as { workspace: { name: string } }).workspace.name).toBe("Public Workspace");
    const listed = await send("/api/workspaces", { headers: { cookie } });
    expect(listed.status).toBe(200);

    // a cross-site cookie write is still refused (the CSRF guard is untouched)
    expect(
      (
        await send("/api/workspaces", {
          ...json({ name: "Forged" }, cookie),
          headers: { "content-type": "application/json", origin: "https://evil.example", cookie },
        })
      ).status,
    ).toBe(403);

    // the deploy's routes and the other probes still need the key, even with a valid session
    for (const [method, path] of [
      ["POST", WORKFLOW_RUNS_PATH],
      ["GET", "/__px/events"],
      ["GET", "/poc/wallet"],
      ["GET", "/readyz"],
      ["GET", "/openapi.json"],
    ] as const) {
      const res = await send(path, { method, headers: { cookie } });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(extra).not.toHaveBeenCalled();
  });
});

describe("public mode: static assets are served through the gate with the security headers", () => {
  function withAssets(files: Record<string, { body: string; headers?: Record<string, string> }>) {
    const app = { fetch: vi.fn(async () => new Response("app", { status: 200 })) };
    const extra = vi.fn(async () => null);
    const ASSETS = {
      fetch: vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        const file = files[path === "/" ? "/index.html" : path];
        return file
          ? new Response(file.body, { status: 200, headers: { "content-type": "text/html", ...file.headers } })
          : new Response("not found", { status: 404 });
      }),
    };
    const worker = createGatedWorker({ app, demoHtml: "", extra, publicMode: true });
    const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://x.example${path}`, init), { POC_ACCESS_KEY: KEY, ASSETS }, {});
    return { app, extra, ASSETS, call };
  }

  test("GET / is the asset, with frame-ancestors 'none', nosniff and a referrer policy", async () => {
    const { app, call } = withAssets({ "/index.html": { body: "<h1>hi</h1>" } });
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>hi</h1>");
    expect(res.headers.get("content-security-policy")).toBe(ASSET_SECURITY_HEADERS["content-security-policy"]);
    expect(res.headers.get("content-security-policy")).toMatch(/frame-ancestors 'none'/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(app.fetch).not.toHaveBeenCalled();
  });

  test("an asset's own CSP is kept, with frame-ancestors 'none' added when it lacks one; nosniff and referrer policy cannot be removed", async () => {
    const { call } = withAssets({
      "/own.html": {
        body: "x",
        headers: { "content-security-policy": "default-src 'self' https://cdn.example", "x-content-type-options": "", "referrer-policy": "unsafe-url" },
      },
    });
    const res = await call("/own.html");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'self' https://cdn.example; frame-ancestors 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  test("no asset there: the key check, as before; key-only paths are never looked up as assets; /api still reaches the app", async () => {
    const { ASSETS, app, call } = withAssets({ "/index.html": { body: "x" }, "/readyz": { body: "shadow" } });
    expect((await call("/missing.html")).status).toBe(401);
    expect((await call("/readyz")).status).toBe(401);
    expect((await call("/__px/events")).status).toBe(401);
    expect(ASSETS.fetch.mock.calls.map(([r]) => new URL((r as Request).url).pathname)).toEqual(["/missing.html"]);
    expect((await call("/api/workspaces")).status).toBe(200);
    expect(app.fetch).toHaveBeenCalledTimes(1);
    expect((await call("/", { method: "POST" })).status).toBe(401);
  });

  test("without public mode the ASSETS binding is never consulted", async () => {
    const ASSETS = { fetch: vi.fn(async () => new Response("x")) };
    const worker = createGatedWorker({ app: { fetch: async () => new Response("app") }, demoHtml: "<p>demo</p>" });
    expect((await worker.fetch(new Request("https://x.example/"), { POC_ACCESS_KEY: KEY, ASSETS }, {})).status).toBe(401);
    expect(ASSETS.fetch).not.toHaveBeenCalled();
  });
});
