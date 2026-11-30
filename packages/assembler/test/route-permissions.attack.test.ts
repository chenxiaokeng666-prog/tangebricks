// Story 3.4: permission checks on the mutating routes of the segment bricks, attacked on an assembled app of those bricks
// (ROUTE_PERMISSIONS_BLUEPRINT in test/support/blueprints.ts: the outermost surface, with rbac-policy installed, so its
// permission resolver is mounted on every API route; subscription-plans is not in max-compatible) in workerd. Alice owns
// workspace A; Bob is an admin; Carol and Dave are plain members.
//   1. On every mutating route whose permission a member's role lacks, Carol is refused with 403 FORBIDDEN_PERMISSION and
//      no row anywhere changes; Bob is refused the owner-only ones the same way.
//   2. Alice makes a custom role "billing" granting subscriptions:change and assigns it to Carol: Carol may now change the
//      plan (and only that). Revoking the role brings back the 403.
//   3. When the resolver cannot read the grants, a member is refused with 503 PERMISSION_CHECK_FAILED and nothing is
//      written; a default role is still decided without the database.
import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import type { D1Like } from "@tangebricks/sdk";
import { call, joinAsMember, resetAndMigrate } from "./support/assembled-app.ts";
import type { App } from "./support/assembled-app.ts";

const entryLoaders = import.meta.glob("../../../out/route-permissions/src/index.ts") as Record<string, () => Promise<{ default: App }>>;
const app = (await Object.values(entryLoaders)[0]?.())?.default;
const sql = import.meta.glob("../../../out/route-permissions/migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const db = env.DB as unknown as D1Like;

async function api(method: string, path: string, opts: { user?: string; ws?: string; body?: unknown } = {}) {
  const { status, text } = await call(app!, method, path, opts);
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status, json, code: (json.error as { code?: string } | undefined)?.code };
}

/** Every row of every app table, to prove a refused request wrote nothing. The rate-limit counters are left out. */
async function snapshot(): Promise<string> {
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '%_fts%' AND name <> 'px_rate_limits' ORDER BY name",
    )
    .all<{ name: string }>();
  const out: Record<string, unknown[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()).results;
  return JSON.stringify(out);
}

async function setUp() {
  await resetAndMigrate(db, sql);
  const created = await api("POST", "/api/workspaces", { user: "alice", body: { name: "Workspace A" } });
  expect(created.status).toBe(201);
  const ws = (created.json.workspace as { id: string }).id;
  await joinAsMember(app!, ws, "alice", "carol");
  await joinAsMember(app!, ws, "alice", "dave");
  const invite = await api("POST", `/api/workspaces/${ws}/invites`, { user: "alice", body: { role: "admin" } });
  expect(invite.status).toBe(201);
  const accepted = await api("POST", `/api/workspaces/invites/${invite.json.token as string}/accept`, { user: "bob" });
  expect(accepted.status).toBe(200);
  // Objects for the delete routes to aim at, made by the owner.
  const key = await api("POST", "/api/api-keys", { user: "alice", ws, body: { name: "k", scopes: ["read"], role: "member" } });
  expect(key.status).toBe(201);
  const rule = await api("POST", "/api/armor/rules", { user: "alice", ws, body: { ipOrCidr: "192.0.2.7", action: "block" } });
  expect(rule.status).toBe(201);
  const pending = await api("POST", `/api/workspaces/${ws}/invites`, { user: "alice", body: { role: "member" } });
  expect(pending.status).toBe(201);
  const role = await api("POST", "/api/roles", { user: "alice", ws, body: { name: "Docs", permissions: [{ resource: "docs", action: "read" }] } });
  expect(role.status).toBe(201);
  // A free plan Carol could switch to; the read provisions the workspace's subscription before any snapshot.
  await db.prepare("INSERT INTO sub_plans (id, name, price_cents, billing_interval) VALUES ('team', 'Team', 0, 'month')").run();
  expect((await api("GET", "/api/subscriptions/current", { user: "alice", ws })).status).toBe(200);
  return {
    ws,
    keyId: (key.json.key as { id: string }).id,
    inviteToken: pending.json.token as string,
    roleId: (role.json.role as { id: string }).id,
  };
}

interface Attack {
  method: string;
  path: string;
  body?: unknown;
  /** Sent with the workspace header (the workspace-guarded routes). */
  guarded: boolean;
  permission: string;
}

function attacks(s: Awaited<ReturnType<typeof setUp>>): { member: Attack[]; ownerOnly: Attack[] } {
  const member: Attack[] = [
    { method: "POST", path: "/api/subscriptions/change", body: { planId: "team" }, guarded: true, permission: "subscriptions.change" },
    { method: "POST", path: "/api/subscriptions/cancel", body: { immediately: true }, guarded: true, permission: "subscriptions.cancel" },
    { method: "POST", path: "/api/api-keys", body: { name: "evil", scopes: ["*"], role: "member" }, guarded: true, permission: "api_keys.create" },
    { method: "DELETE", path: `/api/api-keys/${s.keyId}`, guarded: true, permission: "api_keys.revoke" },
    { method: "POST", path: "/api/armor/rules", body: { ipOrCidr: "192.0.2.8", action: "block" }, guarded: true, permission: "ip_rules.write" },
    { method: "DELETE", path: "/api/armor/rules", body: { ipOrCidr: "192.0.2.7" }, guarded: true, permission: "ip_rules.write" },
    { method: "POST", path: "/api/notifications", body: { userId: "dave", title: "t", body: "b" }, guarded: true, permission: "notifications.send" },
    { method: "PATCH", path: `/api/workspaces/${s.ws}`, body: { name: "Hijacked" }, guarded: false, permission: "workspace.rename" },
    { method: "POST", path: `/api/workspaces/${s.ws}/invites`, body: { role: "member" }, guarded: false, permission: "invites.create" },
    { method: "DELETE", path: `/api/workspaces/${s.ws}/invites/${s.inviteToken}`, guarded: false, permission: "invites.revoke" },
    { method: "DELETE", path: `/api/workspaces/${s.ws}/members/dave`, guarded: false, permission: "members.remove" },
    { method: "PATCH", path: `/api/workspaces/${s.ws}/members/dave`, body: { role: "member" }, guarded: false, permission: "members.set_role" },
  ];
  const ownerOnly: Attack[] = [
    { method: "DELETE", path: `/api/workspaces/${s.ws}`, guarded: false, permission: "workspace.delete" },
    { method: "POST", path: "/api/roles", body: { name: "Mine" }, guarded: true, permission: "roles.write" },
    { method: "POST", path: "/api/roles/assign", body: { userId: "dave", roleId: s.roleId }, guarded: true, permission: "roles.assign" },
    { method: "POST", path: "/api/roles/revoke", body: { userId: "dave", roleId: s.roleId }, guarded: true, permission: "roles.assign" },
  ];
  return { member, ownerOnly };
}

describe("route permissions on the assembled route-permissions app (story 3.4)", () => {
  test("the permission resolver is mounted on every API route", async () => {
    const entry = Object.values(
      import.meta.glob("../../../out/route-permissions/src/index.ts", { query: "?raw", import: "default", eager: true }),
    )[0] as string;
    expect(entry).toContain('app.use("/api/*", permissionResolverMiddleware);');
  });

  test("a member is refused every mutating route their role lacks, and an admin the owner-only ones; nothing is written", async () => {
    expect(app, "out/route-permissions/src/index.ts was not assembled").toBeDefined();
    const s = await setUp();
    const { member, ownerOnly } = attacks(s);
    const before = await snapshot();
    for (const [user, list] of [
      ["carol", [...member, ...ownerOnly]],
      ["bob", ownerOnly],
    ] as const) {
      for (const a of list) {
        const res = await api(a.method, a.path, { user, ...(a.guarded ? { ws: s.ws } : {}), ...(a.body !== undefined ? { body: a.body } : {}) });
        expect(res.status, `${user} ${a.method} ${a.path}`).toBe(403);
        expect(res.code, `${user} ${a.method} ${a.path}`).toBe("FORBIDDEN_PERMISSION");
        expect(String(res.json.permission).endsWith(`/${a.permission}`), String(res.json.permission)).toBe(true);
      }
    }
    expect(await snapshot()).toBe(before);
  });

  /** Alice creates a role with these grants and assigns it to `user`; returns the role id. */
  async function roleFor(ws: string, user: string, name: string, permissions: Array<[string, string]>): Promise<string> {
    const created = await api("POST", "/api/roles", {
      user: "alice",
      ws,
      body: { name, permissions: permissions.map(([resource, action]) => ({ resource, action })) },
    });
    expect(created.status, name).toBe(201);
    const id = (created.json.role as { id: string }).id;
    expect((await api("POST", "/api/roles/assign", { user: "alice", ws, body: { userId: user, roleId: id } })).status).toBe(200);
    return id;
  }
  const check = async (ws: string, user: string, permission: string) =>
    (await api("GET", `/api/policies/check?permission=${encodeURIComponent(permission)}`, { user, ws })).json.allowed as boolean;

  test("a custom role granted subscription-plans/subscriptions:change lets a member change the plan; revoking it brings back 403", async () => {
    const s = await setUp();
    expect(await check(s.ws, "carol", "subscription-plans/subscriptions.change")).toBe(false);
    const billingId = await roleFor(s.ws, "carol", "billing", [["subscription-plans/subscriptions", "change"]]);
    // /policies/check gives the answer the route gives.
    expect(await check(s.ws, "carol", "subscription-plans/subscriptions.change")).toBe(true);
    expect(await check(s.ws, "carol", "subscription-plans/subscriptions.cancel")).toBe(false);

    const changed = await api("POST", "/api/subscriptions/change", { user: "carol", ws: s.ws, body: { planId: "team" } });
    expect(changed.status).toBe(200);
    expect((changed.json.subscription as { plan_id?: string; planId?: string }).plan_id ?? (changed.json.subscription as { planId?: string }).planId).toBe(
      "team",
    );
    // The grant is for that permission only.
    const cancel = await api("POST", "/api/subscriptions/cancel", { user: "carol", ws: s.ws, body: {} });
    expect(cancel.status).toBe(403);
    expect(cancel.code).toBe("FORBIDDEN_PERMISSION");
    // Dave, a member without the role, is still refused.
    expect((await api("POST", "/api/subscriptions/change", { user: "dave", ws: s.ws, body: { planId: "free" } })).code).toBe("FORBIDDEN_PERMISSION");

    expect((await api("POST", "/api/roles/revoke", { user: "alice", ws: s.ws, body: { userId: "carol", roleId: billingId } })).status).toBe(200);
    const before = await snapshot();
    const again = await api("POST", "/api/subscriptions/change", { user: "carol", ws: s.ws, body: { planId: "free" } });
    expect(again.status).toBe(403);
    expect(again.code).toBe("FORBIDDEN_PERMISSION");
    expect(await snapshot()).toBe(before);
    expect(await check(s.ws, "carol", "subscription-plans/subscriptions.change")).toBe(false);
  });

  test("old wildcard, unqualified and other-brick grants give nothing; an exact grant of an owner-only permission gives nothing", async () => {
    const s = await setUp();
    await roleFor(s.ws, "carol", "legacy", [
      ["*", "*"],
      ["*", "delete"],
      ["subscriptions", "change"],
      ["workspace", "delete"],
    ]);
    await roleFor(s.ws, "dave", "elsewhere", [
      ["multi-workspace/subscriptions", "change"],
      ["multi-workspace/workspace", "delete"],
      ["rbac-policy/roles", "write"],
    ]);
    const before = await snapshot();
    for (const user of ["carol", "dave"]) {
      for (const [method, path, body] of [
        ["POST", "/api/subscriptions/change", { planId: "team" }],
        ["POST", "/api/armor/rules", { ipOrCidr: "192.0.2.9", action: "block" }],
        ["POST", "/api/roles", { name: "Mine" }],
      ] as const) {
        const res = await api(method, path, { user, ws: s.ws, body });
        expect(res.code, `${user} ${path}`).toBe("FORBIDDEN_PERMISSION");
      }
      for (const [method, path, body] of [
        ["DELETE", `/api/workspaces/${s.ws}`, undefined],
        ["POST", `/api/workspaces/${s.ws}/invites`, { role: "member" }],
      ] as const) {
        const res = await api(method, path, { user, ...(body ? { body } : {}) });
        expect(res.code, `${user} ${path}`).toBe("FORBIDDEN_PERMISSION");
      }
      expect(await check(s.ws, user, "multi-workspace/workspace.delete")).toBe(false);
      expect(await check(s.ws, user, "subscription-plans/subscriptions.change")).toBe(false);
    }
    expect(await snapshot()).toBe(before);
  });

  test("a member removed and invited again has none of the grants made during the earlier membership", async () => {
    const s = await setUp();
    await roleFor(s.ws, "carol", "billing", [["subscription-plans/subscriptions", "change"]]);
    expect((await api("POST", "/api/subscriptions/change", { user: "carol", ws: s.ws, body: { planId: "team" } })).status).toBe(200);
    expect((await api("DELETE", `/api/workspaces/${s.ws}/members/carol`, { user: "alice" })).status).toBe(200);
    await joinAsMember(app!, s.ws, "alice", "carol");
    const res = await api("POST", "/api/subscriptions/change", { user: "carol", ws: s.ws, body: { planId: "free" } });
    expect(res.status).toBe(403);
    expect(res.code).toBe("FORBIDDEN_PERMISSION");
    expect(await check(s.ws, "carol", "subscription-plans/subscriptions.change")).toBe(false);
  });

  test("/policies/check matches the route for owner, admin and member", async () => {
    const s = await setUp();
    for (const [user, allowed] of [
      ["alice", true],
      ["bob", true],
      ["carol", false],
    ] as const) {
      expect(await check(s.ws, user, "edge-traffic-armor/ip_rules.write"), user).toBe(allowed);
      const res = await api("POST", "/api/armor/rules", { user, ws: s.ws, body: { ipOrCidr: `192.0.2.${user.length + 20}`, action: "block" } });
      expect(res.code === "FORBIDDEN_PERMISSION", user).toBe(!allowed);
    }
    expect(await check(s.ws, "bob", "multi-workspace/workspace.delete")).toBe(false);
    expect(await check(s.ws, "alice", "multi-workspace/workspace.delete")).toBe(true);
  });

  test("when the grants cannot be read, a member gets 503 PERMISSION_CHECK_FAILED and nothing is written; a default role still passes", async () => {
    const s = await setUp();
    await db.prepare("DROP TABLE rbac_role_assignments").run();
    const before = await snapshot();
    const res = await api("POST", "/api/subscriptions/change", { user: "carol", ws: s.ws, body: { planId: "team" } });
    expect(res.status).toBe(503);
    expect(res.code).toBe("PERMISSION_CHECK_FAILED");
    const rename = await api("PATCH", `/api/workspaces/${s.ws}`, { user: "carol", body: { name: "Nope" } });
    expect(rename.status).toBe(503);
    expect(await snapshot()).toBe(before);
    const owner = await api("POST", "/api/subscriptions/change", { user: "alice", ws: s.ws, body: { planId: "team" } });
    expect(owner.status).toBe(200);
  });
});
