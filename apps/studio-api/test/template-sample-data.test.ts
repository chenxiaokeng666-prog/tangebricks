// Story 8.12: template sample data in the sandbox. A starter template's sample rows are written into the sandbox
// database on the project's first sandbox deploy, so Try your app's sample request returns real rows.
//
//   every template           -> rows that fit its own entity, in one workspace, no secret-looking field
//   first sandbox deploy     -> step sample_data succeeded; the sample request returns the rows
//   redeploy                 -> step skipped; nothing duplicated
//   rows changed or deleted  -> left as they are on the next deploy
//   table already had rows   -> nothing added, the person's rows only
//   seeding refused          -> skipped with what/why/fix, nothing half-written, the next try adds them
//   not a template project   -> no sample_data step, no rows; a template undone by a replace import -> the same
//   environment (BYOC) deploy -> never seeded
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigration } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import studioAuthOrgsSql from "../migrations/0001_studio_auth_orgs.sql?raw";
import studioSecretVaultSql from "../migrations/0002_studio_secret_vault.sql?raw";
import cp5DeployTokensSql from "../migrations/0003_cp5_deploy_tokens.sql?raw";
import approvalsSql from "../migrations/0006_approval_requests.sql?raw";
import { app, ensureStudioD1Schema, getStudioSandboxPlatform, resetStudioDeployTestState } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";
import { STUDIO_PREVIEW_WORKSPACE } from "../src/preview-workspace.ts";
import { SAMPLE_DATA_MARKER_TABLE, STARTER_TEMPLATE_SAMPLE_DATA, seedSandboxSampleData, validateSampleRows } from "../src/template-sample-data.ts";
import { STARTER_TEMPLATES } from "../src/templates.ts";
import { isSecretColumnName } from "../../../packages/deploy/src/worker/data-browser.ts";

const rawEnv = env as unknown as StudioApiEnv;
const studioDb = rawEnv.STUDIO_DB as D1Like;

const TEST_ENV: StudioApiEnv = {
  ...rawEnv,
  BETTER_AUTH_SECRET: "studio-test-better-auth-secret-0123456789abcdef",
  PX_VAULT_KEY: "studio-test-aes-gcm-256-vault-master-key-99887766",
  PX_TOKEN_KEK: "studio-cp5-test-master-kek-v1-256bit-key-material-0001",
  PX_TOKEN_KEK_VERSION: "1",
};

async function call(
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; text: string; body: Record<string, any> }> {
  const headers = new Headers(options.headers);
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
    rawBody = JSON.stringify(options.body);
  }
  const res = await app.fetch(new Request(`https://example.test${path}`, { method: rawBody !== undefined ? "POST" : "GET", headers, body: rawBody }), TEST_ENV);
  const text = await res.text();
  let body: Record<string, any> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    body = {};
  }
  return { status: res.status, text, body };
}

let counter = 0;

async function owner(label: string): Promise<{ token: string; orgId: string; headers: Record<string, string> }> {
  counter += 1;
  const tag = `${counter}-${crypto.randomUUID().slice(0, 6)}`;
  const signup = await call("/api/auth/signup", {
    body: { email: `sample-data-${label}-${tag}@example.com`, password: "OwnerPassword123!", displayName: "Sample" },
  });
  expect(signup.status).toBe(201);
  const token = signup.body.token as string;
  const org = await call("/api/orgs", { token, body: { name: "Sample Data Org", slug: `sample-data-${tag}` } });
  const orgId = org.body.id as string;
  return { token, orgId, headers: { "x-org-id": orgId } };
}

/** A project made from a starter template, as the create-with-template path makes it. */
async function templateProject(label: string, templateId = "ai-credits-saas") {
  const who = await owner(label);
  const project = `sbx-sd-${label}-${counter}`;
  const created = await call("/api/projects", { token: who.token, headers: who.headers, body: { project, orgId: who.orgId, templateId } });
  expect(created.status, created.text).toBe(201);
  return { ...who, project };
}

async function deploy(w: { project: string; token: string; headers: Record<string, string> }) {
  const deployed = await call(`/api/projects/${w.project}/sandbox/deploy`, { token: w.token, headers: w.headers, body: {} });
  expect(deployed.status, deployed.text).toBe(200);
  const read = await call(`/api/projects/${w.project}/sandbox`, { token: w.token, headers: w.headers });
  expect(read.status, read.text).toBe(200);
  const steps = read.body.lastDeploy.steps as Array<{ stepName: string; status: string; action: string; summary: string; durationMs: number | null }>;
  return { deployed: deployed.body, steps, sampleStep: steps.find((s) => s.stepName === "sample_data") ?? null };
}

async function sample(w: { project: string; token: string; headers: Record<string, string> }, entity = "usage_ledgers") {
  const read = await call(`/api/projects/${w.project}/sandbox/app/data/${entity}`, { token: w.token, headers: w.headers });
  expect(read.status, read.text).toBe(200);
  return read.body as { ok: boolean; table: string; rows: Array<Record<string, unknown>>; truncated: boolean };
}

function sandboxDb(sandboxId: string) {
  const bindings = getStudioSandboxPlatform().getDatabaseBindings(sandboxId);
  expect(bindings).not.toBeNull();
  return bindings!;
}

const AI_CREDITS_TITLES = STARTER_TEMPLATE_SAMPLE_DATA["ai-credits-saas"].tables.usage_ledgers!.map((r) => r.title);

beforeEach(async () => {
  resetStudioDeployTestState();
  await applyMigration(studioDb, studioAuthOrgsSql);
  await applyMigration(studioDb, studioSecretVaultSql);
  await applyMigration(studioDb, cp5DeployTokensSql);
  await applyMigration(studioDb, approvalsSql);
  await ensureStudioD1Schema(studioDb);
});

afterEach(() => {
  resetStudioDeployTestState();
});

describe("Story 8.12: the templates' sample rows", () => {
  it("every starter template has sample rows for each of its data tables, and they fit its entities", () => {
    expect(Object.keys(STARTER_TEMPLATE_SAMPLE_DATA).sort()).toEqual(Object.keys(STARTER_TEMPLATES).sort());
    for (const [templateId, descriptor] of Object.entries(STARTER_TEMPLATES)) {
      const sampleData = STARTER_TEMPLATE_SAMPLE_DATA[templateId as keyof typeof STARTER_TEMPLATE_SAMPLE_DATA];
      expect(sampleData.workspaceId, templateId).toBe(STUDIO_PREVIEW_WORKSPACE);
      // Every declared table gets rows, so every template's sample request shows data.
      expect(Object.keys(sampleData.tables).sort(), templateId).toEqual(descriptor.state.entities.map((e) => e.name).sort());
      for (const entity of descriptor.state.entities) {
        const rows = sampleData.tables[entity.name]!;
        expect(rows.length, `${templateId} ${entity.name}`).toBeGreaterThanOrEqual(3);
        expect(validateSampleRows(entity, rows), `${templateId} ${entity.name}`).toEqual([]);
        for (const row of rows) {
          for (const column of Object.keys(row)) expect(isSecretColumnName(column), column).toBe(false);
          for (const value of Object.values(row)) {
            if (typeof value === "string") expect(value).not.toMatch(/sk_(live|test)_|@|https?:\/\/|password|token|secret/i);
          }
        }
      }
    }
    // The AI credits template's rows are its people and their credits.
    expect(AI_CREDITS_TITLES.join(" ")).toMatch(/credits/);
    expect(new Set(AI_CREDITS_TITLES.map((t) => String(t).split(/ |'s /).slice(0, 2).join(" "))).size).toBeGreaterThanOrEqual(3);
  });

  it("refuses rows that don't fit the entity", () => {
    const entity = {
      name: "listings",
      fields: [
        { name: "title", type: "text", required: true, maxLength: 10 },
        { name: "price_cents", type: "number", required: true },
        { name: "status", type: "enum", values: ["active", "archived"] },
        { name: "meta", type: "json" },
      ],
    };
    expect(validateSampleRows(entity, [{ title: "Mug", price_cents: 100, status: "active" }])).toEqual([]);
    expect(validateSampleRows(entity, [{ price_cents: 100 }])).toEqual(["listings row 1: title is required"]);
    expect(validateSampleRows(entity, [{ title: "A very long title", price_cents: "100" as unknown as number, status: "sold" }])).toEqual([
      "listings row 1: title is longer than 10",
      "listings row 1: price_cents must be a number",
      "listings row 1: status must be one of active, archived",
    ]);
    expect(validateSampleRows(entity, [{ title: "Mug", price_cents: 1, colour: "red", meta: "{}" }])).toEqual([
      "listings row 1: colour is not a field of listings",
      "listings row 1: meta is a json field, which sample rows don't fill",
    ]);
  });
});

describe("Story 8.12: the first sandbox deploy of a template project writes its sample rows", () => {
  it("first deploy adds them and the sample request returns them; a redeploy adds nothing", async () => {
    const w = await templateProject("first");
    const first = await deploy(w);
    const names = first.steps.map((s) => s.stepName);
    // Reported after the data tables, timed like every other step.
    expect(names.indexOf("sample_data")).toBe(names.indexOf("data_schema") + 1);
    expect(first.sampleStep).toMatchObject({
      status: "succeeded",
      action: "create",
      summary: `Added ${AI_CREDITS_TITLES.length} sample rows to usage_ledgers.`,
    });
    expect(typeof first.sampleStep!.durationMs).toBe("number");

    const read = await sample(w);
    expect(read).toMatchObject({ ok: true, table: "ent_usage_ledgers", truncated: false });
    expect(read.rows.map((r) => r.title).sort()).toEqual([...AI_CREDITS_TITLES].sort());
    for (const row of read.rows) {
      expect(row.workspace_id).toBe(STUDIO_PREVIEW_WORKSPACE);
      expect(String(row.id)).toMatch(/^sample-usage-ledgers-\d\d$/);
    }

    const again = await deploy(w);
    expect(again.sampleStep).toMatchObject({
      status: "skipped",
      action: "unchanged",
      summary: "The sample rows were added on the first deploy, so your data is left as it is.",
    });
    expect((await sample(w)).rows).toHaveLength(AI_CREDITS_TITLES.length);
  });

  it("never brings back a deleted sample row or overwrites an edited one", async () => {
    const w = await templateProject("edited");
    const first = await deploy(w);
    const db = sandboxDb(first.deployed.sandboxId as string);
    await db.rawD1.prepare('DELETE FROM "ent_usage_ledgers" WHERE "id" = ?1').bind("sample-usage-ledgers-01").run();
    await db.rawD1.prepare('UPDATE "ent_usage_ledgers" SET "title" = ?1 WHERE "id" = ?2').bind("Renamed by me", "sample-usage-ledgers-02").run();

    await deploy(w);
    const rows = (await sample(w)).rows;
    expect(rows).toHaveLength(AI_CREDITS_TITLES.length - 1);
    expect(rows.find((r) => r.id === "sample-usage-ledgers-01")).toBeUndefined();
    expect(rows.find((r) => r.id === "sample-usage-ledgers-02")?.title).toBe("Renamed by me");
  });

  it("adds nothing to a table that already has rows, and never seeds it later", async () => {
    const w = await templateProject("had-rows");
    const first = await deploy(w);
    const db = sandboxDb(first.deployed.sandboxId as string);
    // As if the sandbox were made before sample data existed: the person's own row, no marker.
    await db.rawD1.prepare(`DELETE FROM "${SAMPLE_DATA_MARKER_TABLE}"`).run();
    await db.rawD1.prepare('DELETE FROM "ent_usage_ledgers"').run();
    await db.rawD1
      .prepare('INSERT INTO "ent_usage_ledgers" ("id", "workspace_id", "title", "status") VALUES (?1, ?2, ?3, ?4)')
      .bind("mine-1", "ws_team", "My own row", "active")
      .run();

    const second = await deploy(w);
    expect(second.sampleStep).toMatchObject({ status: "skipped", summary: "usage_ledgers already has rows, so no sample rows were added." });
    // Emptied by the person afterwards: still not seeded (the marker says it was considered).
    await db.rawD1.prepare('DELETE FROM "ent_usage_ledgers"').run();
    const third = await deploy(w);
    expect(third.sampleStep?.summary).toBe("The sample rows were added on the first deploy, so your data is left as it is.");
    expect((await sample(w)).rows).toEqual([]);
  });

  it("a refused write is reported as what, why and how to retry; nothing is half-written and the next try adds the rows", async () => {
    const w = await templateProject("refused");
    const first = await deploy(w);
    const db = sandboxDb(first.deployed.sandboxId as string);
    await db.rawD1.prepare(`DELETE FROM "${SAMPLE_DATA_MARKER_TABLE}"`).run();
    await db.rawD1.prepare('DELETE FROM "ent_usage_ledgers"').run();

    const full: D1Like = {
      prepare: (sql: string) => db.d1Binding.prepare(sql),
      batch: async () => {
        throw Object.assign(new Error("cap reached"), { name: "SandboxGuardrailError", code: "SANDBOX_STORAGE_CAP_EXCEEDED" });
      },
    } as unknown as D1Like;
    const entities = STARTER_TEMPLATES["ai-credits-saas"].state.entities;
    const refused = await seedSandboxSampleData({ templateId: "ai-credits-saas", entities, readDb: db.rawD1, writeDb: full, nowIso: new Date().toISOString() });
    expect(refused).toEqual({
      action: "unchanged",
      status: "skipped",
      summary: "Sample data wasn't added because the sandbox database is full. Your app works without it; deploy again to try once more.",
      rowsAdded: 0,
    });
    expect((await db.rawD1.prepare(`SELECT * FROM "${SAMPLE_DATA_MARKER_TABLE}"`).all()).results ?? []).toEqual([]);
    expect((await sample(w)).rows).toEqual([]);

    const broken: D1Like = { ...full, batch: async () => Promise.reject(new Error("no such table")) } as unknown as D1Like;
    const other = await seedSandboxSampleData({ templateId: "ai-credits-saas", entities, readDb: db.rawD1, writeDb: broken, nowIso: new Date().toISOString() });
    expect(other.summary).toBe("Sample data wasn't added because the sandbox database refused them. Your app works without it; deploy again to try once more.");

    // The deploy after a refusal tries again.
    const retried = await deploy(w);
    expect(retried.sampleStep).toMatchObject({ status: "succeeded" });
    expect((await sample(w)).rows).toHaveLength(AI_CREDITS_TITLES.length);
  });

  it("seeds every template's table on its first deploy", async () => {
    for (const [templateId, sampleData] of Object.entries(STARTER_TEMPLATE_SAMPLE_DATA)) {
      const w = await templateProject(`each-${templateId.slice(0, 8)}`, templateId);
      const first = await deploy(w);
      expect(first.sampleStep, templateId).toMatchObject({ status: "succeeded" });
      for (const [entity, rows] of Object.entries(sampleData.tables)) {
        const read = await sample(w, entity);
        expect(read.rows.map((r) => r.title).sort(), templateId).toEqual(rows.map((r) => r.title).sort());
      }
    }
  });
});

describe("Story 8.12: only template projects' sandboxes are seeded", () => {
  it("a project that is not from a template, or whose template was replaced by an import, gets no sample rows", async () => {
    const w = await owner("plain");
    const project = `sbx-sd-plain-${counter}`;
    expect((await call(`/api/orgs/${w.orgId}/projects`, { token: w.token, body: { project } })).status).toBe(201);
    // The template's bundle imported without naming the template: not recorded as a template project.
    const bundle = { ...STARTER_TEMPLATES["ai-credits-saas"].bundle, project };
    const imported = await call(`/api/projects/${project}/import`, { token: w.token, headers: w.headers, body: { bundle, mode: "replace" } });
    expect(imported.status, imported.text).toBe(200);
    const plain = await deploy({ ...w, project });
    expect(plain.sampleStep).toBeNull();
    expect((await sample({ ...w, project })).rows).toEqual([]);

    // Named by the picker: recorded, and a later deploy into the still-empty table seeds it.
    const picked = await call(`/api/projects/${project}/import`, {
      token: w.token,
      headers: w.headers,
      body: { bundle: { ...bundle, metadata: { ...bundle.metadata, description: "picked" } }, mode: "replace", templateId: "ai-credits-saas" },
    });
    expect(picked.status, picked.text).toBe(200);
    expect((await deploy({ ...w, project })).sampleStep).toMatchObject({ status: "succeeded" });

    // A template project whose blueprint is replaced by an import naming no template is no longer one.
    const t = await templateProject("replaced");
    const replaced = await call(`/api/projects/${t.project}/import`, {
      token: t.token,
      headers: t.headers,
      body: { bundle: { ...STARTER_TEMPLATES["ai-credits-saas"].bundle, project: t.project }, mode: "replace" },
    });
    expect(replaced.status, replaced.text).toBe(200);
    const after = await deploy(t);
    expect(after.sampleStep).toBeNull();
    expect((await sample(t)).rows).toEqual([]);
  });

  it("an environment (BYOC) deploy of a template project never writes sample rows", async () => {
    const w = await templateProject("byoc");
    const token = await call(`/api/orgs/${w.orgId}/cloudflare-tokens`, {
      token: w.token,
      headers: w.headers,
      body: { apiToken: "cf_valid_token_sample_data_test_1234567890", accountId: "0123456789abcdef0123456789abcdef", accountName: "Sample Data Test Account" },
    });
    expect(token.status, token.text).toBe(201);
    expect((await call(`/api/projects/${w.project}/build`, { token: w.token, headers: w.headers, body: {} })).status).toBe(200);
    const deployed = await call(`/api/projects/${w.project}/environments/preview/deploy`, { token: w.token, headers: w.headers, body: {} });
    expect(deployed.status, deployed.text).toBe(200);
    expect(deployed.text).not.toContain("sample_data");
    for (const title of AI_CREDITS_TITLES) expect(deployed.text).not.toContain(String(title));
    const steps = await studioDb.prepare("SELECT step_name FROM deployment_steps WHERE project_id = ?").bind(w.project).all<{ step_name: string }>();
    expect((steps.results ?? []).map((s) => s.step_name)).not.toContain("sample_data");
    // No sandbox was made, so there is nothing to read.
    expect((await call(`/api/projects/${w.project}/sandbox/app/data/usage_ledgers`, { token: w.token, headers: w.headers })).status).toBe(404);
  });
});
