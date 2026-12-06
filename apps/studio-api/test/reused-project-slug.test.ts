import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import { app as studioApp, ensureStudioD1Schema, getStudioSandboxPlatform } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";
import { ProjectStillExistsError, purgeProjectState } from "../src/project-purge.ts";
import { sandboxDurableObjectName } from "../src/sandbox-do.ts";
import type { SandboxDoNamespace, SandboxDoRpc } from "../src/sandbox-do.ts";

// Project slugs are global (`projects.project_id` is the primary key). When an org is deleted its projects rows go, and
// another org may later create a project with the same slug. Everything Studio keeps per project is keyed by that slug:
// the Blueprint DO (named by the slug), the sandbox DO (`<slug>/<sandboxId>`) and many STUDIO_DB tables. The new
// project must start empty: none of the deleted org's blueprint, revisions, proposals, approvals, secrets, sandbox or
// history may reach it.

const studioEnv = env as unknown as StudioApiEnv;
const sandboxNamespace = studioEnv.SANDBOX_DO as unknown as SandboxDoNamespace;

async function signIn(label: string): Promise<{
  orgId: string;
  req: (path: string, init?: RequestInit) => Promise<Response>;
}> {
  const email = `reuse-${label}-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const res = await studioApp.request(
    "/api/auth/signup",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "Password12345!", name: `Reuse ${label}` }),
    },
    studioEnv,
  );
  expect(res.status, await res.clone().text()).toBe(201);
  const body = (await res.json()) as { token: string; user: { id: string } };
  const req = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${body.token}`);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    return studioApp.request(path, { ...init, headers }, studioEnv);
  };
  return { orgId: `org_personal_${body.user.id}`, req };
}

async function countRows(table: string, column: string, project: string, db = studioEnv.STUDIO_DB): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).bind(project).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

describe("a project slug reused after its org was deleted starts empty", () => {
  test("org B's blank project sees none of org A's blueprint, history, proposals, approvals, secrets or sandbox", async () => {
    await ensureStudioD1Schema(studioEnv.STUDIO_DB);
    const slug = `reuse-${crypto.randomUUID().slice(0, 8)}`;
    const marker = `leakmarker${crypto.randomUUID().slice(0, 6)}`;
    const sandboxId = `sbx-${slug}`;

    // --- Org A builds a project with content ---
    const a = await signIn("a");
    const createA = await a.req(`/api/orgs/${a.orgId}/projects`, {
      method: "POST",
      body: JSON.stringify({ project: slug, templateId: "ai-credits-saas" }),
    });
    expect(createA.status, await createA.clone().text()).toBe(201);

    const opsA = await a.req(`/api/projects/${slug}/ops`, {
      method: "POST",
      body: JSON.stringify({
        baseRevision: 1,
        summary: `${marker} summary`,
        ops: [
          {
            opId: `op-${marker}`,
            type: "add_entity",
            entity: { name: `${marker}_items`, workspaceScoped: true, fields: [{ name: "title", type: "text", required: true }] },
          },
        ],
      }),
    });
    expect(opsA.status, await opsA.clone().text()).toBe(200);

    // A pending proposal, written straight to the project's Blueprint DO.
    const blueprint = studioEnv.BLUEPRINT_DO.get(studioEnv.BLUEPRINT_DO.idFromName(slug));
    const proposalRes = await blueprint.fetch(`http://blueprint-do/proposals?project=${slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project: slug,
        orgId: a.orgId,
        baseRevision: 2,
        author: { type: "agent", id: `agent-${marker}` },
        summary: `${marker} proposal`,
        ops: [
          {
            opId: `op-prop-${marker}`,
            type: "add_entity",
            entity: { name: `${marker}_proposed`, workspaceScoped: true, fields: [{ name: "title", type: "text", required: true }] },
          },
        ],
      }),
    });
    expect(proposalRes.status, await proposalRes.clone().text()).toBe(200);

    const secretA = await a.req(`/api/projects/${slug}/secrets`, {
      method: "POST",
      body: JSON.stringify({ ref: `${marker}_key`, label: `${marker} key`, value: "sk_test_reuse_value" }),
    });
    expect(secretA.status).toBeLessThan(300);

    const nowIso = new Date().toISOString();
    await studioEnv.STUDIO_DB.prepare(
      `INSERT INTO studio_approval_requests (id, org_id, project_id, action, env, target, blueprint_rev, plan_fingerprint, status,
         requested_by_token, summary_json, created_at, expires_at)
       VALUES (?, ?, ?, 'deploy', 'production', '', 1, '', 'pending', 'tok', ?, ?, ?)`,
    )
      .bind(`apr-${marker}`, a.orgId, slug, JSON.stringify({ note: marker }), nowIso, new Date(Date.now() + 3_600_000).toISOString())
      .run();

    // A hosted sandbox (in-memory platform in this suite), and the sandbox Durable Object a deployed Studio would use.
    const deployA = await a.req(`/api/projects/${slug}/sandbox/deploy`, { method: "POST", body: JSON.stringify({ orgId: a.orgId }) });
    expect(deployA.status, await deployA.clone().text()).toBe(200);
    expect(((await deployA.json()) as { sandboxId: string }).sandboxId).toBe(sandboxId);
    const sandboxStub = sandboxNamespace.get(sandboxNamespace.idFromName(sandboxDurableObjectName(slug, sandboxId))) as unknown as SandboxDoRpc;
    const ensured = await sandboxStub.call({ op: "ensureDatabase", sandboxId }, Date.now());
    expect(ensured.ok).toBe(true);

    expect(await countRows("studio_sandboxes", "project_id", slug)).toBe(1);
    expect(await countRows("studio_secret_vault", "project_id", slug)).toBe(1);

    // --- Org A is deleted ---
    const deleteA = await a.req(`/api/orgs/${a.orgId}`, { method: "DELETE" });
    expect(deleteA.status, await deleteA.clone().text()).toBe(200);
    expect(await deleteA.json()).toMatchObject({ ok: true, deletedProjects: [slug], pendingPurges: [] });
    expect(await countRows("studio_project_purges", "project_id", slug)).toBe(0);
    // The delete itself removed the project's state; the create below would also purge any leftover.
    expect(await countRows("studio_secret_vault", "project_id", slug)).toBe(0);
    expect(await countRows("studio_sandboxes", "project_id", slug)).toBe(0);

    // --- Org B creates a blank project with the same slug ---
    const b = await signIn("b");
    const createB = await b.req(`/api/orgs/${b.orgId}/projects`, { method: "POST", body: JSON.stringify({ project: slug }) });
    expect(createB.status, await createB.clone().text()).toBe(201);
    const createdB = (await createB.json()) as { revision: number; orgId: string };
    expect(createdB.orgId).toBe(b.orgId);
    expect(createdB.revision).toBe(0);

    const projectB = await b.req(`/api/projects/${slug}`);
    expect(projectB.status, await projectB.clone().text()).toBe(200);
    const projectBody = (await projectB.json()) as { revision: number; state: { entities?: unknown[] } };
    expect(projectBody.revision).toBe(0);
    expect(projectBody.state.entities ?? []).toEqual([]);

    for (const path of [
      `/api/projects/${slug}`,
      `/api/projects/${slug}/revisions`,
      `/api/projects/${slug}/snapshots`,
      `/api/projects/${slug}/proposals`,
      `/api/projects/${slug}/approvals`,
      `/api/projects/${slug}/activity`,
      `/api/projects/${slug}/secrets`,
      `/api/projects/${slug}/sandbox`,
      `/api/projects/${slug}/export`,
      `/api/projects/${slug}/audit-logs`,
    ]) {
      const res = await b.req(path);
      expect(res.status, path).toBeLessThan(500);
      const text = await res.text();
      expect(text, `${path} leaks org A's data`).not.toContain(marker);
      expect(text, `${path} leaks org A's id`).not.toContain(a.orgId);
    }

    const sandboxB = (await (await b.req(`/api/projects/${slug}/sandbox`)).json()) as { sandbox: unknown };
    expect(sandboxB.sandbox).toBeNull();
    expect(getStudioSandboxPlatform().getWorker("px-sandboxes", sandboxId)).toBeNull();
    expect(getStudioSandboxPlatform().getDatabase(sandboxId)).toBeNull();
    const sandboxDo = await sandboxStub.call({ op: "getDatabaseHandle", sandboxId }, Date.now());
    expect(sandboxDo).toEqual({ ok: true, value: null });

    // Nothing of org A's is left under the slug in STUDIO_DB's per-project tables.
    for (const table of [
      "studio_sandboxes",
      "sandbox_deploys",
      "studio_secret_vault",
      "studio_connections_metadata",
      "studio_approval_requests",
      "deployments",
      "deployment_steps",
      "builds",
      "studio_builds",
    ]) {
      expect(await countRows(table, "project_id", slug), table).toBe(0);
    }
  });

  test("a slug left with state by a delete made before the fix (no purge marker) is purged when it is created again", async () => {
    await ensureStudioD1Schema(studioEnv.STUDIO_DB);
    const slug = `legacy-${crypto.randomUUID().slice(0, 8)}`;
    const a = await signIn("legacy-a");
    const createA = await a.req(`/api/orgs/${a.orgId}/projects`, {
      method: "POST",
      body: JSON.stringify({ project: slug, templateId: "ai-credits-saas" }),
    });
    expect(createA.status, await createA.clone().text()).toBe(201);
    // What an org delete did before the fix: only the projects row went.
    await studioEnv.STUDIO_DB.prepare("DELETE FROM projects WHERE project_id = ?").bind(slug).run();

    const b = await signIn("legacy-b");
    const createB = await b.req(`/api/orgs/${b.orgId}/projects`, { method: "POST", body: JSON.stringify({ project: slug }) });
    expect(createB.status, await createB.clone().text()).toBe(201);
    const revisions = (await (await b.req(`/api/projects/${slug}/revisions`)).json()) as { revisions: unknown[] };
    expect(revisions.revisions).toEqual([]);
    const state = (await (await b.req(`/api/projects/${slug}`)).json()) as { revision: number; state: { bricks?: unknown[]; entities?: unknown[] } };
    expect(state.revision).toBe(0);
    expect(state.state.bricks ?? []).toEqual([]);
    expect(state.state.entities ?? []).toEqual([]);
  });

  test("while a deleted project's purge is pending, a write cannot claim its slug; project create purges and clears it", async () => {
    await ensureStudioD1Schema(studioEnv.STUDIO_DB);
    const slug = `pending-${crypto.randomUUID().slice(0, 8)}`;
    const a = await signIn("pending-a");
    const createA = await a.req(`/api/orgs/${a.orgId}/projects`, {
      method: "POST",
      body: JSON.stringify({ project: slug, templateId: "ai-credits-saas" }),
    });
    expect(createA.status, await createA.clone().text()).toBe(201);
    // A delete whose purge did not finish: the project row is gone and its marker stays.
    await studioEnv.STUDIO_DB.batch([
      studioEnv.STUDIO_DB.prepare("INSERT INTO studio_project_purges (project_id, org_id, requested_at) VALUES (?, ?, ?)").bind(
        slug,
        a.orgId,
        new Date().toISOString(),
      ),
      studioEnv.STUDIO_DB.prepare("DELETE FROM projects WHERE project_id = ?").bind(slug),
    ]);

    const b = await signIn("pending-b");
    const write = await b.req(`/api/projects/${slug}/ops`, {
      method: "POST",
      body: JSON.stringify({
        baseRevision: 0,
        ops: [{ opId: "op-pending", type: "add_entity", entity: { name: "pending_items", workspaceScoped: true, fields: [{ name: "title", type: "text" }] } }],
      }),
    });
    expect(write.status, await write.clone().text()).toBe(409);
    expect(((await write.json()) as { error: { code: string } }).error.code).toBe("PROJECT_SLUG_PENDING_PURGE");
    expect(await studioEnv.STUDIO_DB.prepare("SELECT 1 AS x FROM projects WHERE project_id = ?").bind(slug).first()).toBeNull();

    const createB = await b.req(`/api/orgs/${b.orgId}/projects`, { method: "POST", body: JSON.stringify({ project: slug }) });
    expect(createB.status, await createB.clone().text()).toBe(201);
    expect(await countRows("studio_project_purges", "project_id", slug)).toBe(0);
    const state = (await (await b.req(`/api/projects/${slug}`)).json()) as { revision: number; state: { bricks?: unknown[] } };
    expect(state.revision).toBe(0);
    expect(state.state.bricks ?? []).toEqual([]);
  });

  test("a purge never touches a project that exists, and a repeated purge is a no-op", async () => {
    await ensureStudioD1Schema(studioEnv.STUDIO_DB);
    const slug = `live-${crypto.randomUUID().slice(0, 8)}`;
    const a = await signIn("live-a");
    const createA = await a.req(`/api/orgs/${a.orgId}/projects`, {
      method: "POST",
      body: JSON.stringify({ project: slug, templateId: "ai-credits-saas" }),
    });
    expect(createA.status, await createA.clone().text()).toBe(201);

    await expect(purgeProjectState(studioEnv, slug)).rejects.toBeInstanceOf(ProjectStillExistsError);
    // Another org's claim does not count as this project's own.
    await expect(purgeProjectState(studioEnv, slug, { claimedByOrgId: "org_someone_else" })).rejects.toBeInstanceOf(ProjectStillExistsError);
    const blueprint = studioEnv.BLUEPRINT_DO.get(studioEnv.BLUEPRINT_DO.idFromName(slug));
    const refused = await blueprint.fetch(`http://blueprint-do/purge?project=${slug}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: slug }),
    });
    expect(refused.status).toBe(409);
    const state = (await (await a.req(`/api/projects/${slug}`)).json()) as { revision: number; state: { bricks?: unknown[] } };
    expect(state.revision).toBe(1);
    expect((state.state.bricks ?? []).length).toBeGreaterThan(0);

    // Once the project is gone the purge runs, and running it again changes nothing.
    await studioEnv.STUDIO_DB.prepare("DELETE FROM projects WHERE project_id = ?").bind(slug).run();
    await purgeProjectState(studioEnv, slug);
    await purgeProjectState(studioEnv, slug);
    const dump = (await (await blueprint.fetch(`http://blueprint-do/sqlite-dump?project=${slug}`)).json()) as Record<string, unknown[]>;
    expect(dump.project_meta).toEqual([]);
    expect(dump.revisions).toEqual([]);
    expect(dump.snapshots).toEqual([]);
  });
});
