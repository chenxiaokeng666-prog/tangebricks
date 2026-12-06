// Story 8.15: the Node stand-in for Studio's SANDBOX_DO (used by the e2e backend and scripts/lib/studio-node-env.ts) runs
// the real SandboxDO class over node:sqlite: a template's migrations apply, two platforms share one sandbox, the app's
// data route reads what was written, a wake rebuilds from storage, and teardown leaves nothing.
import { describe, expect, it } from "vitest";
import { assemble, computeBuildHash, computeCodeHash, computeGraphHash } from "@tangebricks/assembler";
import { catalog } from "@tangebricks/assembler/catalog";
import aiCreditsSaasJson from "../../presets/ai-credits-saas.blueprint.json";
import { HostedSandboxTarget, PlatformSandboxDeployTargetSchema } from "../../packages/deploy/src/target.ts";
import { DurableSandboxPlatform } from "../../apps/studio-api/src/sandbox-do.ts";
import { createNodeSandboxDurableObjectNamespace } from "../lib/node-sandbox-do.ts";

describe("Story 8.15: the Node SANDBOX_DO stand-in", () => {
  it("deploys a template sandbox that a second platform reads, dispatches to and tears down", async () => {
    const assembled = assemble(aiCreditsSaasJson, catalog);
    if (!assembled.ok) throw new Error(assembled.errors.join("; "));
    const migrations = Object.entries(assembled.files)
      .filter(([path]) => path.startsWith("migrations/") && path.endsWith(".sql"))
      .map(([path, sql]) => ({ name: path.slice("migrations/".length), sql, sha256: `sha256_${path}` }));
    const codeHash = await computeCodeHash(assembled.files);
    const artifact = {
      project: "node-sbx",
      buildHash: await computeBuildHash(assembled.files),
      codeHash,
      graphHash: await computeGraphHash(assembled.files),
      bundle: { code: assembled.files["src/index.ts"] ?? "export default {};", sha256: codeHash },
      migrations,
      graphs: Object.fromEntries((aiCreditsSaasJson.workflows ?? []).map((wf) => [wf.id, JSON.stringify(wf)])),
    };
    const { namespace, closeAll } = createNodeSandboxDurableObjectNamespace();
    try {
      const a = new DurableSandboxPlatform(namespace, "node-sbx");
      const b = new DurableSandboxPlatform(namespace, "node-sbx");
      const target = PlatformSandboxDeployTargetSchema.parse({
        type: "platform-sandbox",
        sandboxId: "sbx-node",
        dispatchNamespace: "px-sandbox-preview",
        projectId: "node-sbx",
      });
      const deployed = await new HostedSandboxTarget({ platform: a }).apply(artifact, target);
      expect((await b.getWorker("px-sandbox-preview", "sbx-node"))?.versionId).toBe(deployed.versionId);
      expect((await b.getDatabase("sbx-node"))?.appliedMigrations).toHaveLength(migrations.length);
      expect((await new HostedSandboxTarget({ platform: b }).apply(artifact, target)).action).toBe("noop");

      const db = (await b.getDatabase("sbx-node"))!;
      await db.rawD1.prepare("CREATE TABLE node_notes (id TEXT PRIMARY KEY, body TEXT)").run();
      const insert = await a.dispatchRequest(
        new Request("https://sbx-node.sandbox.projectx.dev/data/node_notes", { method: "POST", body: JSON.stringify({ id: "n1", body: "hi" }) }),
      );
      expect(insert.status).toBe(201);
      const read = await b.dispatchRequest(new Request("https://sbx-node.sandbox.projectx.dev/data/node_notes"));
      expect(((await read.json()) as { rows: unknown[] }).rows).toEqual([{ id: "n1", body: "hi" }]);
      const usage = await a.getSandboxUsage("sbx-node");
      expect(usage).toMatchObject({ hasWorker: true, dailyRequestsUsed: 2 });
      expect(usage.storage?.totalBytes).toBeGreaterThan(0);

      expect(await b.destroySandbox("px-sandbox-preview", "sbx-node")).toEqual({ removedWorker: true, removedDatabase: true });
      expect(await a.getSandbox("sbx-node")).toBeNull();
      expect((await a.dispatchRequest(new Request("https://sbx-node.sandbox.projectx.dev/health"))).status).toBe(404);
    } finally {
      closeAll();
    }
  });
});
