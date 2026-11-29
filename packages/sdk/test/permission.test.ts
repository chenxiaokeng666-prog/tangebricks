// Story 3.4: the sdk permission check. Without a resolver the declared default roles decide; with one, the resolver
// decides and an error refuses (503), never allows. The check reads only the verified context.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  PERMISSION_RESOLVER_VAR,
  isDefaultRoleSet,
  isDelegable,
  qualifiedPermissionId,
  parsePermissionId,
  requirePermission,
  requirePermissionMiddleware,
  type PermissionResolver,
  type PermissionTable,
  type RequestContext,
} from "../src/index.ts";

const TABLE = {
  brick: "billing-brick",
  permissions: {
    "subscriptions.change": { description: "Switch plan", defaultRoles: ["owner", "admin"] },
    "workspace.delete": { description: "Delete", defaultRoles: ["owner"] },
    "usage.record": { description: "Record usage", defaultRoles: ["owner", "admin", "member"] },
    "members.set_role": { description: "Re-role", defaultRoles: ["owner", "admin"], delegable: false },
  },
} as const satisfies PermissionTable;

type Vars = { user?: { uid: string }; ctx?: RequestContext; permissionResolver?: PermissionResolver };

/** An app whose one write route checks `permission`; the test sets the verified context and the resolver. */
function appWith(
  permission: keyof typeof TABLE.permissions,
  opts: { role?: string; user?: string | null; resolver?: PermissionResolver; noCtx?: boolean } = {},
) {
  const app = new Hono<{ Variables: Vars }>();
  let writes = 0;
  app.use("*", async (c, next) => {
    if (opts.user !== null) c.set("user", { uid: opts.user ?? "u1" });
    if (!opts.noCtx && opts.user !== null) c.set("ctx", Object.freeze({ userId: opts.user ?? "u1", workspaceId: "ws1", role: opts.role ?? "member" }));
    if (opts.resolver) c.set(PERMISSION_RESOLVER_VAR, opts.resolver);
    await next();
  });
  app.post("/write", async (c) => {
    const denied = await requirePermission(c, TABLE, permission);
    if (denied) return denied;
    // The body is read only after the check, so a refused caller gets 403, never 400.
    await c.req.json();
    writes++;
    return c.json({ ok: true }, 201);
  });
  app.post("/mw", requirePermissionMiddleware(TABLE, permission), (c) => {
    writes++;
    return c.json({ ok: true }, 201);
  });
  return { app, writes: () => writes };
}

const post = (app: Hono<{ Variables: Vars }>, path = "/write", body = "not json") => app.request(path, { method: "POST", body });
const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

describe("requirePermission without a resolver: the declared default roles decide", () => {
  it.each([
    ["owner", "subscriptions.change", 201],
    ["admin", "subscriptions.change", 201],
    ["member", "subscriptions.change", 403],
    ["owner", "workspace.delete", 201],
    ["admin", "workspace.delete", 403],
    ["member", "workspace.delete", 403],
    ["member", "usage.record", 201],
    ["guest", "usage.record", 403],
  ] as const)("%s on %s answers %i", async (role, permission, status) => {
    const { app, writes } = appWith(permission, { role });
    const res = await post(app, "/write", "{}");
    expect(res.status).toBe(status);
    if (status === 403) {
      const body = (await res.json()) as { error: { code: string; message: string }; permission: string };
      expect(body.error.code).toBe("FORBIDDEN_PERMISSION");
      expect(body.permission).toBe(`billing-brick/${permission}`);
      expect(writes()).toBe(0);
    } else expect(writes()).toBe(1);
  });

  it("refuses before reading the body: a member with a malformed body gets 403, not 400", async () => {
    const { app } = appWith("subscriptions.change", { role: "member" });
    const res = await post(app);
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FORBIDDEN_PERMISSION");
  });

  it("no session and no context is 401 UNAUTHORIZED; a session without a verified context is 403", async () => {
    const anon = appWith("usage.record", { user: null });
    const res = await post(anon.app);
    expect(res.status).toBe(401);
    expect(await codeOf(res)).toBe("UNAUTHORIZED");
    const noCtx = appWith("usage.record", { noCtx: true });
    const res2 = await post(noCtx.app);
    expect(res2.status).toBe(403);
    expect(await codeOf(res2)).toBe("FORBIDDEN_PERMISSION");
    expect(anon.writes() + noCtx.writes()).toBe(0);
  });

  it("works as middleware", async () => {
    const member = appWith("subscriptions.change", { role: "member" });
    expect((await post(member.app, "/mw")).status).toBe(403);
    const admin = appWith("subscriptions.change", { role: "admin" });
    expect((await post(admin.app, "/mw")).status).toBe(201);
    expect(member.writes()).toBe(0);
    expect(admin.writes()).toBe(1);
  });

  it("an explicit verified context (a route that read the membership itself) is used instead of ctx", async () => {
    const app = new Hono();
    app.post(
      "/x",
      async (c) => (await requirePermission(c, TABLE, "workspace.delete", { ctx: { userId: "u", workspaceId: "w", role: "owner" } })) ?? c.text("ok"),
    );
    expect((await app.request("/x", { method: "POST" })).status).toBe(200);
  });

  it("an undeclared permission refuses (500 PERMISSION_UNDECLARED), it never allows", async () => {
    const app = new Hono<{ Variables: Vars }>();
    app.use("*", async (c, next) => {
      c.set("ctx", { userId: "u", workspaceId: "w", role: "owner" });
      await next();
    });
    app.post("/x", async (c) => (await requirePermission(c, TABLE as PermissionTable, "nothing.here" as never)) ?? c.text("ok"));
    const res = await app.request("/x", { method: "POST" });
    expect(res.status).toBe(500);
    expect(await codeOf(res)).toBe("PERMISSION_UNDECLARED");
  });
});

describe("requirePermission with a resolver", () => {
  it("the resolver decides, and is asked with the verified context, the parts and the defaults", async () => {
    const asked: unknown[] = [];
    const resolver: PermissionResolver = (q) => {
      asked.push(q);
      return q.ctx.userId === "billing-member";
    };
    const granted = appWith("subscriptions.change", { role: "member", user: "billing-member", resolver });
    expect((await post(granted.app, "/write", "{}")).status).toBe(201);
    const other = appWith("subscriptions.change", { role: "member", user: "someone", resolver });
    const res = await post(other.app, "/write", "{}");
    expect(res.status).toBe(403);
    expect(await codeOf(res)).toBe("FORBIDDEN_PERMISSION");
    expect(asked[0]).toEqual({
      ctx: { userId: "billing-member", workspaceId: "ws1", role: "member" },
      brick: "billing-brick",
      permission: "subscriptions.change",
      qualified: "billing-brick/subscriptions.change",
      resource: "subscriptions",
      action: "change",
      defaultRoles: ["owner", "admin"],
      delegable: true,
    });
    expect(other.writes()).toBe(0);
  });

  it("a resolver that throws or rejects refuses with 503 PERMISSION_CHECK_FAILED; a default role is decided without it", async () => {
    for (const resolver of [
      () => {
        throw new Error("db down");
      },
      () => Promise.reject(new Error("db down")),
    ] as PermissionResolver[]) {
      const { app, writes } = appWith("subscriptions.change", { role: "member", resolver });
      const res = await post(app, "/write", "{}");
      expect(res.status).toBe(503);
      expect(await codeOf(res)).toBe("PERMISSION_CHECK_FAILED");
      expect(writes()).toBe(0);
      const owner = appWith("subscriptions.change", { role: "owner", resolver });
      expect((await post(owner.app, "/write", "{}")).status).toBe(201);
    }
  });

  it("only a literal true allows", async () => {
    const { app } = appWith("subscriptions.change", { role: "member", resolver: (() => "yes") as unknown as PermissionResolver });
    expect((await post(app, "/write", "{}")).status).toBe(403);
  });

  it("an owner-only or non-delegable permission is never extended by a resolver, which is not even asked", async () => {
    let asked = 0;
    const yes: PermissionResolver = () => {
      asked++;
      return true;
    };
    for (const [permission, role] of [
      ["workspace.delete", "admin"],
      ["workspace.delete", "member"],
      ["members.set_role", "member"],
    ] as const) {
      const { app, writes } = appWith(permission, { role, resolver: yes });
      const res = await post(app, "/write", "{}");
      expect(res.status, `${role} ${permission}`).toBe(403);
      expect(writes()).toBe(0);
    }
    expect(asked).toBe(0);
    expect(isDelegable({ defaultRoles: ["owner"] })).toBe(false);
    expect(isDelegable({ defaultRoles: ["owner", "admin"], delegable: false })).toBe(false);
    expect(isDelegable({ defaultRoles: ["owner", "admin"] })).toBe(true);
    expect(qualifiedPermissionId("billing-brick", "subscriptions.change")).toBe("billing-brick/subscriptions.change");
  });
});

describe("permission ids and default role sets", () => {
  it("parses <resource>.<action> and refuses anything else", () => {
    expect(parsePermissionId("subscriptions.change")).toEqual({ resource: "subscriptions", action: "change" });
    expect(parsePermissionId("members.set_role")).toEqual({ resource: "members", action: "set_role" });
    for (const bad of ["subscriptions", "a.b.c", "Sub.change", ".x", "x.", "a:b", "*.*"]) expect(parsePermissionId(bad)).toBeUndefined();
  });

  it("accepts the three default role sets only", () => {
    expect(isDefaultRoleSet(["owner"])).toBe(true);
    expect(isDefaultRoleSet(["admin", "owner"])).toBe(true);
    expect(isDefaultRoleSet(["owner", "admin", "member"])).toBe(true);
    expect(isDefaultRoleSet(["admin"])).toBe(false);
    expect(isDefaultRoleSet(["owner", "member"])).toBe(false);
    expect(isDefaultRoleSet(["owner", "owner"])).toBe(false);
    expect(isDefaultRoleSet([])).toBe(false);
  });
});
