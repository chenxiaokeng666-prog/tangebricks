// Story 11.12 (R11): the Agents API. An owner or admin lists the org's MCP tokens with their scopes and last use, and changes
// a token's scopes in place; both are human-only. A token's last use is written when it resolves, at most once a minute
// except for its first use. No response ever carries a token or its hash.
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@tangebricks/assembler";
import { applyMigration, splitStatements } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import studioAuthOrgsSql from "../migrations/0001_studio_auth_orgs.sql?raw";
import lastUsedSql from "../migrations/0011_mcp_token_last_used.sql?raw";
import { app as studioApp, ensureStudioD1Schema } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";

const rawEnv = env as unknown as StudioApiEnv;
const studioDb = rawEnv.STUDIO_DB as D1Like;

const TEST_ENV: StudioApiEnv = {
  ...rawEnv,
  BETTER_AUTH_SECRET: "studio-test-better-auth-secret-0123456789abcdef",
};

/** Every response text this file sees, so the last test can check that no token or hash ever left the server. */
const seenResponses: string[] = [];
const issuedTokens: string[] = [];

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

let counter = 0;

async function signUp(label: string): Promise<{ token: string; userId: string; email: string }> {
  counter += 1;
  const email = `${label}-${counter}-${crypto.randomUUID().slice(0, 6)}@example.com`;
  const res = await call("/api/auth/signup", { body: { email, password: "OwnerPassword123!", displayName: label } });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, userId: (res.body.user as { id: string }).id, email };
}

async function orgWithProjects(owner: { token: string }, projects: string[]): Promise<string> {
  const org = await call("/api/orgs", { token: owner.token, body: { name: "Agents Org", slug: `agents-${counter}-${crypto.randomUUID().slice(0, 6)}` } });
  expect(org.status).toBe(201);
  const orgId = org.body.id as string;
  for (const project of projects) {
    expect((await call(`/api/orgs/${orgId}/projects`, { token: owner.token, body: { project } })).status).toBe(201);
  }
  return orgId;
}

async function issue(owner: { token: string }, orgId: string, projectId: string, scopes: string[], clientName = "claude-code") {
  const res = await call(`/api/orgs/${orgId}/mcp-tokens`, { token: owner.token, body: { projectId, scopes, clientName } });
  expect(res.status).toBe(201);
  issuedTokens.push(res.body.token as string);
  return { token: res.body.token as string, id: res.body.id as string };
}

interface World {
  orgA: string;
  orgB: string;
  ownerA: { token: string; userId: string; email: string };
  ownerB: { token: string; userId: string; email: string };
  p1: string;
  p2: string;
  pB: string;
}

async function world(): Promise<World> {
  const suffix = crypto.randomUUID().slice(0, 6);
  const ownerA = await signUp("owner-a");
  const ownerB = await signUp("owner-b");
  const p1 = `agents-p1-${suffix}`;
  const p2 = `agents-p2-${suffix}`;
  const pB = `agents-pb-${suffix}`;
  const orgA = await orgWithProjects(ownerA, [p1, p2]);
  const orgB = await orgWithProjects(ownerB, [pB]);
  return { orgA, orgB, ownerA, ownerB, p1, p2, pB };
}

async function lastUsedAt(tokenId: string): Promise<string | null> {
  const row = await studioDb.prepare("SELECT last_used_at FROM studio_mcp_tokens WHERE id = ?").bind(tokenId).first<{ last_used_at: string | null }>();
  return row?.last_used_at ?? null;
}

async function auditEntries(owner: { token: string }, orgId: string, action: string): Promise<Array<Record<string, any>>> {
  const res = await call(`/api/orgs/${orgId}/audit-log?action=${encodeURIComponent(action)}`, { token: owner.token });
  expect(res.status).toBe(200);
  return res.body.entries as Array<Record<string, any>>;
}

const setName = (opId: string, displayName: string) => ({ ops: [{ opId, type: "set_metadata", metadata: { displayName } }], mode: "apply" });

describe("Story 11.12: Agents API", () => {
  it("lists an org's tokens with scopes and last used, none of another org's, and filters by project", async () => {
    const w = await world();
    const a1 = await issue(w.ownerA, w.orgA, w.p1, ["read", "edit"], "agent-one");
    const a2 = await issue(w.ownerA, w.orgA, w.p2, ["deploy", "read"], "agent-two");
    const b1 = await issue(w.ownerB, w.orgB, w.pB, ["read"], "agent-b");

    const list = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: w.ownerA.token });
    expect(list.status).toBe(200);
    const tokens = list.body.tokens as Array<Record<string, any>>;
    expect(tokens.map((t) => t.id).sort()).toEqual([a1.id, a2.id].sort());
    expect(tokens.some((t) => t.id === b1.id)).toBe(false);
    const two = tokens.find((t) => t.id === a2.id)!;
    expect(two).toMatchObject({
      orgId: w.orgA,
      clientName: "agent-two",
      projectId: w.p2,
      scopes: ["read", "deploy"],
      userId: w.ownerA.userId,
      userName: "owner-a",
      lastUsedAt: null,
      revokedAt: null,
    });
    expect(typeof two.createdAt).toBe("string");
    expect(Object.keys(two).sort()).toEqual(
      ["clientName", "createdAt", "id", "lastUsedAt", "orgId", "projectId", "revokedAt", "scopes", "userId", "userName", "userRole"].sort(),
    );

    const filtered = await call(`/api/orgs/${w.orgA}/mcp-tokens?projectId=${w.p1}`, { token: w.ownerA.token });
    expect(filtered.status).toBe(200);
    expect((filtered.body.tokens as Array<{ id: string }>).map((t) => t.id)).toEqual([a1.id]);

    // Another org's project filter on this org's path finds nothing.
    const crossFilter = await call(`/api/orgs/${w.orgA}/mcp-tokens?projectId=${w.pB}`, { token: w.ownerA.token });
    expect(crossFilter.body.tokens).toEqual([]);
  });

  it("sets last used on a token's first call, not again within a minute, and again after one", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.p1, ["read"]);
    expect(await lastUsedAt(agent.id)).toBeNull();

    expect((await call(`/api/projects/${w.p1}`, { token: agent.token })).status).toBe(200);
    const first = await lastUsedAt(agent.id);
    expect(first).not.toBeNull();

    expect((await call(`/api/projects/${w.p1}`, { token: agent.token })).status).toBe(200);
    expect(await lastUsedAt(agent.id)).toBe(first);

    const listed = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: w.ownerA.token });
    expect((listed.body.tokens as Array<Record<string, any>>).find((t) => t.id === agent.id)!.lastUsedAt).toBe(first);

    // Two minutes later (the stored value is moved back), the next call writes again.
    const earlier = new Date(Date.parse(first!) - 120_000).toISOString();
    await studioDb.prepare("UPDATE studio_mcp_tokens SET last_used_at = ? WHERE id = ?").bind(earlier, agent.id).run();
    expect((await call(`/api/projects/${w.p1}`, { token: agent.token })).status).toBe(200);
    const moved = await lastUsedAt(agent.id);
    expect(moved).not.toBe(earlier);
    expect(Date.parse(moved!)).toBeGreaterThanOrEqual(Date.parse(first!));

    // A token that resolves counts as used even when the route then refuses it (here: another project); a revoked token
    // does not resolve and writes nothing.
    const otherAgent = await issue(w.ownerA, w.orgA, w.p2, ["read"]);
    expect((await call(`/api/projects/${w.p1}`, { token: otherAgent.token })).status).toBe(403);
    expect(await lastUsedAt(otherAgent.id)).not.toBeNull();
    const revoked = await issue(w.ownerA, w.orgA, w.p1, ["read"]);
    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens/${revoked.id}`, { method: "DELETE", token: w.ownerA.token })).status).toBe(200);
    expect((await call(`/api/projects/${w.p1}`, { token: revoked.token })).status).toBe(401);
    expect(await lastUsedAt(revoked.id)).toBeNull();
  });

  it("narrows a token to read; its next edit call is refused and the change is audited", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.p1, ["read", "edit"], "narrow-me");

    const before = await call(`/api/projects/${w.p1}/ops`, { token: agent.token, body: setName("n-1", "Before") });
    expect(before.status, before.text).toBe(200);

    const patched = await call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, { method: "PATCH", token: w.ownerA.token, body: { scopes: ["read"] } });
    expect(patched.status, patched.text).toBe(200);
    expect(patched.body.mcpToken).toMatchObject({ id: agent.id, scopes: ["read"], projectId: w.p1, clientName: "narrow-me", revokedAt: null });

    const after = await call(`/api/projects/${w.p1}/ops`, { token: agent.token, body: setName("n-2", "After") });
    expect(after.status).toBe(403);
    expect(after.body.error.code).toBe("FORBIDDEN_ROLE");
    // Reading still works.
    expect((await call(`/api/projects/${w.p1}`, { token: agent.token })).status).toBe(200);

    // Widening again (duplicates and order do not matter) is stored in the fixed order.
    const widened = await call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, {
      method: "PATCH",
      token: w.ownerA.token,
      body: { scopes: ["edit", "read", "edit"] },
    });
    expect(widened.status).toBe(200);
    expect(widened.body.mcpToken.scopes).toEqual(["read", "edit"]);
    expect((await call(`/api/projects/${w.p1}/ops`, { token: agent.token, body: setName("n-3", "Again") })).status).toBe(200);

    const entries = await auditEntries(w.ownerA, w.orgA, "org.mcp_token.update");
    const succeeded = entries.filter((e) => e.status === "succeeded");
    expect(succeeded).toHaveLength(2);
    const narrowEntry = succeeded.find((e) => (e.details as { after: string[] }).after.join(",") === "read")!;
    expect(narrowEntry).toMatchObject({ actorType: "human", actorId: w.ownerA.userId, projectId: w.p1, targetRef: agent.id });
    expect(narrowEntry.details).toMatchObject({ tokenId: agent.id, before: ["read", "edit"], after: ["read"], projectId: w.p1 });
  });

  it("refuses an MCP-token caller and a builder on list and patch, and isolates orgs", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.p1, ["read", "edit", "deploy", "connect"]);
    const target = await issue(w.ownerA, w.orgA, w.p2, ["read", "edit"]);
    const bToken = await issue(w.ownerB, w.orgB, w.pB, ["read", "edit"]);

    // An MCP token, even with every scope, can neither list nor change tokens.
    const tokenList = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: agent.token });
    expect(tokenList.status).toBe(403);
    expect(tokenList.body.error.code).toBe("FORBIDDEN_TOKEN_CALLER");
    const tokenPatch = await call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, { method: "PATCH", token: agent.token, body: { scopes: ["read"] } });
    expect(tokenPatch.status).toBe(403);
    expect(tokenPatch.body.error.code).toBe("FORBIDDEN_TOKEN_CALLER");

    // A builder of the org gets the role refusal; a viewer too.
    for (const role of ["builder", "viewer"] as const) {
      const member = await signUp(role);
      expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerA.token, body: { email: member.email, role } })).status).toBe(201);
      const list = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: member.token });
      expect(list.status).toBe(403);
      expect(list.body.error.code).toBe("FORBIDDEN_ROLE");
      const patch = await call(`/api/orgs/${w.orgA}/mcp-tokens/${target.id}`, { method: "PATCH", token: member.token, body: { scopes: ["read"] } });
      expect(patch.status).toBe(403);
      expect(patch.body.error.code).toBe("FORBIDDEN_ROLE");
    }

    // An admin may list, and may narrow an owner's agent; adding scopes to an agent that acts for an owner is an owner's
    // call (story 11.13, the 11.15 rule), so the owner widens it.
    const admin = await signUp("admin");
    expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerA.token, body: { email: admin.email, role: "admin" } })).status).toBe(201);
    const adminList = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: admin.token });
    expect(adminList.status).toBe(200);
    expect((adminList.body.tokens as Array<{ id: string; userRole: string }>).find((t) => t.id === target.id)?.userRole).toBe("owner");
    const widen = await call(`/api/orgs/${w.orgA}/mcp-tokens/${target.id}`, {
      method: "PATCH",
      token: admin.token,
      body: { scopes: ["read", "edit", "deploy"] },
    });
    expect(widen.status).toBe(403);
    expect(widen.body.error.code).toBe("FORBIDDEN_ROLE");
    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens/${target.id}`, { method: "PATCH", token: admin.token, body: { scopes: ["read"] } })).status).toBe(200);
    expect(
      (await call(`/api/orgs/${w.orgA}/mcp-tokens/${target.id}`, { method: "PATCH", token: w.ownerA.token, body: { scopes: ["read", "edit", "deploy"] } }))
        .status,
    ).toBe(200);
    // An admin's own agent: the admin may widen it.
    const adminsAgent = await issue(admin, w.orgA, w.p1, ["read"]);
    const adminWidens = await call(`/api/orgs/${w.orgA}/mcp-tokens/${adminsAgent.id}`, {
      method: "PATCH",
      token: admin.token,
      body: { scopes: ["read", "deploy"] },
    });
    expect(adminWidens.status).toBe(200);
    expect(adminWidens.body.mcpToken.userRole).toBe("admin");

    // Another org's owner can neither list nor change org A's tokens, and org A's owner cannot reach org B's token.
    const crossList = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: w.ownerB.token });
    expect(crossList.status).toBe(403);
    expect(crossList.body.error.code).toBe("FORBIDDEN_ORG");
    const crossPatch = await call(`/api/orgs/${w.orgA}/mcp-tokens/${target.id}`, { method: "PATCH", token: w.ownerB.token, body: { scopes: ["read"] } });
    expect(crossPatch.status).toBe(403);
    expect(crossPatch.body.error.code).toBe("FORBIDDEN_ORG");
    const otherOrgsToken = await call(`/api/orgs/${w.orgA}/mcp-tokens/${bToken.id}`, { method: "PATCH", token: w.ownerA.token, body: { scopes: ["read"] } });
    expect(otherOrgsToken.status).toBe(404);
    expect(otherOrgsToken.body.error.code).toBe("MCP_TOKEN_NOT_FOUND");
    const bRow = await studioDb.prepare("SELECT scopes FROM studio_mcp_tokens WHERE id = ?").bind(bToken.id).first<{ scopes: string }>();
    expect(bRow?.scopes).toBe("read,edit");

    // Nothing reached org A's target from the refused attempts but the admin's change.
    const row = await studioDb.prepare("SELECT scopes FROM studio_mcp_tokens WHERE id = ?").bind(target.id).first<{ scopes: string }>();
    expect(row?.scopes).toBe("read,edit,deploy");

    // The refusals are audited: the token caller's in its own org, the builder's and viewer's in org A.
    const forbidden = (await auditEntries(w.ownerA, w.orgA, "org.mcp_token.update")).filter((e) => e.status === "forbidden");
    expect(forbidden.some((e) => (e.details as { code?: string }).code === "FORBIDDEN_TOKEN_CALLER")).toBe(true);
    expect(forbidden.filter((e) => ["builder", "viewer"].includes((e.details as { callerRole?: string }).callerRole ?? ""))).toHaveLength(2);
    expect(
      forbidden.some(
        (e) =>
          (e.details as { callerRole?: string; targetRole?: string }).callerRole === "admin" && (e.details as { targetRole?: string }).targetRole === "owner",
      ),
    ).toBe(true);
  });

  it("validates scopes, refuses a revoked token, and revoke keeps working", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.p1, ["read", "edit"]);
    const patch = (body: unknown) => call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, { method: "PATCH", token: w.ownerA.token, body });

    for (const scopes of [["*"], ["write"], ["read", "analytics:read"]]) {
      const res = await patch({ scopes });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("INVALID_MCP_TOKEN_SCOPE");
    }
    for (const body of [{ scopes: [] }, {}, { scopes: "read" }, { scopes: ["read"], projectId: w.p2 }, { scopes: ["read"], userId: w.ownerB.userId }]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("INVALID_MCP_TOKEN_REQUEST");
    }
    const unknown = await call(`/api/orgs/${w.orgA}/mcp-tokens/mcp_does_not_exist`, { method: "PATCH", token: w.ownerA.token, body: { scopes: ["read"] } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("MCP_TOKEN_NOT_FOUND");

    const row = await studioDb
      .prepare("SELECT scopes, project_id FROM studio_mcp_tokens WHERE id = ?")
      .bind(agent.id)
      .first<{ scopes: string; project_id: string }>();
    expect(row).toEqual({ scopes: "read,edit", project_id: w.p1 });

    const revoke = await call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, { method: "DELETE", token: w.ownerA.token });
    expect(revoke.status).toBe(200);
    expect((await call(`/api/projects/${w.p1}`, { token: agent.token })).status).toBe(401);

    const afterRevoke = await patch({ scopes: ["read", "edit", "deploy"] });
    expect(afterRevoke.status).toBe(409);
    expect(afterRevoke.body.error.code).toBe("MCP_TOKEN_REVOKED");

    const listed = await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: w.ownerA.token });
    const entry = (listed.body.tokens as Array<Record<string, any>>).find((t) => t.id === agent.id)!;
    expect(entry.revokedAt).toBe(revoke.body.revokedAt);
    expect(entry.scopes).toEqual(["read", "edit"]);
  });

  it("audits list refusals and PATCH refusals for non-members, and answers a malformed token id with 404 before any audit", async () => {
    const w = await world();
    const agent = await issue(w.ownerA, w.orgA, w.p1, ["read"]);
    const builder = await signUp("builder");
    expect((await call(`/api/orgs/${w.orgA}/members`, { token: w.ownerA.token, body: { email: builder.email, role: "builder" } })).status).toBe(201);

    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: agent.token })).status).toBe(403);
    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: builder.token })).status).toBe(403);
    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens`, { token: w.ownerB.token })).status).toBe(403);
    expect((await call(`/api/orgs/${w.orgA}/mcp-tokens/${agent.id}`, { method: "PATCH", token: w.ownerB.token, body: { scopes: ["read"] } })).status).toBe(403);

    const listRefusals = (await auditEntries(w.ownerA, w.orgA, "org.mcp_token.list")).filter((e) => e.status === "forbidden");
    expect(listRefusals.map((e) => (e.details as { code: string }).code).sort()).toEqual(["FORBIDDEN_ORG", "FORBIDDEN_ROLE", "FORBIDDEN_TOKEN_CALLER"]);
    const patchRefusals = (await auditEntries(w.ownerA, w.orgA, "org.mcp_token.update")).filter((e) => e.status === "forbidden");
    expect(patchRefusals).toHaveLength(1);
    expect(patchRefusals[0]).toMatchObject({ actorId: w.ownerB.userId, targetRef: agent.id, details: { code: "FORBIDDEN_ORG", tokenId: agent.id } });

    const badIds = ["x".repeat(300), "not-a-token", `mcp_${"a".repeat(200)}`, "mcp_a%20b"];
    for (const bad of badIds) {
      // An allowed caller gets the 404.
      const res = await call(`/api/orgs/${w.orgA}/mcp-tokens/${bad}`, { method: "PATCH", token: w.ownerA.token, body: { scopes: ["read"] } });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("MCP_TOKEN_NOT_FOUND");
      // A refused caller is refused first; its audit row carries no malformed id.
      expect((await call(`/api/orgs/${w.orgA}/mcp-tokens/${bad}`, { method: "PATCH", token: agent.token, body: { scopes: ["read"] } })).status).toBe(403);
    }
    const after = (await auditEntries(w.ownerA, w.orgA, "org.mcp_token.update")).filter((e) => e.status === "forbidden");
    expect(after).toHaveLength(1 + badIds.length);
    const auditText = JSON.stringify(after);
    for (const bad of badIds) expect(auditText.includes(decodeURIComponent(bad))).toBe(false);
    expect(
      after.filter((e) => (e.details as { code: string }).code === "FORBIDDEN_TOKEN_CALLER").every((e) => (e.details as { tokenId: unknown }).tokenId === null),
    ).toBe(true);
  });

  it("the runtime schema step adds last_used_at to a fresh database and to an old-schema one; migration 0011 is a no-op", async () => {
    expect(splitStatements(lastUsedSql)).toEqual([]);
    const columns = async () => ((await studioDb.prepare("PRAGMA table_info(studio_mcp_tokens)").all<{ name: string }>()).results ?? []).map((c) => c.name);
    const errors = vi.spyOn(console, "error");
    try {
      // Fresh: no table at all.
      await studioDb.prepare("DROP TABLE IF EXISTS studio_mcp_tokens").run();
      await ensureStudioD1Schema(studioDb);
      expect(await columns()).toEqual(expect.arrayContaining(["project_id", "last_used_at"]));

      // Old schema: the table as migration 0001 made it, then every migration up to 0011.
      await studioDb.prepare("DROP TABLE IF EXISTS studio_mcp_tokens").run();
      await applyMigration(studioDb, studioAuthOrgsSql);
      await applyMigration(studioDb, lastUsedSql);
      expect(await columns()).not.toContain("last_used_at");
      await ensureStudioD1Schema(studioDb);
      expect(await columns()).toEqual(expect.arrayContaining(["project_id", "last_used_at"]));

      // Run again: the duplicate column is expected and is not logged.
      await ensureStudioD1Schema(studioDb);
      expect(errors.mock.calls.some((args) => String(args[0]).includes("last_used_at"))).toBe(false);
    } finally {
      errors.mockRestore();
    }
  });

  it("never sent a token or its hash in any response", async () => {
    // This check reads what the earlier tests collected; it must not pass vacuously when run alone.
    expect(issuedTokens.length).toBeGreaterThan(0);
    expect(seenResponses.length).toBeGreaterThan(issuedTokens.length);
    const hashes = await Promise.all(issuedTokens.map((t) => sha256Hex(t)));
    // Issuance answers the plaintext once, by design; every other response must not.
    const issuanceAnswers = new Set(seenResponses.filter((text) => issuedTokens.some((t) => text.includes(`"token":"${t}"`))));
    for (const text of seenResponses) {
      for (const hash of hashes) expect(text.includes(hash)).toBe(false);
      expect(/token_?hash/i.test(text)).toBe(false);
      if (issuanceAnswers.has(text)) continue;
      for (const token of issuedTokens) expect(text.includes(token)).toBe(false);
    }
  });
});
