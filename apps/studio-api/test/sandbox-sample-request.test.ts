// Story 8.11: Try your app's sample request. GET /api/projects/:project/sandbox/app/data/:entity forwards a read of one
// of the app's declared data tables to the project's running sandbox app and answers its JSON, secret columns blanked.
//
//   after a sandbox deploy      -> 200, the sandbox app's answer: { ok, table, rows } (rows written to the sandbox show)
//   a secret column             -> its value reads "[redacted]"
//   a table the app doesn't own -> 404 TABLE_NOT_FOUND, nothing forwarded
//   before any sandbox deploy   -> 404 SANDBOX_NOT_FOUND
//   no session                  -> 401; another org's member -> refused
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigration } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import studioAuthOrgsSql from "../migrations/0001_studio_auth_orgs.sql?raw";
import studioSecretVaultSql from "../migrations/0002_studio_secret_vault.sql?raw";
import cp5DeployTokensSql from "../migrations/0003_cp5_deploy_tokens.sql?raw";
import approvalsSql from "../migrations/0006_approval_requests.sql?raw";
import { app, ensureStudioD1Schema, resetStudioDeployTestState } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";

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

async function owner(label: string): Promise<{ token: string; orgId: string }> {
  counter += 1;
  const tag = `${counter}-${crypto.randomUUID().slice(0, 6)}`;
  const signup = await call("/api/auth/signup", {
    body: { email: `sample-${label}-${tag}@example.com`, password: "OwnerPassword123!", displayName: "Sample" },
  });
  expect(signup.status).toBe(201);
  const token = signup.body.token as string;
  const org = await call("/api/orgs", { token, body: { name: "Sample Org", slug: `sample-${tag}` } });
  return { token, orgId: org.body.id as string };
}

async function world(label: string) {
  const { token, orgId } = await owner(label);
  const project = `sbx-sample-${label}-${counter}`;
  expect((await call(`/api/orgs/${orgId}/projects`, { token, body: { project } })).status).toBe(201);
  const headers = { "x-org-id": orgId };
  const seeded = await call(`/api/projects/${project}/ops`, {
    token,
    headers,
    body: {
      ops: [
        { opId: "s-ent", type: "enable_brick", brickId: "dynamic-entities", config: {} },
        {
          opId: "s-keys",
          type: "add_entity",
          entity: {
            name: "keys",
            fields: [
              { name: "title", type: "text", required: true },
              { name: "api_key", type: "text" },
            ],
          },
        },
      ],
    },
  });
  expect(seeded.status, seeded.text).toBe(200);
  return { project, orgId, token, headers };
}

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

describe("Story 8.11: Try your app's sample request reads the sandbox app", () => {
  it("answers the sandbox app's JSON for a declared table after a sandbox deploy, with secret columns blanked", async () => {
    const w = await world("ok");
    const before = await call(`/api/projects/${w.project}/sandbox/app/data/keys`, { token: w.token, headers: w.headers });
    expect(before.status).toBe(404);
    expect(before.body.error.code).toBe("SANDBOX_NOT_FOUND");

    const deployed = await call(`/api/projects/${w.project}/sandbox/deploy`, { token: w.token, headers: w.headers, body: {} });
    expect(deployed.status, deployed.text).toBe(200);

    const empty = await call(`/api/projects/${w.project}/sandbox/app/data/keys`, { token: w.token, headers: w.headers });
    expect(empty.status, empty.text).toBe(200);
    expect(empty.body).toMatchObject({ ok: true, table: "ent_keys", rows: [] });

    const seed = await call(`/api/projects/${w.project}/environments/preview/data/seed`, {
      token: w.token,
      headers: w.headers,
      body: { rows: [{ table: "ent_keys", values: { id: "k1", title: "First", api_key: "sk_test_value" } }] },
    });
    expect(seed.status, seed.text).toBe(200);

    const read = await call(`/api/projects/${w.project}/sandbox/app/data/keys`, { token: w.token, headers: w.headers });
    expect(read.status, read.text).toBe(200);
    expect(read.body.rows).toHaveLength(1);
    expect(read.body.rows[0]).toMatchObject({ title: "First", api_key: "[redacted]" });
    expect(read.text).not.toContain("sk_test_value");
  });

  it("refuses a table the app doesn't declare, a caller without a session and another org's member", async () => {
    const w = await world("refuse");
    expect((await call(`/api/projects/${w.project}/sandbox/deploy`, { token: w.token, headers: w.headers, body: {} })).status).toBe(200);

    const undeclared = await call(`/api/projects/${w.project}/sandbox/app/data/users`, { token: w.token, headers: w.headers });
    expect(undeclared.status).toBe(404);
    expect(undeclared.body.error.code).toBe("TABLE_NOT_FOUND");

    const anonymous = await call(`/api/projects/${w.project}/sandbox/app/data/keys`);
    expect(anonymous.status).toBe(401);

    const stranger = await owner("stranger");
    const other = await call(`/api/projects/${w.project}/sandbox/app/data/keys`, { token: stranger.token, headers: { "x-org-id": stranger.orgId } });
    expect(other.status).toBeGreaterThanOrEqual(403);
    expect(other.text).not.toContain("ent_keys");
  });
});
