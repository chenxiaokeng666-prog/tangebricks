import { describe, expect, test } from "vitest";
import { createStudioApiApp } from "../../apps/studio-api/src/index.ts";
import { createFakeCloudflare } from "../../packages/deploy/test/support/fake-cloudflare.ts";
import { liveProofOps, nodeBundler } from "../live-studio-deploy.ts";
import { createNodeStudioEnv } from "../lib/studio-node-env.ts";

// Story 6.15: a build Studio stored before the packages were renamed from @poc/* to @tangebricks/* imports the old names.
// Promoting it (Studio bundles the stored files again, with the real bundler) still builds and uploads a Worker.

const TOKEN = "cfut_S615RenameTokenggggggggggggggggggggggggggggggggggggg";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ROOT = "rename-root-secret-0123456789abcdef";

describe("a stored build assembled before the package rename", () => {
  test("is promoted to production: the real bundler resolves its @poc/* imports", { timeout: 300_000 }, async () => {
    const fake = createFakeCloudflare({
      token: TOKEN,
      accountId: ACCOUNT,
      tokenGroups: ["Account Settings Read", "Workers Scripts Write", "D1 Write", "Queues Write"],
    });
    const built: Array<{ envName: string; files: Record<string, string>; code: string }> = [];
    const app = createStudioApiApp({
      deploy: {
        fetch: fake.fetch,
        workerFetch: fake.fetch,
        sleep: async () => {},
        bundle: async (input) => {
          const bundle = await nodeBundler(input);
          built.push({ envName: input.envName, files: input.files, code: bundle.code });
          return bundle;
        },
      },
    });
    const studio = createNodeStudioEnv({ rootSecret: ROOT });
    const project = "tangebricks-test-06150615";
    try {
      const call = async (path: string, body: unknown, session?: string, orgId?: string) => {
        const res = await app.fetch(
          new Request(`https://studio.local${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(session ? { authorization: `Bearer ${session}` } : {}),
              ...(orgId ? { "x-org-id": orgId } : {}),
            },
            body: JSON.stringify(body),
          }),
          studio.env,
        );
        const text = await res.text();
        return { status: res.status, text, body: JSON.parse(text || "{}") as Record<string, unknown> };
      };
      const session = String((await call("/api/auth/signup", { email: "rename@s615.test", password: "Password12345!", name: "R" })).body.token);
      const orgId = String((await call("/api/orgs", { name: "S615", slug: "s615-r" }, session)).body.id);
      await call(`/api/orgs/${orgId}/projects`, { project }, session);
      expect(
        (await call(`/api/orgs/${orgId}/cloudflare-tokens/verify-and-save`, { token: TOKEN, accountId: ACCOUNT, projectId: project }, session)).status,
      ).toBe(201);
      const ops = await call(`/api/projects/${project}/ops`, { summary: "live blueprint", ops: liveProofOps() }, session, orgId);
      expect(ops.status, ops.text.slice(0, 800)).toBe(200);
      const preview = await call(`/api/projects/${project}/environments/preview/deploy`, {}, session, orgId);
      expect(preview.status, preview.text.slice(0, 600)).toBe(200);
      const buildHash = String(preview.body.buildHash);

      // the stored build, as Studio would hold it had it been assembled before the rename
      const db = studio.env.STUDIO_DB;
      const row = await db
        .prepare("SELECT files_json FROM builds WHERE build_hash = ? AND project_id = ?")
        .bind(buildHash, project)
        .first<{ files_json: string }>();
      expect(row?.files_json).toContain("@tangebricks/");
      const preRename = row!.files_json.replaceAll("@tangebricks/", "@poc/");
      await db.prepare("UPDATE builds SET files_json = ? WHERE build_hash = ? AND project_id = ?").bind(preRename, buildHash, project).run();

      const promoted = await call(`/api/projects/${project}/environments/production/promote`, {}, session, orgId);
      expect(promoted.status, promoted.text.slice(0, 600)).toBe(200);
      expect(promoted.body.buildHash).toBe(buildHash);
      const production = built.find((b) => b.envName === "production");
      expect(production, "the stored build was bundled again for production").toBeDefined();
      expect(production!.files["src/index.ts"]).toMatch(/from "@poc\//);
      expect(production!.code).not.toMatch(/from\s*["'](?:@poc|@tangebricks)\//);
      expect(fake.codeOf(`px-${project}-production`)).toBe(production!.code);
    } finally {
      studio.close();
    }
  });
});
