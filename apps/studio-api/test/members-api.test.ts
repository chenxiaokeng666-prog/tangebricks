// Story 11.15 (R13): the Members API. Any member lists the org's members with names and roles; only owners and admins
// see emails. An owner or admin removes a member (human-only, audited); the removed member's session loses the org and
// the MCP tokens they hold or issued in it are revoked. Removing or demoting the last owner is refused, on DELETE, PATCH
// and POST alike, and only an owner may change or remove an owner.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { D1Like } from "@tangebricks/sdk";
import { app as studioApp } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";

const rawEnv = env as unknown as StudioApiEnv;
const studioDb = rawEnv.STUDIO_DB as D1Like;

const TEST_ENV: StudioApiEnv = {
  ...rawEnv,
  BETTER_AUTH_SECRET: "studio-test-better-auth-secret-0123456789abcdef",
};

/** Every response text this file sees, so the last test can check that no secret ever left the server. */
const seenResponses: string[] = [];
const secrets: string[] = [];

async function call(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; text: string; body: Record<string, any> }> {
  const headers = new Headers();
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
    rawBody = JSON.stringify(options.body);
  }
  const res = await studioApp.fetch(
    new Request(`https://example.test${path}`, { method: options.method ?? (rawBody !== undefined ? "POST" : "GET"), headers, body: rawBody }),
    TEST_ENV,
  );
  const text = await res.text();
  seenResponses.push(text);
  return { status: res.status, text, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
}

interface Person {
  token: string;
  userId: string;
  email: string;
  name: string;
}

let counter = 0;

async function signUp(label: string): Promise<Person> {
  counter += 1;
  const email = `${label}-${counter}-${crypto.randomUUID().slice(0, 6)}@example.com`;
  const name = `${label} ${counter}`;
  const res = await call("/api/auth/signup", { body: { email, password: "MemberPassword123!", displayName: name } });
  expect(res.status).toBe(201);
  secrets.push(res.body.token as string);
  return { token: res.body.token as string, userId: (res.body.user as { id: string }).id, email, name };
}

async function orgOf(owner: Person, project: string): Promise<string> {
  const org = await call("/api/orgs", { token: owner.token, body: { name: "Members Org", slug: `members-${counter}-${crypto.randomUUID().slice(0, 6)}` } });
  expect(org.status).toBe(201);
  const orgId = org.body.id as string;
  expect((await call(`/api/orgs/${orgId}/projects`, { token: owner.token, body: { project } })).status).toBe(201);
  return orgId;
}

async function add(owner: Person, orgId: string, person: Person, role: string): Promise<void> {
  const res = await call(`/api/orgs/${orgId}/members`, { token: owner.token, body: { email: person.email, role } });
  expect(res.status, res.text).toBe(201);
}

async function issue(issuer: Person, orgId: string, projectId: string, forUserId?: string): Promise<{ token: string; id: string }> {
  const res = await call(`/api/orgs/${orgId}/mcp-tokens`, {
    token: issuer.token,
    body: { projectId, scopes: ["read", "edit"], clientName: "claude-code", ...(forUserId ? { userId: forUserId } : {}) },
  });
  expect(res.status, res.text).toBe(201);
  secrets.push(res.body.token as string);
  return { token: res.body.token as string, id: res.body.id as string };
}

async function revokedAt(tokenId: string): Promise<string | null> {
  const row = await studioDb.prepare("SELECT revoked_at FROM studio_mcp_tokens WHERE id = ?").bind(tokenId).first<{ revoked_at: string | null }>();
  return row?.revoked_at ?? null;
}

async function role(orgId: string, userId: string): Promise<string | null> {
  const row = await studioDb.prepare("SELECT role FROM studio_org_members WHERE org_id = ? AND user_id = ?").bind(orgId, userId).first<{ role: string }>();
  return row?.role ?? null;
}

async function owners(orgId: string): Promise<number> {
  const row = await studioDb.prepare("SELECT COUNT(*) AS n FROM studio_org_members WHERE org_id = ? AND role = 'owner'").bind(orgId).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function auditEntries(owner: Person, orgId: string, action: string): Promise<Array<Record<string, any>>> {
  const res = await call(`/api/orgs/${orgId}/audit-log?action=${encodeURIComponent(action)}`, { token: owner.token });
  expect(res.status).toBe(200);
  return res.body.entries as Array<Record<string, any>>;
}

interface World {
  orgA: string;
  orgB: string;
  ownerA: Person;
  ownerB: Person;
  admin: Person;
  builder: Person;
  viewer: Person;
  pA: string;
  pB: string;
}

async function world(): Promise<World> {
  const suffix = crypto.randomUUID().slice(0, 6);
  const ownerA = await signUp("owner-a");
  const ownerB = await signUp("owner-b");
  const admin = await signUp("admin");
  const builder = await signUp("builder");
  const viewer = await signUp("viewer");
  const pA = `members-pa-${suffix}`;
  const pB = `members-pb-${suffix}`;
  const orgA = await orgOf(ownerA, pA);
  const orgB = await orgOf(ownerB, pB);
  await add(ownerA, orgA, admin, "admin");
  await add(ownerA, orgA, builder, "builder");
  await add(ownerA, orgA, viewer, "viewer");
  return { orgA, orgB, ownerA, ownerB, admin, builder, viewer, pA, pB };
}

const remove = (caller: Person | { token: string }, orgId: string, userId: string) =>
  call(`/api/orgs/${orgId}/members/${userId}`, { method: "DELETE", token: caller.token });
const setRole = (caller: Person | { token: string }, orgId: string, userId: string, newRole: string) =>
  call(`/api/orgs/${orgId}/members/${userId}`, { method: "PATCH", token: caller.token, body: { role: newRole } });

describe("Story 11.15: Members API", () => {
  it("lists the org's members with names and roles, none of another org's, and emails only for owners and admins", async () => {
    const w = await world();

    for (const caller of [w.ownerA, w.admin]) {
      const res = await call(`/api/orgs/${w.orgA}/members`, { token: caller.token });
      expect(res.status, res.text).toBe(200);
      const members = res.body.members as Array<Record<string, any>>;
      expect(members.map((m) => m.userId).sort()).toEqual([w.ownerA, w.admin, w.builder, w.viewer].map((p) => p.userId).sort());
      expect(members.some((m) => m.userId === w.ownerB.userId)).toBe(false);
      const builder = members.find((m) => m.userId === w.builder.userId)!;
      expect(builder).toEqual({ userId: w.builder.userId, name: w.builder.name, email: w.builder.email, role: "builder", joinedAt: expect.any(String) });
      expect(members.find((m) => m.userId === w.ownerA.userId)).toMatchObject({ name: w.ownerA.name, email: w.ownerA.email, role: "owner" });
    }

    for (const caller of [w.builder, w.viewer]) {
      const res = await call(`/api/orgs/${w.orgA}/members`, { token: caller.token });
      expect(res.status).toBe(200);
      const members = res.body.members as Array<Record<string, any>>;
      expect(members).toHaveLength(4);
      for (const m of members) expect(Object.keys(m).sort()).toEqual(["joinedAt", "name", "role", "userId"]);
      expect(members.find((m) => m.userId === w.admin.userId)).toMatchObject({ name: w.admin.name, role: "admin" });
      // No email of anyone, anywhere in the answer.
      for (const p of [w.ownerA, w.admin, w.builder, w.viewer]) expect(res.text.includes(p.email)).toBe(false);
    }

    // Org B's list holds only B's owner.
    const listB = await call(`/api/orgs/${w.orgB}/members`, { token: w.ownerB.token });
    expect((listB.body.members as Array<{ userId: string }>).map((m) => m.userId)).toEqual([w.ownerB.userId]);
  });

  it("refuses the list to another org's owner and to an agent token, and audits both", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.pA);

    const cross = await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerB.token });
    expect(cross.status).toBe(403);
    expect(cross.body.error.code).toBe("FORBIDDEN_ORG");
    const byToken = await call(`/api/orgs/${w.orgA}/members`, { token: agent.token });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.code).toBe("FORBIDDEN_TOKEN_CALLER");
    // A malformed org id is refused without writing an audit row for it.
    expect((await call(`/api/orgs/${"o".repeat(300)}/members`, { token: w.ownerA.token })).status).toBe(403);

    const refusals = (await auditEntries(w.ownerA, w.orgA, "org.member.list")).filter((e) => e.status === "forbidden");
    expect(refusals.map((e) => (e.details as { code: string }).code).sort()).toEqual(["FORBIDDEN_ORG", "FORBIDDEN_TOKEN_CALLER"]);
    expect(refusals.find((e) => (e.details as { code: string }).code === "FORBIDDEN_ORG")).toMatchObject({ actorId: w.ownerB.userId });
  });

  it("removes a builder: their session loses the org, their tokens are revoked, and the removal is audited", async () => {
    const w = await world();
    // A token acting for the builder (issued by the owner), and one of the owner's own that must stay.
    const buildersToken = await issue(w.ownerA, w.orgA, w.pA, w.builder.userId);
    const ownersToken = await issue(w.ownerA, w.orgA, w.pA);
    expect((await call(`/api/projects/${w.pA}`, { token: w.builder.token })).status).toBe(200);
    expect((await call(`/api/projects/${w.pA}`, { token: buildersToken.token })).status).toBe(200);

    const res = await remove(w.ownerA, w.orgA, w.builder.userId);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ ok: true, userId: w.builder.userId, role: "builder", revokedTokenIds: [buildersToken.id] });
    expect(await role(w.orgA, w.builder.userId)).toBeNull();

    // The session still signs the person in, but org A is gone from it.
    const orgs = await call("/api/orgs", { token: w.builder.token });
    expect(orgs.status).toBe(200);
    expect((orgs.body.orgs as Array<{ id: string }>).some((o) => o.id === w.orgA)).toBe(false);
    expect((await call(`/api/orgs/${w.orgA}`, { token: w.builder.token })).status).toBe(403);
    expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.builder.token })).status).toBe(403);
    expect((await call(`/api/projects/${w.pA}`, { token: w.builder.token })).status).toBe(403);

    // Their token is revoked and stays revoked if they are added back; the owner's token is untouched.
    expect(await revokedAt(buildersToken.id)).not.toBeNull();
    const revokedCall = await call(`/api/projects/${w.pA}`, { token: buildersToken.token });
    expect(revokedCall.status).toBe(401);
    expect(revokedCall.body.error.code).toBe("REVOKED_MCP_TOKEN");
    expect(await revokedAt(ownersToken.id)).toBeNull();
    expect((await call(`/api/projects/${w.pA}`, { token: ownersToken.token })).status).toBe(200);
    await add(w.ownerA, w.orgA, w.builder, "builder");
    expect((await call(`/api/projects/${w.pA}`, { token: buildersToken.token })).status).toBe(401);

    const entries = (await auditEntries(w.ownerA, w.orgA, "org.member.remove")).filter((e) => e.status === "succeeded");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      actorId: w.ownerA.userId,
      targetRef: w.builder.userId,
      details: { targetUserId: w.builder.userId, role: "builder", self: false, revokedTokenIds: [buildersToken.id] },
    });

    // Removing them again: not a member any more.
    await remove(w.ownerA, w.orgA, w.builder.userId);
    const again = await remove(w.ownerA, w.orgA, w.builder.userId);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe("MEMBER_NOT_FOUND");
  });

  it("removing an admin also revokes the tokens they issued for other members, but nobody else's", async () => {
    const w = await world();
    // The admin holds the secret of a token acting for the owner; removing the admin must not leave it working.
    const issuedForOwner = await issue(w.admin, w.orgA, w.pA, w.ownerA.userId);
    const issuedForBuilder = await issue(w.admin, w.orgA, w.pA, w.builder.userId);
    const adminsOwn = await issue(w.admin, w.orgA, w.pA);
    const ownerIssued = await issue(w.ownerA, w.orgA, w.pA, w.builder.userId);
    // The same admin in another org: that org's tokens are not touched.
    await add(w.ownerB, w.orgB, w.admin, "admin");
    const inOrgB = await issue(w.admin, w.orgB, w.pB, w.ownerB.userId);

    const res = await remove(w.ownerA, w.orgA, w.admin.userId);
    expect(res.status, res.text).toBe(200);
    expect(res.body.revokedTokenIds).toEqual([issuedForOwner.id, issuedForBuilder.id, adminsOwn.id].sort());
    for (const t of [issuedForOwner, issuedForBuilder, adminsOwn]) {
      expect((await call(`/api/projects/${w.pA}`, { token: t.token })).status).toBe(401);
    }
    expect(await revokedAt(ownerIssued.id)).toBeNull();
    expect(await revokedAt(inOrgB.id)).toBeNull();
    expect((await call(`/api/projects/${w.pB}`, { token: inOrgB.token })).status).toBe(200);
  });

  it("refuses removing or demoting the last owner with ORG_LAST_OWNER on DELETE, PATCH and POST, and audits it", async () => {
    const w = await world();

    const selfRemove = await remove(w.ownerA, w.orgA, w.ownerA.userId);
    expect(selfRemove.status).toBe(409);
    expect(selfRemove.body.error.code).toBe("ORG_LAST_OWNER");
    for (const newRole of ["admin", "builder", "viewer", "editor"]) {
      const res = await setRole(w.ownerA, w.orgA, w.ownerA.userId, newRole);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("ORG_LAST_OWNER");
    }
    // POST is an upsert: re-adding the last owner with a lower role is the same demotion.
    const upsert = await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerA.token, body: { userId: w.ownerA.userId, role: "admin" } });
    expect(upsert.status).toBe(409);
    expect(upsert.body.error.code).toBe("ORG_LAST_OWNER");
    expect(await role(w.orgA, w.ownerA.userId)).toBe("owner");

    // Re-adding the owner as owner changes nothing and is fine.
    expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerA.token, body: { userId: w.ownerA.userId, role: "owner" } })).status).toBe(201);

    const refused = [
      ...(await auditEntries(w.ownerA, w.orgA, "org.member.remove")),
      ...(await auditEntries(w.ownerA, w.orgA, "org.member.update_role")),
      ...(await auditEntries(w.ownerA, w.orgA, "org.member.add")),
    ].filter((e) => e.status === "refused");
    expect(refused).toHaveLength(6);
    for (const e of refused) expect(e).toMatchObject({ targetRef: w.ownerA.userId, details: { code: "ORG_LAST_OWNER", currentRole: "owner" } });

    // With a second owner, the first may step down and then leave.
    await add(w.ownerA, w.orgA, w.admin, "owner");
    const stepDown = await setRole(w.ownerA, w.orgA, w.ownerA.userId, "admin");
    expect(stepDown.status, stepDown.text).toBe(200);
    expect(stepDown.body.member).toEqual({ orgId: w.orgA, userId: w.ownerA.userId, role: "admin" });
    const leave = await remove(w.ownerA, w.orgA, w.ownerA.userId);
    expect(leave.status, leave.text).toBe(200);
    expect(await owners(w.orgA)).toBe(1);
    const lastNow = await remove(w.admin, w.orgA, w.admin.userId);
    expect(lastNow.body.error.code).toBe("ORG_LAST_OWNER");
  });

  it("two owners removing or demoting each other at once leave the org with an owner", async () => {
    for (const mode of ["demote", "remove"] as const) {
      const w = await world();
      await add(w.ownerA, w.orgA, w.admin, "owner");
      const results = await Promise.all(
        mode === "demote"
          ? [setRole(w.ownerA, w.orgA, w.admin.userId, "builder"), setRole(w.admin, w.orgA, w.ownerA.userId, "builder")]
          : [remove(w.ownerA, w.orgA, w.ownerA.userId), remove(w.admin, w.orgA, w.admin.userId)],
      );
      // One wins. The other is refused: as the last owner (409) if both passed the first check, or, for a demotion that
      // lands second, because its caller is no longer an owner (403).
      const statuses = results.map((r) => r.status).sort();
      expect(statuses[0], `${mode}: ${results.map((r) => r.text).join(" | ")}`).toBe(200);
      expect(mode === "demote" ? [403, 409] : [409]).toContain(statuses[1]);
      expect(await owners(w.orgA)).toBe(1);
    }
  });

  it("only an owner changes or removes an owner; nobody grants a role above their own; admins manage the rest", async () => {
    const w = await world();

    for (const attempt of [
      remove(w.admin, w.orgA, w.ownerA.userId),
      setRole(w.admin, w.orgA, w.ownerA.userId, "viewer"),
      setRole(w.admin, w.orgA, w.builder.userId, "owner"),
    ]) {
      const res = await attempt;
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    }
    const upsertDemote = await call(`/api/orgs/${w.orgA}/members`, { token: w.admin.token, body: { email: w.ownerA.email, role: "builder" } });
    expect(upsertDemote.status).toBe(403);
    expect(upsertDemote.body.error.code).toBe("FORBIDDEN_ROLE");
    expect(await role(w.orgA, w.ownerA.userId)).toBe("owner");

    // An admin changes a builder's role and removes a viewer; an admin may also leave.
    const changed = await setRole(w.admin, w.orgA, w.builder.userId, "viewer");
    expect(changed.status).toBe(200);
    expect((await remove(w.admin, w.orgA, w.viewer.userId)).status).toBe(200);
    const leave = await remove(w.admin, w.orgA, w.admin.userId);
    expect(leave.status).toBe(200);
    expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.admin.token })).status).toBe(403);
    const self = (await auditEntries(w.ownerA, w.orgA, "org.member.remove")).find((e) => e.targetRef === w.admin.userId && e.status === "succeeded");
    expect(self?.details).toMatchObject({ self: true, role: "admin" });

    const forbidden = (await auditEntries(w.ownerA, w.orgA, "org.member.remove")).filter((e) => e.status === "forbidden");
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0]).toMatchObject({
      actorId: w.admin.userId,
      targetRef: w.ownerA.userId,
      details: { code: "FORBIDDEN_ROLE", currentRole: "owner", callerRole: "admin" },
    });
  });

  it("refuses builders, viewers, other orgs and agent tokens, audits each refusal, and changes nothing", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.pA);

    for (const caller of [w.builder, w.viewer]) {
      const del = await remove(caller, w.orgA, w.admin.userId);
      expect(del.status).toBe(403);
      expect(del.body.error.code).toBe("FORBIDDEN_ROLE");
      const patch = await setRole(caller, w.orgA, w.admin.userId, "viewer");
      expect(patch.status).toBe(403);
      expect(patch.body.error.code).toBe("FORBIDDEN_ROLE");
    }
    // A builder cannot even remove themselves: removal is an owner or admin action.
    expect((await remove(w.builder, w.orgA, w.builder.userId)).status).toBe(403);

    const cross = await remove(w.ownerB, w.orgA, w.builder.userId);
    expect(cross.status).toBe(403);
    expect(cross.body.error.code).toBe("FORBIDDEN_ORG");
    expect((await setRole(w.ownerB, w.orgA, w.builder.userId, "viewer")).status).toBe(403);

    // Org A's owner naming org B's owner on A's path: the same 404 as a missing member, and B is untouched.
    for (const res of [await remove(w.ownerA, w.orgA, w.ownerB.userId), await setRole(w.ownerA, w.orgA, w.ownerB.userId, "viewer")]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("MEMBER_NOT_FOUND");
    }
    expect(await role(w.orgB, w.ownerB.userId)).toBe("owner");

    for (const res of [
      await remove(agent, w.orgA, w.builder.userId),
      await setRole(agent, w.orgA, w.builder.userId, "viewer"),
      await call(`/api/orgs/${w.orgA}/members`, { token: agent.token, body: { email: w.ownerB.email, role: "viewer" } }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_TOKEN_CALLER");
    }

    expect(await role(w.orgA, w.admin.userId)).toBe("admin");
    expect(await role(w.orgA, w.builder.userId)).toBe("builder");
    expect(await role(w.orgA, w.ownerB.userId)).toBeNull();

    const removeRefusals = (await auditEntries(w.ownerA, w.orgA, "org.member.remove")).filter((e) => e.status === "forbidden");
    expect(removeRefusals.map((e) => (e.details as { code: string }).code).sort()).toEqual([
      "FORBIDDEN_ORG",
      "FORBIDDEN_ROLE",
      "FORBIDDEN_ROLE",
      "FORBIDDEN_ROLE",
      "FORBIDDEN_TOKEN_CALLER",
    ]);
    const tokenRefusal = removeRefusals.find((e) => (e.details as { code: string }).code === "FORBIDDEN_TOKEN_CALLER")!;
    expect(tokenRefusal).toMatchObject({
      actorType: "agent",
      actorId: agent.id,
      details: { tokenId: agent.id, requestedOrgId: w.orgA, targetUserId: w.builder.userId },
    });
    const patchRefusals = (await auditEntries(w.ownerA, w.orgA, "org.member.update_role")).filter((e) => e.status === "forbidden");
    expect(patchRefusals.length).toBeGreaterThanOrEqual(4);
    expect(patchRefusals.some((e) => (e.details as { code?: string }).code === "FORBIDDEN_TOKEN_CALLER")).toBe(true);
    const addRefusals = (await auditEntries(w.ownerA, w.orgA, "org.member.add")).filter((e) => e.status === "forbidden");
    expect(addRefusals.some((e) => (e.details as { code?: string }).code === "FORBIDDEN_TOKEN_CALLER")).toBe(true);
  });

  it("answers a malformed member id with 404 for an allowed caller and keeps it out of the audit log", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.pA);
    const badIds = ["x".repeat(300), "a%20b", "a.b", "%3Cscript%3E"];
    for (const bad of badIds) {
      const del = await call(`/api/orgs/${w.orgA}/members/${bad}`, { method: "DELETE", token: w.ownerA.token });
      expect(del.status).toBe(404);
      expect(del.body.error.code).toBe("MEMBER_NOT_FOUND");
      const patch = await call(`/api/orgs/${w.orgA}/members/${bad}`, { method: "PATCH", token: w.ownerA.token, body: { role: "viewer" } });
      expect(patch.status).toBe(404);
      expect((await call(`/api/orgs/${w.orgA}/members/${bad}`, { method: "DELETE", token: w.builder.token })).status).toBe(403);
      expect((await call(`/api/orgs/${w.orgA}/members/${bad}`, { method: "DELETE", token: agent.token })).status).toBe(403);
    }
    const refusals = (await auditEntries(w.ownerA, w.orgA, "org.member.remove")).filter((e) => e.status === "forbidden");
    expect(refusals).toHaveLength(badIds.length * 2);
    const auditText = JSON.stringify(refusals);
    for (const bad of badIds) expect(auditText.includes(decodeURIComponent(bad))).toBe(false);
    for (const e of refusals) expect((e.details as { targetUserId: unknown }).targetUserId).toBeNull();
  });

  it("never sent a session token, an MCP token or its hash in a members response", async () => {
    // This check reads what the earlier tests collected; it must not pass vacuously when run alone.
    expect(secrets.length).toBeGreaterThan(0);
    const memberAnswers = seenResponses.filter((text) => text.includes('"members"') || text.includes('"revokedTokenIds"') || text.includes('"member"'));
    expect(memberAnswers.length).toBeGreaterThan(5);
    for (const text of memberAnswers) {
      for (const secret of secrets) expect(text.includes(secret)).toBe(false);
      expect(/token_?hash|password/i.test(text)).toBe(false);
    }
  });
});
