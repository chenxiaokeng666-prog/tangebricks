// Story 6.13, --integration-import-check, offline. Cloudflare's API is the fake (real SQLite D1); the spec's host is a
// stub passed through Studio's import seam (with an offline resolver), and the deployed preview is a small simulator that
// answers /healthz and accepts the signed run. The fake has no Workflow engine, so Cloudflare's record of the run is
// supplied by the test. What this proves: the drill's order and checks, the refusals before any request, the stored
// import, the build carrying the import, the guard, the ledger, the teardown and the redacted evidence. What it does not:
// that the deployed Worker's call to the public API succeeds; the live run settles that.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createFakeCloudflare } from "../../packages/deploy/test/support/fake-cloudflare.ts";
import { memoryStore } from "../../packages/deploy/src/provisioner/index.ts";
import { KEY_HEADER } from "../../packages/deploy/src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../../packages/deploy/src/worker/proof-routes.ts";
import { LiveProofRefusal, readGeneratedSecretFromVault, runLiveStudioDeploy } from "../live-studio-deploy.ts";
import {
  DEFAULT_IMPORT_API,
  IMPORT_CHECK_WORKFLOW_ID,
  INTEGRATION_IMPORT_CALLS_FILE,
  INTEGRATION_IMPORT_MECHANISM,
  INTEGRATION_IMPORT_RESULT_FILE,
  REFUSED_SPEC_URLS,
  importCheckWorkflowOp,
} from "../lib/integration-import-drill.ts";

const TOKEN = "cfut_ImportDrillOfflineToken613aaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ROOT_SECRET = "offline-root-secret-6-13-0123456789abcdef";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A trimmed copy of the public API's own Swagger 2.0 spec (the two operations the drill reads). */
const SPEC = {
  swagger: "2.0",
  info: { title: "httpbin.org", version: "0.9.2" },
  host: "httpbin.org",
  basePath: "/",
  schemes: ["https"],
  paths: {
    "/get": { get: { summary: "The request's query parameters.", produces: ["application/json"], responses: { "200": { description: "ok" } } } },
    "/post": { post: { summary: "The request's POST parameters.", produces: ["application/json"], responses: { "200": { description: "ok" } } } },
  },
};

const bundle = async (input: { project: string; envName: string; files: Record<string, string> }) => ({
  code: `// bundled ${input.project} ${input.envName}\n// entry ${createHash("sha256")
    .update(input.files["src/index.ts"] ?? "")
    .digest("hex")}\nexport class GraphRunner {}\nexport default { fetch() { return new Response("ok"); } };`,
  compatibilityFlags: [],
});

/** Cloudflare's own 404 page, as a new workers.dev address can answer before the Worker serves every route. */
const CLOUDFLARE_404 = `<!DOCTYPE html>\n<!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <![endif]-->\n<html><head><title>404 Not Found | workers.dev</title></head><body>There is nothing here yet</body></html>`;
const cloudflarePage = () =>
  new Response(CLOUDFLARE_404, { status: 404, headers: { "content-type": "text/html", "cf-ray": "8f00000000000000-FRA", server: "cloudflare" } });

function world(
  run: { status: string; success: boolean; nodeSuccess: boolean },
  /** How many key-only requests (GET /readyz, then the signed run) Cloudflare answers with its own page first; Infinity: always. */
  edge: { readyzPages?: number; runPages?: number } = {},
) {
  let readyzPages = edge.readyzPages ?? 0;
  let runPages = edge.runPages ?? 0;
  const instances: Array<{ workflow: string; id: string }> = [];
  const fake = createFakeCloudflare({
    token: TOKEN,
    accountId: ACCOUNT,
    tokenKind: "user",
    instanceDetails: (workflow, id) => {
      instances.push({ workflow, id });
      return {
        status: run.status,
        success: run.success,
        error: null,
        output: JSON.stringify({ ok: run.nodeSuccess, failed: run.nodeSuccess ? {} : { call: "INTEGRATION_HTTP_ERROR" } }),
        params: {},
        start: null,
        end: null,
        steps: [
          { type: "step", name: "load", success: true, start: null, end: null, attempts: 1 },
          { type: "step", name: "node:call-1", success: run.nodeSuccess, start: null, end: null, attempts: 1 },
        ],
      };
    },
  });
  const specRequests: string[] = [];
  const runs: Array<{ graphId: string; keyed: boolean; signed: boolean }> = [];
  const workerFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return Response.json({ ok: true });
    if (url.pathname === "/readyz") {
      if (readyzPages-- > 0) return cloudflarePage();
      return request.headers.get(KEY_HEADER) ? Response.json({ ok: true }) : Response.json({ error: "unauthorized" }, { status: 401 });
    }
    if (url.pathname === WORKFLOW_RUNS_PATH && request.method === "POST") {
      if (runPages-- > 0) return cloudflarePage();
      const body = (await request.json()) as { graphId: string; requestId: string };
      runs.push({
        graphId: body.graphId,
        keyed: Boolean(request.headers.get(KEY_HEADER)),
        signed: [...request.headers.keys()].some((h) => h.startsWith("x-px-")),
      });
      return Response.json({ id: body.requestId }, { status: 202 });
    }
    return new Response("not found", { status: 404 });
  };
  const root = mkdtempSync(join(tmpdir(), "live-import-"));
  roots.push(root);
  const lines: string[] = [];
  const deps = {
    credentials: { token: TOKEN, accountId: ACCOUNT },
    rootSecret: ROOT_SECRET,
    cloudflareFetch: fake.fetch,
    workerFetch,
    bundle,
    ledgerStore: memoryStore(),
    randomHex: (n: number) => randomBytes(n).toString("hex"),
    root,
    log: (line: string) => lines.push(line),
    sleep: async () => {},
    pollTimeoutMs: 5_000,
    pollIntervalMs: 1,
    blueprint: "reference-ai-saas" as const,
    integrationImportCheck: true,
    integrationImport: {
      fetch: async (request: Request) => {
        specRequests.push(request.url);
        return request.url === DEFAULT_IMPORT_API.specUrl ? Response.json(SPEC) : new Response("not found", { status: 404 });
      },
      resolveHost: async (host: string) => (host === "httpbin.org" ? ["93.184.216.34"] : []),
    },
  };
  return { fake, root, lines, deps, specRequests, runs, instances };
}

describe("scripts/live-studio-deploy.ts --integration-import-check (story 6.13), offline against the fake Cloudflare", () => {
  test(
    "imports through Studio, refuses bad specs before any request, approves, deploys preview, runs the operation once; torn down",
    { timeout: 240_000 },
    async () => {
      const { fake, root, lines, deps, specRequests, runs, instances } = world({ status: "complete", success: true, nodeSuccess: true });
      let generated: string | null = null;
      const result = await runLiveStudioDeploy({
        ...deps,
        readGeneratedSecret: async (studio, project, name) => (generated = await readGeneratedSecretFromVault(studio, project, name)),
      });
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect(result.completed).toBe(true);
      const drill = (result.steps as Record<string, Record<string, unknown>>).integrationImport!;
      expect(drill).toMatchObject({
        ran: true,
        mechanism: INTEGRATION_IMPORT_MECHANISM,
        api: { specUrl: DEFAULT_IMPORT_API.specUrl, app: "httpbin", operation: "get_get" },
        preview: {
          format: "swagger2",
          baseUrl: "https://httpbin.org",
          allowedHosts: ["httpbin.org"],
          authType: "none",
          operationsInSpec: 2,
          selected: ["get_get"],
        },
        approve: { accepted: 200, acknowledgedByRecorded: true, workflow: 200, stored: { operations: ["get_get"], allowedHosts: ["httpbin.org"] } },
        deploy: { status: 200, buildCarriesImport: true, healthz: 200 },
        run: { started: 202, importedStepRuns: 1, instance: { status: "complete" } },
      });
      expect((drill.preview as { report: Record<string, number> }).report.normalized).toBeGreaterThan(0);
      for (const refused of REFUSED_SPEC_URLS) expect((drill.refusals as Record<string, unknown>)[refused.what]).toEqual({ status: 400, code: refused.code });
      expect((drill.refusals as Record<string, unknown>).oversizedSpec).toEqual({ status: 413, code: "IMPORT_SPEC_TOO_LARGE" });
      // Only the public spec was ever requested (preview and proposal); none of the refused URLs was.
      expect(specRequests).toEqual([DEFAULT_IMPORT_API.specUrl, DEFAULT_IMPORT_API.specUrl]);
      // One signed, keyed run of the drill's workflow; its record read from the preview's own Workflow.
      expect(runs).toEqual([{ graphId: IMPORT_CHECK_WORKFLOW_ID, keyed: true, signed: true }]);
      expect(instances.every((i) => /^px-tangebricks-test-[0-9a-f]{8}-preview-graphs$/.test(i.workflow))).toBe(true);
      expect(result.teardown!.leftBehind).toEqual([]);
      expect(fake.state().scripts).toEqual([]);
      expect(fake.state().databases).toEqual([]);

      const resultText = readFileSync(join(root, "evidence", "deployed", INTEGRATION_IMPORT_RESULT_FILE), "utf8");
      const callsText = readFileSync(join(root, "evidence", "deployed", INTEGRATION_IMPORT_CALLS_FILE), "utf8");
      expect(JSON.parse(resultText)).toMatchObject({ blueprint: "reference-ai-saas", integrationImportCheck: true, completed: true });
      expect(resultText).not.toContain("fake-subdomain");
      for (const secret of [TOKEN, ACCOUNT, ROOT_SECRET, generated!]) {
        expect(resultText).not.toContain(secret);
        expect(callsText).not.toContain(secret);
        expect(lines.join("\n")).not.toContain(secret);
      }
    },
  );

  test("Cloudflare's own 404 page in front of a new address: the drill waits for the Worker and starts exactly one run", { timeout: 240_000 }, async () => {
    const { deps, runs, lines } = world({ status: "complete", success: true, nodeSuccess: true }, { readyzPages: 2, runPages: 2 });
    const result = await runLiveStudioDeploy(deps);
    expect(result.stoppedBecause, lines.join("\n")).toBeNull();
    const run = (result.steps as Record<string, Record<string, unknown>>).integrationImport!.run as {
      readyz: number;
      started: number;
      startAttempts: Array<{ status: number; fromWorker: boolean; page?: { title: string | null; cfRay: string | null } }>;
    };
    expect(run.readyz).toBe(200);
    expect(run.started).toBe(202);
    expect(run.startAttempts.map((a) => [a.status, a.fromWorker])).toEqual([
      [404, false],
      [404, false],
      [202, true],
    ]);
    expect(run.startAttempts[0]!.page).toMatchObject({ title: "404 Not Found | workers.dev", cfRay: "8f00000000000000-FRA" });
    // Cloudflare's page never reached the Worker: only one run was started.
    expect(runs).toHaveLength(1);
  });

  test("when the signed run never reaches the Worker, the drill stops naming the URL and every attempt, and tears down", { timeout: 240_000 }, async () => {
    const { deps, runs, instances } = world({ status: "complete", success: true, nodeSuccess: true }, { runPages: Infinity });
    const result = await runLiveStudioDeploy(deps);
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toContain("starting the signed run on the preview");
    expect(result.stoppedBecause).toContain("/__px/workflow-runs");
    expect(result.stoppedBecause).toContain('"fromWorker":false');
    expect(runs).toEqual([]);
    expect(instances).toEqual([]);
    expect(result.teardown!.leftBehind).toEqual([]);
  });

  test("a run whose imported step failed stops the drill, and it still tears down", { timeout: 240_000 }, async () => {
    const { fake, deps } = world({ status: "complete", success: true, nodeSuccess: false });
    const result = await runLiveStudioDeploy(deps);
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toContain("the imported operation ran once from the deployed preview");
    expect(result.teardown!.leftBehind).toEqual([]);
    expect(fake.state().scripts).toEqual([]);
  });

  test("is refused before anything is sent: another blueprint, or with another drill or check", async () => {
    const { fake, deps } = world({ status: "complete", success: true, nodeSuccess: true });
    for (const run of [
      { ...deps, blueprint: "invoice-flow" as const },
      { ...deps, llmCheck: true },
      { ...deps, authProfileCheck: true },
      { ...deps, ejectCheck: true },
    ]) {
      await expect(runLiveStudioDeploy(run)).rejects.toThrow(LiveProofRefusal);
    }
    expect(fake.requests).toEqual([]);
  });

  test("the drill's workflow is a manual trigger, then the imported operation", () => {
    expect(importCheckWorkflowOp("httpbin", "get_get", "op-1")).toEqual({
      opId: "op-1",
      type: "add_workflow",
      workflow: {
        id: IMPORT_CHECK_WORKFLOW_ID,
        name: "Import check",
        nodes: [
          { id: "start", type: "trigger.manual", data: {} },
          { id: "call", type: "int:httpbin.get_get", data: {} },
        ],
        edges: [{ id: "e1", source: "start", target: "call" }],
      },
    });
  });
});
