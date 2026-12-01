import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import { applyMigration, type D1Like } from "@tangebricks/sdk";
import { runBrickConformance } from "@tangebricks/harness/conformance";
import m0001 from "../migrations/0001_core_auth.sql?raw";
import { createAuthRoutes, sessionMiddleware, type AuthEnv } from "../src/index.ts";

// core-auth mounted as in an assembled app: the session identity on /api/*, the routes at /api (Better Auth's basePath).
const inner = new Hono<{ Bindings: AuthEnv }>();
inner.use("/api/*", sessionMiddleware);
inner.route("/api", createAuthRoutes({ sessionDuration: 86400, authProfile: "paid" }));

// The kit calls the app with `{ DB }` only. A deployed app always has BETTER_AUTH_SECRET set (Studio generates it), so
// the test host supplies the suite's test-only value when the kit's env has none. `in` reads no binding, so the
// secret-scope check (which passes the full env behind a recording Proxy) still sees exactly what the brick touches.
const app = new Hono();
app.all("*", (c) => {
  const given = c.env as Record<string, unknown>;
  const bindings = "BETTER_AUTH_SECRET" in given ? given : { ...given, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET };
  return inner.fetch(c.req.raw, bindings);
});

const ALICE = { email: "alice@conformance.test", password: "correct-horse-battery-staple", displayName: "Alice" };

runBrickConformance({
  brickDir: "bricks/core-auth",
  app,
  // Identity is not workspace data: core-auth's four tables are global by declaration (manifest `globalTables`: a
  // user, their sessions and credentials exist before and across every workspace), and none of its routes reads or
  // takes a workspace. Tenant isolation therefore has nothing to probe, and the kit's skip records that honestly.
  globalRoutes: ["/api/auth"],
  skip: {
    CONF_TENANT_ISOLATION:
      "Global routes only (identity, /api/auth; every table is a declared global table); isolation between users is " +
      "covered by the test 'one user's session never answers for another, and signing out one user leaves the other signed in' below",
  },
  // Sign-up is the write that creates rows (user, account, session). Replaying it, with or without the header, can
  // never create a second user: the email is unique. A sign-in is not in this list on purpose: each sign-in mints a new
  // session by design (a second device signs in too).
  writeRequests: [{ method: "POST", path: "/api/auth/signup", body: ALICE }],
  // The brick's own routes. Better Auth's endpoints behind the /api/auth/* catch-all keep Better Auth's error shape
  // (`{ code, message }`) for its client library, so they are not part of this brick's error contract.
  errorRequests: [
    { method: "POST", path: "/api/auth/signup", headers: { "Content-Type": "application/json" }, body: { email: "not-an-email", password: "short" } },
    { method: "POST", path: "/api/auth/signup", headers: { "Content-Type": "application/json" }, body: "{not json" },
    { method: "POST", path: "/api/auth/signup", headers: { "Content-Type": "application/json" }, body: ALICE },
    // The same email again: 409 USER_ALREADY_EXISTS.
    { method: "POST", path: "/api/auth/signup", headers: { "Content-Type": "application/json" }, body: ALICE },
    { method: "POST", path: "/api/auth/login", headers: { "Content-Type": "application/json" }, body: { email: ALICE.email } },
    { method: "POST", path: "/api/auth/login", headers: { "Content-Type": "application/json" }, body: { email: ALICE.email, password: "wrong-password-123" } },
    { method: "GET", path: "/api/auth/me" },
    { method: "GET", path: "/api/auth/me", headers: { Authorization: "Bearer forged-token" } },
    { method: "POST", path: "/api/auth/logout" },
  ],
  scopeRequests: [
    { method: "POST", path: "/api/auth/signup", headers: { "Content-Type": "application/json" }, body: ALICE },
    { method: "POST", path: "/api/auth/login", headers: { "Content-Type": "application/json" }, body: { email: ALICE.email, password: ALICE.password } },
    { method: "GET", path: "/api/auth/me", headers: { Authorization: "Bearer some-token" } },
    { method: "POST", path: "/api/auth/logout", headers: { Authorization: "Bearer some-token" } },
    { method: "GET", path: "/api/auth/get-session" },
  ],
  // PX_ALLOWED_ORIGINS is the app's own CORS/CSRF origin allow-list (the sdk's ALLOWED_ORIGINS_ENV), read by the
  // sdk's http guard and Better Auth's trusted origins. It is host configuration every assembled app may set, not a
  // secret or binding of this brick, so it is allowed here by name; every other binding still fails the check.
  // PX_APP_BASE_URL (story 3.3, Studio binds it on deploy) is the app's public origin: since story 6.18 every auth
  // request reads it for the passkey relying party, as email links already did.
  allowedBindings: ["PX_ALLOWED_ORIGINS", "PX_APP_BASE_URL"],
});

// Racing sign-ups and isolation between users (story 3.2).
describe("core-auth: racing sign-ups and one user's session never answers for another", () => {
  const db = env.DB as D1Like;
  const testEnv = { DB: db, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET };

  beforeEach(async () => {
    for (const table of ["session", "account", "verification", "user"]) await db.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
    await applyMigration(db, m0001);
  });

  const call = async (path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    return inner.request(
      `https://app.test${path}`,
      { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) },
      testEnv,
    );
  };
  const count = async (table: string) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<{ n: number }>())?.n ?? 0);
  const signup = async (email: string) => {
    const res = await call("/api/auth/signup", { body: { email, password: "correct-horse-battery-staple" } });
    expect(res.status).toBe(201);
    return (await res.json()) as { token: string; user: { id: string; email: string } };
  };

  it("two racing sign-ups with one email make one user and one credential; the loser gets 409", async () => {
    const body = { email: "race@conformance.test", password: "correct-horse-battery-staple" };
    const [a, b] = await Promise.all([call("/api/auth/signup", { body }), call("/api/auth/signup", { body })]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(((await loser.json()) as { error: { code: string } }).error.code).toBe("USER_ALREADY_EXISTS");
    expect(await count("user")).toBe(1);
    expect(await count("account")).toBe(1);
    expect(await count("session")).toBe(1);
  });

  it("five racing sign-ups with one email (in any letter case) still make exactly one user", async () => {
    const emails = ["Burst@conformance.test", "burst@conformance.test", "BURST@conformance.test", "burst@conformance.test", "burst@Conformance.test"];
    const results = await Promise.all(emails.map((email) => call("/api/auth/signup", { body: { email, password: "correct-horse-battery-staple" } })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await count("user")).toBe(1);
    expect(await count("account")).toBe(1);
  });

  it("one user's session never answers for another, and signing out one user leaves the other signed in", async () => {
    const alice = await signup("alice2@conformance.test");
    const bob = await signup("bob2@conformance.test");
    const meA = (await (await call("/api/auth/me", { token: alice.token })).json()) as { user: { id: string; email: string } };
    const meB = (await (await call("/api/auth/me", { token: bob.token })).json()) as { user: { id: string; email: string } };
    expect(meA.user).toMatchObject({ id: alice.user.id, email: "alice2@conformance.test" });
    expect(meB.user).toMatchObject({ id: bob.user.id, email: "bob2@conformance.test" });

    expect((await call("/api/auth/logout", { method: "POST", token: alice.token })).status).toBe(200);
    const after = await call("/api/auth/me", { token: alice.token });
    expect(after.status).toBe(401);
    expect(((await after.json()) as { error: { code: string } }).error.code).toBe("INVALID_SESSION");
    expect((await call("/api/auth/me", { token: bob.token })).status).toBe(200);
  });

  it("racing sign-ins mint one session each, all for the same user", async () => {
    await signup("carol@conformance.test");
    const results = await Promise.all(
      Array.from({ length: 3 }, () => call("/api/auth/login", { body: { email: "carol@conformance.test", password: "correct-horse-battery-staple" } })),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const users = await db.prepare('SELECT DISTINCT "userId" AS u FROM "session"').all<{ u: string }>();
    expect(users.results).toHaveLength(1);
    expect(await count("session")).toBe(4);
  });

  it("every error answer of the brick's routes is { error: { code, message } }", async () => {
    const cases: Array<[Response, number, string]> = [
      [await call("/api/auth/signup", { body: { email: "x" } }), 400, "VALIDATION_ERROR"],
      [await call("/api/auth/login", { body: { email: "nobody@conformance.test", password: "whatever-123" } }), 401, "INVALID_CREDENTIALS"],
      [await call("/api/auth/me"), 401, "UNAUTHENTICATED"],
      [await call("/api/auth/me", { token: "forged" }), 401, "INVALID_SESSION"],
    ];
    for (const [res, status, code] of cases) {
      expect(res.status).toBe(status);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe(code);
      expect(typeof body.error.message).toBe("string");
    }
  });
});
