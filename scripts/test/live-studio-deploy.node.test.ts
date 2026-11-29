import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createFakeCloudflare } from "../../packages/deploy/test/support/fake-cloudflare.ts";
import type { FakeCloudflare } from "../../packages/deploy/test/support/fake-cloudflare.ts";
import { checkControlPlaneSignature, signControlPlaneRequest } from "../../packages/telemetry/src/index.ts";
import { KEY_HEADER, withAssetSecurityHeaders } from "../../packages/deploy/src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../../packages/deploy/src/worker/proof-routes.ts";
import { isTenantWorkspaceId } from "../../packages/deploy/src/worker/graph-run.ts";
import { assemble } from "../../packages/assembler/src/index.ts";
import { catalog } from "../../packages/assembler/catalog.generated.ts";
import { PX_RATE_LIMITS_DDL, createAppMcpHandler } from "../../packages/sdk/src/index.ts";
import { openSqliteD1 } from "../lib/sqlite-d1.ts";
import referencePreset from "../../presets/reference-ai-saas.blueprint.json" with { type: "json" };
import { RequestGuardError, STUDIO_TEST_NAME_POLICY, createClient, memoryStore, openLedger } from "../../packages/deploy/src/provisioner/index.ts";
import {
  CALLS_FILE,
  CORE_AUTH_CALLS_FILE,
  CORE_AUTH_RESULT_FILE,
  REFERENCE_APP_CALLS_FILE,
  REFERENCE_APP_RESULT_FILE,
  LIVE_LLM_FUNDED_MILLI,
  LIVE_LLM_MAX_GENERATE_REQUESTS,
  LIVE_LLM_REQUEST_MAX_TOKENS,
  LIVE_PROOF_USER_ID,
  LiveProofRefusal,
  RESULT_FILE,
  createGuardedFetch,
  liveProofRunPayload,
  readForeignLedger,
  installSignalTeardown,
  llmCapsFromEntry,
  readGeneratedSecretFromVault,
  referenceLlmCapsOps,
  runLiveStudioDeploy,
  runTeardownOnly,
} from "../live-studio-deploy.ts";
import type { CallLine } from "../live-studio-deploy.ts";

// Story R53: the live Studio deploy proof's whole flow, offline. Cloudflare's API is the fake (real SQLite D1, documented
// shapes); the deployed Worker is stood in for by a small simulator that checks what the real gate and signed route check
// (the access key, the control-plane signature, the workspace) against the secrets the fake says the Worker was given, and
// debits the wallet in the fake's D1. What this proves: the script's logic (Studio's routes on the real client, the guard,
// the ledger, the evidence, the teardown). What it does not: that Cloudflare and the bundled Worker behave as documented;
// the live run settles that.

const TOKEN = "cfut_LiveStudioProofOfflineTokenR53aaaaaaaaaaaaaaaaaaaa";
const REVOKED = "cfut_RevokedStudioProofOfflineTokenR53bbbbbbbbbbbbbbbbbb";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const ROOT_SECRET = "offline-root-secret-r53-0123456789abcdef";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** Stands in for the deployed Worker: the gate's key check, the signed /__px/workflow-runs route, and the debit it runs. */
/** Cloudflare's record of each simulated Workflow run, by instance id, as GET .../instances/{id} answers it. */
type RunRecords = Map<string, Record<string, unknown>>;

function workerSimulator(fake: FakeCloudflare, runs: RunRecords = new Map()) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const script = url.hostname.split(".")[0]!;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const key = fake.secretOf(script, "POC_ACCESS_KEY");
    if (!key || request.headers.get(KEY_HEADER) !== key) return json(401, { error: "unauthorized" });
    if (url.pathname === "/healthz") return json(200, { ok: true });
    if (url.pathname !== WORKFLOW_RUNS_PATH || request.method !== "POST") return json(404, {});
    const secret = fake.secretOf(script, "PX_TELEMETRY_SECRET")!;
    const body = await request.text();
    const refusal = await checkControlPlaneSignature(request, { secret, body, nowMs: Date.now(), path: WORKFLOW_RUNS_PATH });
    if (refusal) return json(refusal.status, { error: { code: refusal.code } });
    const parsed = JSON.parse(body) as { requestId: string; graphId: string; workspaceId?: string; payload?: { userId?: unknown } };
    if (!parsed.workspaceId) return json(400, { error: { code: "NO_WORKSPACE" } });
    if (!isTenantWorkspaceId(parsed.workspaceId)) return json(400, { error: { code: "BAD_WORKSPACE" } });
    const dbName = `${script}-db`;
    const graph = JSON.parse(
      String(fake.rows(dbName, `SELECT graph FROM poc_graphs WHERE workspace_id = '__app__' AND id = '${parsed.graphId}'`)[0]!.graph),
    ) as { nodes: Array<{ type: string; data: { amount?: number } }> };
    const amount = graph.nodes.find((n) => n.type === "credit-wallet.debit")!.data.amount! * 1000;
    // As the real executor: credit-wallet.debit needs a userId in the run's input. Without one the run is accepted (202) and the
    // Workflow completes with the debit node failed, so nothing is charged: what live run 1 met.
    if (typeof parsed.payload?.userId !== "string") {
      runs.set(parsed.requestId, {
        status: "complete",
        success: true,
        error: null,
        output: { ok: false, outputs: {}, failed: { debit: "invalid input: userId: Invalid input: expected string, received undefined" }, skipped: [] },
        params: {},
        start: null,
        end: null,
        steps: [{ type: "step", name: "load graph-1", success: true, attempts: [{}] }],
      });
      return json(202, { id: parsed.requestId, workspaceId: parsed.workspaceId });
    }
    const balance = Number(fake.rows(dbName, `SELECT balance_milli FROM credit_wallets WHERE workspace_id = '${parsed.workspaceId}'`)[0]!.balance_milli);
    fake.exec(dbName, "UPDATE credit_wallets SET balance_milli = ? WHERE workspace_id = ?", [balance - amount, parsed.workspaceId]);
    fake.exec(
      dbName,
      "INSERT INTO credit_ledger (id, workspace_id, user_id, type, amount_milli, balance_after_milli, reason) VALUES (?, ?, ?, 'deduction', ?, ?, 'graph run')",
      [crypto.randomUUID(), parsed.workspaceId, parsed.payload.userId, amount, balance - amount],
    );
    return json(202, { id: parsed.requestId, workspaceId: parsed.workspaceId });
  };
}

const testBundle = async (input: { project: string; envName: string; files: Record<string, string> }) => ({
  code: `// bundled ${input.project} ${input.envName} (${Object.keys(input.files).length} files)\nexport class GraphRunner {}\nexport default { fetch() { return new Response("ok"); } };`,
});

function world(fakeOptions: Partial<Parameters<typeof createFakeCloudflare>[0]> = {}) {
  const runs: RunRecords = new Map();
  const instanceReads: string[] = [];
  const fake = createFakeCloudflare({
    token: TOKEN,
    accountId: ACCOUNT,
    tokenKind: "user",
    instanceDetails: (workflowName, instanceId) => {
      instanceReads.push(`${workflowName}/${instanceId}`);
      return runs.get(instanceId) ?? null;
    },
    ...fakeOptions,
  });
  const root = mkdtempSync(join(tmpdir(), "live-studio-"));
  roots.push(root);
  const store = memoryStore();
  const lines: string[] = [];
  const deps = {
    credentials: { token: TOKEN, accountId: ACCOUNT },
    rootSecret: ROOT_SECRET,
    revokedToken: REVOKED,
    cloudflareFetch: fake.fetch,
    workerFetch: workerSimulator(fake, runs),
    bundle: testBundle,
    ledgerStore: store,
    randomHex: (n: number) => randomBytes(n).toString("hex"),
    root,
    log: (line: string) => lines.push(line),
    sleep: async () => {},
    pollTimeoutMs: 5_000,
    pollIntervalMs: 1,
  };
  return { fake, root, store, lines, deps, runs, instanceReads };
}

describe("scripts/live-studio-deploy.ts, offline against the fake Cloudflare", () => {
  test(
    "the whole flow passes: connect, deploy preview and production, redeploy with no writes, wallet proof, revoked token, evidence, teardown",
    { timeout: 120_000 },
    async () => {
      const { fake, root, lines, deps } = world();
      const result = await runLiveStudioDeploy(deps);
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect(result.completed).toBe(true);
      expect(result.project).toMatch(/^tangebricks-test-[0-9a-f]{8}$/);

      const steps = result.steps as Record<string, Record<string, unknown>>;
      expect(steps.connect).toMatchObject({ httpStatus: 201, status: "active" });
      expect(steps.deploy_preview).toMatchObject({ action: "create", healthzStatus: 200 });
      expect(steps.deploy_production).toMatchObject({ healthzStatus: 200 });
      expect(String(steps.deploy_production!.workerUrl)).toBe(`https://px-${result.project}-production.fake-subdomain.workers.dev`);
      expect(steps.redeploy).toMatchObject({
        preview: { action: "noop", changes: [], mutatingCallCount: 0 },
        production: { action: "noop", changes: [], mutatingCallCount: 0 },
        writeCalls: 0,
      });
      expect(result.writesDuringRedeploy).toBe(0);
      expect(steps.wallet).toMatchObject({
        runStatus: 202,
        afterRun: { deductions: 1, balanceMilli: 95_000 },
        noWorkspace: { status: 400, code: "NO_WORKSPACE" },
        badWorkspace: { status: 400, code: "BAD_WORKSPACE" },
        final: { deductions: 1, balanceMilli: 95_000 },
      });
      expect(steps.revoked).toMatchObject({ verifyHttpStatus: 422, deployRefused: true });

      // teardown left nothing, and nothing was ever created outside the prefix
      expect(result.teardown!.leftBehind).toEqual([]);
      expect(fake.state().scripts).toEqual([]);
      expect(fake.state().databases).toEqual([]);
      expect(fake.state().workflows).toEqual([]);
      expect(result.teardown!.removed.map((r) => r.name).every((n) => n.startsWith(`px-${result.project}-`))).toBe(true);
      expect(result.teardown!.removed.map((r) => r.kind).sort()).toEqual([
        "d1_database",
        "d1_database",
        "worker_script",
        "worker_script",
        "workflow",
        "workflow",
      ]);

      // the evidence: written, recorded with integrity, and free of every secret
      const resultText = readFileSync(join(root, "evidence", "deployed", RESULT_FILE), "utf8");
      const callsText = readFileSync(join(root, "evidence", "deployed", CALLS_FILE), "utf8");
      const integrity = JSON.parse(readFileSync(join(root, "evidence", "deployed", "integrity.json"), "utf8")) as {
        files: Record<string, { runTimestamp: string }>;
      };
      expect(integrity.files[`evidence/deployed/${RESULT_FILE}`]?.runTimestamp).toBe(result.commandStartedAt);
      for (const secret of [TOKEN, REVOKED, ACCOUNT, ROOT_SECRET]) {
        expect(resultText).not.toContain(secret);
        expect(callsText).not.toContain(secret);
        expect(lines.join("\n")).not.toContain(secret);
      }
    },
  );

  test("the debit is charged to the proof's user (the executor requires one), exactly once", { timeout: 120_000 }, async () => {
    const { fake, deps } = world();
    let ledgerUsers: unknown[] = [];
    const original = deps.workerFetch;
    const result = await runLiveStudioDeploy({
      ...deps,
      workerFetch: async (request) => {
        const res = await original(request);
        const host = new URL(request.url).hostname;
        if (request.method === "POST" && host.includes("-production."))
          ledgerUsers = fake.rows(`${host.split(".")[0]}-db`, "SELECT user_id FROM credit_ledger WHERE type = 'deduction'").map((r) => r.user_id);
        return res;
      },
    });
    expect(result.completed, result.stoppedBecause ?? "").toBe(true);
    expect(ledgerUsers).toEqual([LIVE_PROOF_USER_ID]);
    expect(liveProofRunPayload("ws_x")).toEqual({ userId: LIVE_PROOF_USER_ID, workspaceId: "ws_x" });
  });

  test(
    "when the run is accepted but the debit does not land, Cloudflare's record of the run says why (read-only, pinned, redacted)",
    { timeout: 120_000 },
    async () => {
      const { fake, deps, instanceReads } = world();
      // a payload without the user, as live run 1 sent: the run is accepted (202), its debit node fails, nothing is charged
      const original = deps.workerFetch;
      const result = await runLiveStudioDeploy({
        ...deps,
        workerFetch: async (request) => {
          if (request.method === "POST" && new URL(request.url).pathname === WORKFLOW_RUNS_PATH) {
            const body = JSON.parse(await request.clone().text()) as { payload?: Record<string, unknown> };
            if (body.payload) {
              delete body.payload.userId;
              const text = JSON.stringify(body);
              const headers = new Headers(request.headers);
              // re-sign the altered body, as a client that sent it so would have
              const secret = fake.secretOf(new URL(request.url).hostname.split(".")[0]!, "PX_TELEMETRY_SECRET")!;
              for (const [k, v] of Object.entries(await signControlPlaneRequest(secret, "POST", WORKFLOW_RUNS_PATH, text))) headers.set(k, v);
              return original(new Request(request.url, { method: "POST", headers, body: text }));
            }
          }
          return original(request);
        },
      });
      expect(result.completed).toBe(false);
      expect(result.stoppedBecause).toMatch(/debited the workspace exactly once/);
      const wallet = (result.steps as Record<string, Record<string, unknown>>).wallet!;
      expect(wallet.instance).toMatchObject({ found: true, status: "complete", ok: false, failed: { debit: expect.stringMatching(/userId/) } });
      expect(instanceReads).toHaveLength(1);
      expect(instanceReads[0]).toMatch(/^px-tangebricks-test-[0-9a-f]{8}-production-graphs\/[0-9a-f-]{36}$/);
      const reads = fake.requests.filter((r) => r.path.includes("/instances/"));
      expect(reads.every((r) => r.method === "GET" && r.path.startsWith("/client/v4/accounts/{account}/workflows/"))).toBe(true);
      expect(JSON.stringify(wallet)).not.toContain(TOKEN);
    },
  );

  test("a second run moves the older evidence to attempts/", { timeout: 120_000 }, async () => {
    const { root, deps } = world();
    await runLiveStudioDeploy(deps);
    const again = await runLiveStudioDeploy({ ...deps, ledgerStore: memoryStore() });
    expect(again.completed).toBe(true);
    expect(existsSync(join(root, "evidence", "deployed", "attempts"))).toBe(true);
  });

  test("an unledgered px-tangebricks-test-* resource in the account stops the run before anything is created", async () => {
    const { fake, deps } = world();
    fake.seedDatabase("px-tangebricks-test-deadbeef-preview-db");
    await expect(runLiveStudioDeploy(deps)).rejects.toThrow(LiveProofRefusal);
    await expect(runLiveStudioDeploy({ ...deps, ledgerStore: memoryStore() })).rejects.toThrow(/does not list/);
    expect(fake.state().databases.map((d) => d.name)).toEqual(["px-tangebricks-test-deadbeef-preview-db"]);
    expect(fake.state().scripts).toEqual([]);
    expect(fake.requests.every((r) => r.method === "GET")).toBe(true);
  });

  test(
    "a token Cloudflare reports without D1 Edit stops at connect (422, D1 named), creates nothing, and keeps the canonical result",
    { timeout: 60_000 },
    async () => {
      const { fake, root, deps } = world({ tokenKind: "account", tokenGroups: ["Account Settings Read", "Workers Scripts Write", "Queues Write"] });
      const result = await runLiveStudioDeploy(deps);
      expect(result.completed).toBe(false);
      expect(result.stoppedBecause).toMatch(/^verify-and-save \(the token must be active with every required permission\) failed/);
      expect(result.stoppedBecause).toMatch(/D1: Edit/);
      expect((result.steps as Record<string, Record<string, unknown>>).connect).toMatchObject({ httpStatus: 422, status: "active" });
      expect(result.steps.deploy_preview).toBeUndefined();
      expect(fake.state().scripts).toEqual([]);
      expect(fake.state().databases).toEqual([]);
      expect(fake.requests.filter((r) => r.method !== "GET")).toEqual([]);
      // a failure is an attempt only: no canonical result is written
      expect(existsSync(join(root, "evidence", "deployed", RESULT_FILE))).toBe(false);
      const attempts = readdirSync(join(root, "evidence", "deployed", "attempts"));
      expect(attempts.some((f) => f.endsWith(`-${RESULT_FILE}`))).toBe(true);
      const integrity = JSON.parse(readFileSync(join(root, "evidence", "deployed", "integrity.json"), "utf8")) as { files: Record<string, unknown> };
      expect(Object.keys(integrity.files).some((k) => k.startsWith("evidence/deployed/attempts/"))).toBe(true);
    },
  );

  test("a failed run after a passing one leaves the passing canonical result in place", { timeout: 120_000 }, async () => {
    const { fake, root, deps } = world();
    const pass = await runLiveStudioDeploy(deps);
    expect(pass.completed).toBe(true);
    const canonical = readFileSync(join(root, "evidence", "deployed", RESULT_FILE), "utf8");
    fake.fail({
      when: (m, p) => m === "POST" && p.endsWith("/d1/database"),
      respond: { status: 500, body: { success: false, errors: [{ code: 7500, message: "simulated D1 outage" }] } },
    });
    const failed = await runLiveStudioDeploy({ ...deps, ledgerStore: memoryStore() });
    expect(failed.completed).toBe(false);
    expect(failed.stoppedBecause).toMatch(/CLOUDFLARE_ERROR|simulated D1 outage/);
    expect(readFileSync(join(root, "evidence", "deployed", RESULT_FILE), "utf8")).toBe(canonical);
  });

  test("the calls file is covered by the integrity record through its hash in the result", { timeout: 120_000 }, async () => {
    const { root, deps } = world();
    await runLiveStudioDeploy(deps);
    const resultJson = JSON.parse(readFileSync(join(root, "evidence", "deployed", RESULT_FILE), "utf8")) as { callsSha256: string };
    const callsText = readFileSync(join(root, "evidence", "deployed", CALLS_FILE), "utf8");
    expect(resultJson.callsSha256).toBe(createHash("sha256").update(callsText).digest("hex"));
  });

  test("the account's workers.dev subdomain never reaches a written evidence file; the hashes cover the redacted bytes", { timeout: 120_000 }, async () => {
    const { root, deps } = world({ subdomain: "example-acct" });
    const result = await runLiveStudioDeploy(deps);
    expect(result.completed, result.stoppedBecause ?? "").toBe(true);
    // the run itself used the real address
    const steps = result.steps as Record<string, Record<string, unknown>>;
    expect(String(steps.deploy_production!.workerUrl)).toBe(`https://px-${result.project}-production.example-acct.workers.dev`);

    const dir = join(root, "evidence", "deployed");
    const written: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk : (p: string) => written.push(p))(join(d, e.name));
    };
    walk(dir);
    expect(written.length).toBeGreaterThan(0);
    for (const file of written) expect(readFileSync(file, "utf8"), file).not.toContain("example-acct");

    const resultText = readFileSync(join(dir, RESULT_FILE), "utf8");
    const callsText = readFileSync(join(dir, CALLS_FILE), "utf8");
    const parsed = JSON.parse(resultText) as { callsSha256: string; steps: Record<string, { workerUrl?: string }> };
    expect(parsed.steps.deploy_production!.workerUrl).toBe(`https://px-${result.project}-production.<account-subdomain>.workers.dev`);
    expect(parsed.callsSha256).toBe(createHash("sha256").update(callsText).digest("hex"));
    const integrity = JSON.parse(readFileSync(join(dir, "integrity.json"), "utf8")) as { files: Record<string, { sha256: string }> };
    expect(integrity.files[`evidence/deployed/${RESULT_FILE}`]!.sha256).toBe(createHash("sha256").update(resultText).digest("hex"));
  });

  test("a Global API Key, or a 'revoked' token that is the deploy token itself, is refused before anything is sent", async () => {
    const { fake, deps } = world();
    await expect(runLiveStudioDeploy({ ...deps, credentials: { token: "0123456789abcdef0123456789abcdef01234", accountId: ACCOUNT } })).rejects.toThrow(
      /Global API Key/,
    );
    await expect(runLiveStudioDeploy({ ...deps, revokedToken: TOKEN })).rejects.toThrow(/CLOUDFLARE_API_TOKEN itself/);
    expect(fake.requests).toEqual([]);
  });

  test("a 'revoked' token Cloudflare still says is active stops step 6 with no upload made with it", { timeout: 120_000 }, async () => {
    const { fake, deps } = world();
    const other = createFakeCloudflare({ token: REVOKED, accountId: ACCOUNT, tokenKind: "user" });
    // requests carrying the "revoked" token reach a second fake that knows it as active
    const both = (request: Request) => (request.headers.get("authorization") === `Bearer ${REVOKED}` ? other.fetch(request) : fake.fetch(request));
    const result = await runLiveStudioDeploy({ ...deps, cloudflareFetch: both });
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toMatch(/ACTIVE at Cloudflare/);
    expect(other.requests.filter((r) => r.method !== "GET")).toEqual([]);
    expect(other.state().scripts).toEqual([]);
    expect(result.teardown!.leftBehind).toEqual([]);
  });

  test("a ledger that still lists resources refuses a new run; --teardown removes exactly them", async () => {
    const { fake, deps } = world();
    const ledger = openLedger(
      deps.ledgerStore,
      () => "a1b2c3d4",
      () => new Date(),
      STUDIO_TEST_NAME_POLICY,
    );
    ledger.planned("d1_database", "px-tangebricks-test-a1b2c3d4-preview-db");
    const id = fake.seedDatabase("px-tangebricks-test-a1b2c3d4-preview-db");
    ledger.created("d1_database", "px-tangebricks-test-a1b2c3d4-preview-db", id);
    fake.seedDatabase("px-tangebricks-test-ffffffff-preview-db"); // someone else's: never touched
    await expect(runLiveStudioDeploy(deps)).rejects.toThrow(/run with --teardown first/);
    const removed = await runTeardownOnly(deps);
    expect(removed.removed).toEqual([{ kind: "d1_database", name: "px-tangebricks-test-a1b2c3d4-preview-db" }]);
    expect(removed.unledgered).toEqual([{ kind: "d1_database", name: "px-tangebricks-test-ffffffff-preview-db" }]);
    expect(fake.state().databases.map((d) => d.name)).toEqual(["px-tangebricks-test-ffffffff-preview-db"]);
  });
});

describe("the write guard", () => {
  const setup = () => {
    const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT });
    const ledger = openLedger(
      memoryStore(),
      () => "a1b2c3d4",
      () => new Date(),
      STUDIO_TEST_NAME_POLICY,
    );
    const log: CallLine[] = [];
    const guarded = createGuardedFetch({ fetch: fake.fetch, accountId: ACCOUNT, ownPrefix: "px-tangebricks-test-a1b2c3d4-", ledger, log, phase: () => "test" });
    const req = (method: string, path: string, body?: unknown) =>
      new Request(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    return { fake, ledger, guarded, req, log };
  };

  test("refuses any write to a name or id that is not this run's own, before it reaches Cloudflare", async () => {
    const { fake, guarded, req } = setup();
    await expect(guarded(req("DELETE", "/workers/scripts/projectx-poc-0a1b2c3d"))).rejects.toThrow(/does not carry/);
    await expect(guarded(req("DELETE", "/workers/scripts/px-tangebricks-test-ffffffff-preview"))).rejects.toThrow(/does not carry/);
    await expect(guarded(req("POST", "/d1/database", { name: "my-production-db" }))).rejects.toThrow(/does not carry/);
    const other = fake.seedDatabase("someone-elses-db");
    await expect(guarded(req("POST", `/d1/database/${other}/query`, { sql: "DROP TABLE x" }))).rejects.toThrow(/not one of this run's databases/);
    await expect(guarded(req("PUT", "/workflows/unrelated", { class_name: "X", script_name: "y" }))).rejects.toThrow(/does not carry/);
    await expect(guarded(req("POST", "/tokens", {}))).rejects.toThrow(/not a write this proof makes/);
    expect(fake.requests).toHaveLength(0);
  });

  test("is pinned to the one account: a request naming any other account is refused, read or write", async () => {
    const { fake, guarded } = setup();
    const other = "ffffffffffffffffffffffffffffffff";
    const at = (method: string, path: string) =>
      new Request(`https://api.cloudflare.com/client/v4/accounts/${other}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}` } });
    await expect(guarded(at("GET", "/workers/scripts"))).rejects.toThrow(/another account/);
    await expect(guarded(at("DELETE", "/workers/scripts/px-tangebricks-test-a1b2c3d4-preview"))).rejects.toThrow(/another account/);
    expect(fake.requests).toHaveLength(0);
  });

  test("inspects what an upload binds to: only ledgered databases and this run's own Workflow, Worker and queue", async () => {
    const { fake, ledger, guarded, req } = setup();
    const own = "px-tangebricks-test-a1b2c3d4-preview";
    const created = await guarded(req("POST", "/d1/database", { name: `${own}-db` }));
    const ownDb = ((await created.json()) as { result: { uuid: string } }).result.uuid;
    const foreignDb = fake.seedDatabase("owners-production-db");
    const upload = (bindings: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => {
      const form = new FormData();
      form.set(
        "metadata",
        new Blob([JSON.stringify({ main_module: "worker.mjs", compatibility_date: "2026-10-01", bindings, ...extra })], { type: "application/json" }),
        "metadata.json",
      );
      form.set("worker.mjs", new Blob(["export class GraphRunner {} export default {};"], { type: "application/javascript+module" }), "worker.mjs");
      return new Request(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${own}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: form,
      });
    };
    const before = fake.requests.length;
    await expect(guarded(upload([{ type: "d1", name: "DB", database_id: foreignDb }]))).rejects.toThrow(/not a database this run ledgered/);
    await expect(guarded(upload([{ type: "workflow", name: "GRAPH_RUNNER", workflow_name: "owners-workflow", class_name: "GraphRunner" }]))).rejects.toThrow(
      /Workflow "owners-workflow"/,
    );
    await expect(guarded(upload([{ type: "service", name: "S", service: "owners-api" }]))).rejects.toThrow(/Worker "owners-api"/);
    await expect(guarded(upload([{ type: "kv_namespace", name: "KV", namespace_id: "abc" }]))).rejects.toThrow(/type kv_namespace/);
    // Story 3.5: a Workers AI binding names no resource; anything riding on it (an AI Gateway, another account) is refused.
    await expect(guarded(upload([{ type: "ai", name: "AI", gateway: { id: "owners-gateway" } }]))).rejects.toThrow(/type ai carries more than a name/);
    await expect(guarded(upload([], { tail_consumers: [{ service: "owners-tail" }] }))).rejects.toThrow(/tail consumer/);
    expect(fake.requests.length).toBe(before);
    const ok = await guarded(
      upload([
        { type: "d1", name: "DB", database_id: ownDb },
        { type: "plain_text", name: "PX_ENVIRONMENT", text: "preview" },
        { type: "workflow", name: "GRAPH_RUNNER", workflow_name: `${own}-graphs`, class_name: "GraphRunner" },
        { type: "ai", name: "AI" },
      ]),
    );
    expect(ok.status).toBe(200);
    expect(ledger.has("worker_script", own)).toBe(true);
    // a Workflow may only point at this run's Worker
    await expect(guarded(req("PUT", `/workflows/${own}-graphs`, { class_name: "GraphRunner", script_name: "owners-api" }))).rejects.toThrow(
      /would point at Worker "owners-api"/,
    );
    const wf = await guarded(req("PUT", `/workflows/${own}-graphs`, { class_name: "GraphRunner", script_name: own }));
    expect(wf.status).toBe(200);
  });

  test("Cloudflare's API host only; a refusal is a RequestGuardError that the REST client passes on unchanged (not 'unreachable')", async () => {
    const { fake, guarded } = setup();
    const elsewhere = new Request(`https://api.example.com/client/v4/accounts/${ACCOUNT}/workers/scripts`, { headers: { authorization: `Bearer ${TOKEN}` } });
    await expect(guarded(elsewhere)).rejects.toBeInstanceOf(RequestGuardError);
    const plain = new Request(`http://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts`, { headers: { authorization: `Bearer ${TOKEN}` } });
    await expect(guarded(plain)).rejects.toThrow(/not Cloudflare's API/);
    const client = createClient({ credentials: { token: TOKEN, accountId: "ffffffffffffffffffffffffffffffff" }, fetch: guarded, sleep: async () => {} });
    const error = await client.listScripts().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RequestGuardError);
    expect(client.calls).toHaveLength(0); // no retry, no "network_error" record
    expect(fake.requests).toHaveLength(0);
  });

  test("only the Worker and database write subpaths this run uses are allowed; PUT .../content and the like are refused", async () => {
    const { fake, guarded, req } = setup();
    const own = "px-tangebricks-test-a1b2c3d4-preview";
    await expect(guarded(req("PUT", `/workers/scripts/${own}/content`, {}))).rejects.toThrow(/not a write this proof makes/);
    await expect(guarded(req("PUT", `/workers/scripts/${own}/tails`, {}))).rejects.toThrow(/not a write this proof makes/);
    await expect(guarded(req("POST", `/workers/scripts/${own}`, {}))).rejects.toThrow(/not a write this proof makes/);
    const created = await guarded(req("POST", "/d1/database", { name: `${own}-db` }));
    const id = ((await created.json()) as { result: { uuid: string } }).result.uuid;
    await expect(guarded(req("POST", `/d1/database/${id}/time_travel/restore`, {}))).rejects.toThrow(/not a write this proof makes/);
    expect(fake.requests.filter((r) => r.method !== "GET").map((r) => r.path)).toEqual(["/client/v4/accounts/{account}/d1/database"]);
  });

  test("a settings PATCH is inspected for what it binds to", async () => {
    const { fake, guarded } = setup();
    const own = "px-tangebricks-test-a1b2c3d4-preview";
    const foreignDb = fake.seedDatabase("owners-production-db");
    const patch = (settings: Record<string, unknown>) => {
      const form = new FormData();
      form.set("settings", new Blob([JSON.stringify(settings)], { type: "application/json" }), "settings.json");
      return new Request(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${own}/settings`, {
        method: "PATCH",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: form,
      });
    };
    await expect(guarded(patch({ bindings: [{ type: "d1", name: "DB", database_id: foreignDb }] }))).rejects.toThrow(/not a database this run ledgered/);
    await expect(guarded(patch({ bindings: [{ type: "service", name: "S", service: "owners-api" }] }))).rejects.toThrow(/Worker "owners-api"/);
    expect(fake.requests).toHaveLength(0);
  });

  test("no account address escapes the pin through an empty segment or another spelling, reads included", async () => {
    const { fake, guarded } = setup();
    const other = "ffffffffffffffffffffffffffffffff";
    const at = (path: string) => new Request(`https://api.cloudflare.com${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
    await expect(guarded(at(`/client/v4//accounts/${other}/workers/scripts`))).rejects.toBeInstanceOf(RequestGuardError);
    await expect(guarded(at(`/client/v4/accounts/${ACCOUNT}//workers/scripts`))).rejects.toThrow(/empty segment/);
    await expect(guarded(at(`/client/v4/x/accounts/${other}/workers/scripts`))).rejects.toThrow(/outside the pinned shape/);
    await expect(guarded(at(`/client/v4/accounts`))).rejects.toThrow(/outside the pinned shape/);
    expect(fake.requests).toHaveLength(0);
  });

  test("a write body that is not JSON is a guard refusal, not a SyntaxError", async () => {
    const { fake, guarded } = setup();
    const raw = (method: string, path: string, body: string) =>
      new Request(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body,
      });
    for (const [method, path] of [
      ["PUT", "/workflows/px-tangebricks-test-a1b2c3d4-preview-graphs"],
      ["POST", "/d1/database"],
      ["POST", "/queues"],
    ] as const) {
      const error = await guarded(raw(method, path, "{not json")).catch((e: unknown) => e);
      expect(error, `${method} ${path}`).toBeInstanceOf(RequestGuardError);
      expect(String((error as Error).message)).toMatch(/is not JSON/);
      const array = await guarded(raw(method, path, "[1]")).catch((e: unknown) => e);
      expect(array).toBeInstanceOf(RequestGuardError);
    }
    expect(fake.requests).toHaveLength(0);
  });

  test("writes a create to the ledger before it is sent, and records its id after", async () => {
    const { fake, ledger, guarded, req } = setup();
    fake.fail({ when: (m, p) => m === "POST" && p.endsWith("/d1/database"), times: 1, respond: "network-error" });
    await expect(guarded(req("POST", "/d1/database", { name: "px-tangebricks-test-a1b2c3d4-preview-db" }))).rejects.toThrow();
    expect(ledger.entries()).toMatchObject([{ kind: "d1_database", name: "px-tangebricks-test-a1b2c3d4-preview-db", status: "creating" }]);
    const res = await guarded(req("POST", "/d1/database", { name: "px-tangebricks-test-a1b2c3d4-preview-db" }));
    expect(res.status).toBe(200);
    expect(ledger.entries()[0]).toMatchObject({ status: "created" });
    expect(ledger.entries()[0]!.id).toMatch(/[0-9a-f-]{36}/);
  });
});

describe("scripts/live-studio-deploy.ts --blueprint core-auth (story 1.19), offline against the fake Cloudflare", () => {
  /** Stands in for the deployed core-auth Worker: /healthz and Better Auth's email sign-up and sign-in, which answer only
   * when the upload carried nodejs_compat and the Worker holds BETTER_AUTH_SECRET (as better-auth needs both). */
  function coreAuthWorker(fake: FakeCloudflare, options: { leakySignIn?: boolean } = {}) {
    const users = new Map<string, string>();
    const base = workerSimulator(fake);
    return async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/auth/")) return base(request);
      const script = url.hostname.split(".")[0]!;
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (request.headers.get(KEY_HEADER) !== fake.secretOf(script, "POC_ACCESS_KEY")) return json(401, { error: "unauthorized" });
      if (!JSON.stringify(fake.metadataOf(script)?.compatibility_flags ?? []).includes("nodejs_compat"))
        return json(500, { error: "No such module node:crypto" });
      if (!fake.secretOf(script, "BETTER_AUTH_SECRET")) return json(500, { error: "Missing required secret BETTER_AUTH_SECRET" });
      if (request.headers.get("origin") !== url.origin) return json(403, { code: "MISSING_OR_NULL_ORIGIN" });
      const body = (await request.json()) as { email: string; password: string };
      if (url.pathname === "/api/auth/sign-up/email") {
        users.set(body.email, body.password);
        return json(200, { token: `session-${randomBytes(8).toString("hex")}`, user: { email: body.email } });
      }
      if (url.pathname === "/api/auth/sign-in/email") {
        // a Worker that fails sign-in and echoes its signing secret in the error: the proof must still hide it everywhere
        if (options.leakySignIn) return json(500, { message: `sign-in broke; secret was ${fake.secretOf(script, "BETTER_AUTH_SECRET")}` });
        return users.get(body.email) === body.password
          ? json(200, { token: `session-${randomBytes(8).toString("hex")}`, user: { email: body.email } })
          : json(401, {});
      }
      return json(404, {});
    };
  }
  const nodeCryptoBundle = async (input: { project: string; envName: string; files: Record<string, string> }) => ({
    code: `import { randomBytes } from "node:crypto";\n// bundled ${input.project} ${input.envName}\nexport class GraphRunner {}\nexport default { fetch() { return new Response(String(randomBytes(1).length)); } };`,
  });

  test(
    "one approval deploys preview as the agent, email sign-in works, no secret is in any answer or the evidence, and teardown leaves nothing",
    { timeout: 120_000 },
    async () => {
      const { fake, root, lines, deps } = world();
      let generated: string | null = null;
      const result = await runLiveStudioDeploy({
        ...deps,
        blueprint: "core-auth",
        bundle: nodeCryptoBundle,
        workerFetch: coreAuthWorker(fake),
        readGeneratedSecret: async (studio, project, name) => (generated = await readGeneratedSecretFromVault(studio, project, name)),
      });
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect(result.completed).toBe(true);
      const steps = result.steps as Record<string, Record<string, unknown>>;
      expect(steps.deploy_preview).toMatchObject({
        approval: { code: "APPROVAL_REQUIRED", generate: ["generate BETTER_AUTH_SECRET"], approvedStatus: 200 },
        healthzStatus: 200,
      });
      expect(steps.emailSignIn).toEqual({ signUpStatus: 200, signInStatus: 200, sameUser: true });
      expect(steps.secretScan).toMatchObject({ answersHoldingASecret: 0 });
      expect(steps.deploy_production).toBeUndefined(); // the core-auth proof is preview only
      expect(generated).toMatch(/^[A-Za-z0-9_-]{43}$/);

      expect(result.teardown!.leftBehind).toEqual([]);
      expect(fake.state().scripts).toEqual([]);
      expect(fake.state().databases).toEqual([]);

      const resultText = readFileSync(join(root, "evidence", "deployed", CORE_AUTH_RESULT_FILE), "utf8");
      const callsText = readFileSync(join(root, "evidence", "deployed", CORE_AUTH_CALLS_FILE), "utf8");
      expect(existsSync(join(root, "evidence", "deployed", RESULT_FILE))).toBe(false); // the invoice-flow evidence is untouched
      for (const secret of [TOKEN, ACCOUNT, ROOT_SECRET, generated!]) {
        expect(resultText).not.toContain(secret);
        expect(callsText).not.toContain(secret);
        expect(lines.join("\n")).not.toContain(secret);
      }
    },
  );

  test("sign-in fails after the deploy: the generated value is hidden in the stop reason, the log and the attempt evidence", { timeout: 120_000 }, async () => {
    const { fake, root, lines, deps } = world();
    let generated: string | null = null;
    const result = await runLiveStudioDeploy({
      ...deps,
      blueprint: "core-auth",
      bundle: nodeCryptoBundle,
      workerFetch: coreAuthWorker(fake, { leakySignIn: true }),
      readGeneratedSecret: async (studio, project, name) => (generated = await readGeneratedSecretFromVault(studio, project, name)),
    });
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toMatch(/email sign-in on the deployed preview failed/);
    expect(generated).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.stoppedBecause).not.toContain(generated!);
    expect(lines.join(" ")).not.toContain(generated!);
    const attempts = join(root, "evidence", "deployed", "attempts");
    const files = readdirSync(attempts).filter((f) => f.includes("studio-core-auth"));
    expect(files).toHaveLength(2);
    for (const f of files) expect(readFileSync(join(attempts, f), "utf8")).not.toContain(generated!);
    expect(result.teardown!.leftBehind).toEqual([]);
  });

  test("a preview Worker that would not run (no nodejs_compat) stops the proof at sign-up, and still tears down", { timeout: 120_000 }, async () => {
    const { fake, deps } = world();
    const result = await runLiveStudioDeploy({ ...deps, blueprint: "core-auth", workerFetch: coreAuthWorker(fake) }); // testBundle imports nothing from node:
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toMatch(/email sign-up on the deployed preview failed/);
    expect(result.teardown!.leftBehind).toEqual([]);
  });
});

describe("scripts/live-studio-deploy.ts --blueprint reference-ai-saas (story 3.1), offline against the fake Cloudflare", () => {
  /**
   * Stands in for the deployed public reference app: the static assets the fake says the newest version carries (GET /,
   * /app.js), and, in public mode, /healthz and core-auth's cookie sign-up, sign-in, sign-out and /me plus the workspace
   * routes WITHOUT the key; anything else needs the key, as the real gate does. Story 3.3: password reset and sign-in
   * links through an outbox that only the access key reads (anyone else gets the same 404 as a missing path).
   */
  function referenceWorker(fake: FakeCloudflare, ai: { modelCalls: number; uploadBindings: unknown[] } = { modelCalls: 0, uploadBindings: [] }) {
    const users = new Map<string, string>();
    const sessions = new Map<string, string>();
    const workspaces = new Map<string, string[]>();
    const outbox: Array<{ kind: string; recipient: string; body: string }> = [];
    const resetTokens = new Map<string, string>();
    const linkTokens = new Map<string, string>();
    // Story 3.8: API keys (minted by a signed-in owner), the usage_ledgers entity behind them, the audit log, and /mcp as
    // the real sdk handler with the reference template's own derived tools.
    const apiKeys = new Map<string, { id: string; scopes: string[] }>();
    let auditClock = 0;
    const ledgerRows = new Map<string, Record<string, unknown>>();
    const auditEvents: Array<Record<string, unknown>> = [];
    const mcpDb = openSqliteD1(":memory:");
    const mcpReady = mcpDb.prepare(PX_RATE_LIMITS_DDL).run();
    const referenceAssembly = assemble(referencePreset, catalog);
    if (!referenceAssembly.ok) throw new Error(referenceAssembly.errors.join("; "));
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
    const mcpHandler = createAppMcpHandler({
      tools: JSON.parse(referenceAssembly.files["mcp-tools.json"]!),
      authenticate: async (token) => {
        const k = apiKeys.get(token);
        if (!k) return { ok: false, status: 401, code: "INVALID_API_KEY", message: "Invalid API key" };
        return { ok: true, caller: { keyId: k.id, workspaceId: "ws", actorId: `apikey:${k.id}`, allowsMethod: (m) => k.scopes.includes("*") || m === "GET" } };
      },
      audit: {
        record: async (_db, _ws, entry) =>
          auditEvents.push({
            action: entry.action,
            actor_id: entry.actorId,
            target_id: entry.targetId,
            metadata: entry.metadata ?? {},
            via_capability: true,
            created_at: new Date(Date.UTC(2026, 10, 29) + (auditClock += 1)).toISOString(),
          }),
      },
      dispatch: (request) => handle(request),
      db: () => mcpDb,
    });
    const handle = async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const script = url.hostname.split(".")[0]!;
      const served = fake.servedAssetsOf(script);
      const assetPath = url.pathname === "/" ? "/index.html" : url.pathname;
      if (request.method === "GET" && served?.[assetPath])
        return withAssetSecurityHeaders(new Response(served[assetPath]!.text, { status: 200, headers: { "content-type": served[assetPath]!.contentType } }));
      const isPublic = url.pathname.startsWith("/api/") || url.pathname === "/mcp" || (url.pathname === "/healthz" && request.method === "GET");
      if (!isPublic)
        return request.headers.get(KEY_HEADER) === fake.secretOf(script, "POC_ACCESS_KEY") ? json(200, { ok: true }) : json(401, { error: "unauthorized" });
      if (url.pathname === "/healthz") return json(200, { ok: true });
      if (url.pathname === "/mcp") {
        await mcpReady;
        return mcpHandler({ req: { raw: request }, env: {} });
      }
      if (!fake.secretOf(script, "BETTER_AUTH_SECRET")) return json(500, { error: "Missing required secret BETTER_AUTH_SECRET" });
      const bearer = /^Bearer (sk_live_\w+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
      if (!bearer && request.method !== "GET" && request.headers.get("origin") !== url.origin) return json(403, { code: "CSRF_ORIGIN_MISMATCH" });
      const apiKey = bearer ? apiKeys.get(bearer) : undefined;
      // Story 3.9: audit-trail's own-events read (actor=self) with a key, as `pnpm app:audit` sends it.
      if (url.pathname === "/api/audit/events" && bearer) {
        if (!apiKey) return json(401, { error: { code: "INVALID_API_KEY" } });
        if (url.searchParams.get("actor") !== "self") return json(403, { error: { code: "FORBIDDEN_PERMISSION" } });
        const own = auditEvents.filter((e) => e.actor_id === `apikey:${apiKey.id}`).reverse();
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return json(200, { events: own.slice(offset, offset + Number(url.searchParams.get("limit") ?? 50)) });
      }
      if (url.pathname.startsWith("/api/usage_ledgers")) {
        if (!apiKey) return json(401, { error: { code: "INVALID_API_KEY" } });
        if (!apiKey.scopes.includes("*") && request.method !== "GET")
          return json(403, { error: { code: "API_KEY_SCOPE", message: "This API key may only read" } });
        const id = url.pathname.split("/")[3];
        if (!id && request.method === "POST") {
          const body = (await request.json()) as Record<string, unknown>;
          if (typeof body.title !== "string") return json(400, { error: { code: "VALIDATION_ERROR" } });
          const item = { id: randomBytes(8).toString("hex"), ...body };
          ledgerRows.set(item.id, item);
          return json(201, { item });
        }
        const item = id ? ledgerRows.get(decodeURIComponent(id)) : undefined;
        return item && request.method === "GET" ? json(200, { item }) : json(404, { error: { code: "NOT_FOUND" } });
      }
      const cookie = /better-auth\.session_token=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
      const user = cookie ? sessions.get(cookie) : undefined;
      // Story 3.5: llm-gateway as the --llm-check deploy runs it (workspace cap 1, wallet reservation first), on the
      // fake's own preview D1 (the real migrated tables). Only a 200 reaches the "model".
      if (url.pathname === "/api/ai/generate") {
        if (!user) return json(401, { error: { code: "UNAUTHORIZED" } });
        ai.uploadBindings = ((fake.metadataOf(script)?.bindings as unknown[] | undefined) ?? []).slice();
        const ws = request.headers.get("x-workspace-id") ?? "";
        if (!/^[0-9a-f-]{36}$/.test(ws)) return json(400, { error: "Missing workspace context" });
        const dbName = `${script}-db`;
        const balance = Number(fake.rows(dbName, `SELECT balance_milli FROM credit_wallets WHERE workspace_id = '${ws}'`)[0]?.balance_milli ?? 0);
        const calls = Number(fake.rows(dbName, `SELECT calls FROM ai_daily_call_counters WHERE scope = 'ws:${ws}'`)[0]?.calls ?? 0);
        if (calls >= 1) return json(429, { error: "This workspace's daily limit on AI calls is reached", code: "DAILY_CAP_REACHED" });
        if (balance < 1000) return json(402, { error: "Insufficient credits", code: "INSUFFICIENT_CREDITS" });
        ai.modelCalls += 1;
        const day = new Date().toISOString().slice(0, 10);
        fake.exec(dbName, "UPDATE credit_wallets SET balance_milli = balance_milli - 1000 WHERE workspace_id = ?", [ws]);
        fake.exec(
          dbName,
          "INSERT INTO credit_ledger (id, workspace_id, user_id, type, amount_milli, balance_after_milli, reason, idempotency_key) VALUES (?, ?, ?, 'deduction', -1000, ?, 'AI generation (reserved)', ?)",
          [randomBytes(6).toString("hex"), ws, user, balance - 1000, `ai:ail_${randomBytes(6).toString("hex")}`],
        );
        for (const scope of ["global", `ws:${ws}`])
          fake.exec(
            dbName,
            "INSERT INTO ai_daily_call_counters (scope, day, calls) VALUES (?, ?, 1) ON CONFLICT (scope, day) DO UPDATE SET calls = calls + 1",
            [scope, day],
          );
        fake.exec(
          dbName,
          "INSERT INTO ai_generation_logs (id, workspace_id, user_id, provider, model, cost_credits, billing_status) VALUES (?, ?, ?, 'workers-ai', '@cf/ibm-granite/granite-4.0-h-micro', 1, 'charged')",
          [`ail_${randomBytes(6).toString("hex")}`, ws, user],
        );
        return json(200, {
          result: { text: "ready", provider: "workers-ai", model: "@cf/ibm-granite/granite-4.0-h-micro", billed: true, costCredits: 1, completionTokens: 2 },
        });
      }
      const body = request.method === "GET" ? {} : ((await request.json().catch(() => ({}))) as { email?: string; password?: string; name?: string });
      const signIn = (email: string) => {
        const token = randomBytes(12).toString("hex");
        sessions.set(token, email);
        return json(200, { token, user: { email } }, { "set-cookie": `better-auth.session_token=${token}; Path=/; HttpOnly; Secure; SameSite=Lax` });
      };
      if (url.pathname === "/api/auth/sign-up/email") {
        users.set(body.email!, body.password!);
        return signIn(body.email!);
      }
      if (url.pathname === "/api/auth/sign-in/email") return users.get(body.email!) === body.password ? signIn(body.email!) : json(401, {});
      if (url.pathname === "/api/auth/sign-out") {
        if (cookie) sessions.delete(cookie);
        return json(200, { success: true }, { "set-cookie": "better-auth.session_token=; Max-Age=0; Path=/" });
      }
      if (url.pathname === "/api/message-outbox") {
        if (request.headers.get(KEY_HEADER) !== fake.secretOf(script, "POC_ACCESS_KEY")) return json(404, {});
        const recipient = url.searchParams.get("recipient");
        return json(200, { messages: outbox.filter((m) => m.recipient === recipient) });
      }
      if (url.pathname === "/api/auth/request-password-reset") {
        if (users.has(body.email!)) {
          const token = randomBytes(12).toString("hex");
          resetTokens.set(token, body.email!);
          outbox.push({
            kind: "password-reset",
            recipient: body.email!,
            body: `Open ${url.origin}/#reset-token=${token} to reset.`,
          });
        }
        return json(200, { status: true, message: "If this email exists in our system, check your email for the reset link" });
      }
      if (url.pathname === "/api/auth/reset-password") {
        const token = (body as { token?: string }).token ?? "";
        const owner = resetTokens.get(token);
        if (!owner) return json(400, { code: "INVALID_TOKEN" });
        resetTokens.delete(token);
        users.set(owner, (body as { newPassword?: string }).newPassword!);
        return json(200, { status: true });
      }
      if (url.pathname === "/api/auth/sign-in/magic-link") {
        if (users.has(body.email!)) {
          const token = randomBytes(12).toString("hex");
          linkTokens.set(token, body.email!);
          outbox.push({ kind: "magic-link", recipient: body.email!, body: `Sign in: ${url.origin}/#magic-token=${token}` });
        }
        return json(200, { status: true });
      }
      if (url.pathname === "/api/auth/magic-link/confirm") {
        if (["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) return json(403, { error: { code: "CROSS_SITE_REFUSED" } });
        const token = (body as { token?: string }).token ?? "";
        const owner = linkTokens.get(token);
        if (!owner) return json(400, { error: { code: "INVALID_TOKEN" } });
        linkTokens.delete(token);
        const session = randomBytes(12).toString("hex");
        sessions.set(session, owner);
        return json(
          200,
          { ok: true, user: { email: owner } },
          { "set-cookie": `better-auth.session_token=${session}; Path=/; HttpOnly; Secure; SameSite=Lax` },
        );
      }
      if (!["/api/auth/me", "/api/workspaces", "/api/api-keys", "/api/audit/events"].includes(url.pathname)) return json(404, {});
      if (!user) return json(401, { error: { code: "UNAUTHORIZED" } });
      if (url.pathname === "/api/api-keys" && request.method === "POST") {
        const rawKey = `sk_live_${randomBytes(24).toString("hex")}`;
        const id = `key_${randomBytes(6).toString("hex")}`;
        apiKeys.set(rawKey, { id, scopes: (body as { scopes?: string[] }).scopes ?? ["*"] });
        // A row that only looks like the app's (not written through the capability): the proof must not count it.
        auditEvents.push({ action: "mcp.tool_call", target_id: "forged", metadata: { phase: "outcome", status: 200, keyId: id }, via_capability: false });
        return json(201, { rawKey, key: { id } });
      }
      if (url.pathname === "/api/audit/events") return json(200, { events: auditEvents.filter((e) => e.action === url.searchParams.get("action")) });
      if (url.pathname === "/api/auth/me") return json(200, { user: { email: user } });
      if (url.pathname === "/api/workspaces" && request.method === "POST") {
        workspaces.set(user, [...(workspaces.get(user) ?? []), body.name!]);
        return json(201, { workspace: { id: crypto.randomUUID(), name: body.name } });
      }
      if (url.pathname === "/api/workspaces") return json(200, { workspaces: (workspaces.get(user) ?? []).map((name) => ({ name, role: "owner" })) });
      return json(404, {});
    };
    return handle;
  }
  const assetBundle = async (input: { project: string; envName: string; files: Record<string, string> }) => ({
    code: `import { randomBytes } from "node:crypto";\n// bundled ${input.project} ${input.envName}\nexport class GraphRunner {}\nexport default { fetch() { return new Response(String(randomBytes(1).length)); } };`,
    compatibilityFlags: ["nodejs_compat"],
  });

  test(
    "a no-key cookie client loads the landing page, signs up, signs in, creates a workspace, resets its password through the outbox and signs in by a sign-in link once; unchanged redeploy writes nothing; a changed page is served; teardown leaves nothing",
    { timeout: 180_000 },
    async () => {
      const { fake, root, lines, deps } = world();
      let generated: string | null = null;
      const result = await runLiveStudioDeploy({
        ...deps,
        blueprint: "reference-ai-saas",
        bundle: assetBundle,
        workerFetch: referenceWorker(fake),
        readGeneratedSecret: async (studio, project, name) => (generated = await readGeneratedSecretFromVault(studio, project, name)),
      });
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect(result.completed).toBe(true);
      const steps = result.steps as Record<string, Record<string, unknown>>;
      expect(steps.deploy_preview).toMatchObject({ healthzWithoutKey: 200 });
      expect(steps.publicClient).toMatchObject({
        accessKeySent: false,
        landing: { status: 200, isTemplatePage: true, securityHeaders: { xContentTypeOptions: "nosniff" } },
        noSessionWorkspaces: 401,
        signUp: 200,
        signIn: 200,
        sessionCookie: true,
        me: { status: 200, sameUser: true },
        workspaceCreated: { status: 201 },
        workspaceListed: true,
        workflowTriggerWithoutKey: 401,
        readyzWithoutKey: 401,
      });
      expect(steps.email).toMatchObject({
        accessKeySentByClient: false,
        reset: {
          requestKnown: 200,
          sameAnswerForUnknownEmail: true,
          outboxReadWithoutKey: 404,
          outboxWithoutKeyLikeMissingPath: true,
          outboxReadWithKey: 200,
          mailFound: true,
          linkToAppPage: true,
          tokenOnlyInFragment: true,
          complete: 200,
          secondUseOfToken: 400,
          oldPasswordSignIn: 401,
          newPasswordSignIn: 200,
          meAfterReset: { status: 200, sameUser: true },
          tokenInAnyAnswer: false,
        },
        magicLink: {
          request: 200,
          mailFound: true,
          linkToAppPage: true,
          tokenOnlyInFragment: true,
          crossSiteConfirm: 403,
          firstUse: { status: 200, sessionCookie: true },
          meByLink: { status: 200, sameUser: true },
          secondUse: { status: 400, refused: true },
          passwordStillSignsInAfterLink: 200,
          tokenInAnyAnswer: false,
        },
      });
      // Story 3.8: a second agent through the app's MCP server, with scoped keys only.
      expect(steps.mcp).toMatchObject({
        accessKeySent: false,
        keysCreated: { full: 201, read: 201 },
        withoutKey: 401,
        cookieOnly: 401,
        benchmarkLine12: { outcome: "pass" },
        agent: {
          protocolVersion: "2025-11-25",
          entity: "usage_ledgers",
          create: { tool: "create_usage_ledgers", status: 201 },
          read: { tool: "get_usage_ledgers", status: 200, sameRow: true },
          readOnlyKey: { writeToolsListed: 0, writeRefusedStatus: 403, writeRefusedCode: "API_KEY_SCOPE" },
        },
        sameAnswerOverHttp: true,
        audit: {
          status: 200,
          attemptRows: 3,
          outcomeRows: 3,
          everyAttemptHasOutcome: true,
          rowsNameToolStatusAndKey: true,
          fullKeyOutcomeRows: 2,
          argumentsOrKeysInRows: false,
        },
        // Story 3.9: pnpm app:audit, with each key, lists exactly that key's calls.
        auditCli: {
          benchmarkLine11: { outcome: "pass" },
          keys: [
            { label: "full key", exitCode: 0, listed: ["create_usage_ledgers 201", "get_usage_ledgers 200"], match: true, error: null },
            { label: "read-only key", exitCode: 0, listed: ["create_usage_ledgers 403"], match: true, error: null },
          ],
        },
      });
      expect(steps.redeployUnchanged).toMatchObject({ action: "noop", writeCalls: 0 });
      expect(steps.pageChange).toMatchObject({ newPageServed: true });
      expect(fake.assetUploads().length).toBeGreaterThanOrEqual(4); // three files, then the changed page only
      expect(result.teardown!.leftBehind).toEqual([]);
      expect(fake.state().scripts).toEqual([]);

      const resultText = readFileSync(join(root, "evidence", "deployed", REFERENCE_APP_RESULT_FILE), "utf8");
      const callsText = readFileSync(join(root, "evidence", "deployed", REFERENCE_APP_CALLS_FILE), "utf8");
      expect(JSON.parse(resultText).blueprint).toBe("reference-ai-saas");
      expect(callsText).toContain("/assets-upload-session");
      expect(callsText).toContain("/workers/assets/upload");
      for (const secret of [TOKEN, ACCOUNT, ROOT_SECRET, generated!]) {
        expect(resultText).not.toContain(secret);
        expect(callsText).not.toContain(secret);
      }
      expect(callsText).not.toMatch(/fake-asset-(upload|completion)-/);
    },
  );

  test(
    "story 3.5: without --llm-check the test deploy runs llm-gateway with dailyCallCap 0, and the Worker gets the AI binding",
    { timeout: 180_000 },
    async () => {
      const { fake, lines, deps } = world();
      const ai = { modelCalls: 0, uploadBindings: [] as unknown[] };
      const result = await runLiveStudioDeploy({ ...deps, blueprint: "reference-ai-saas", bundle: assetBundle, workerFetch: referenceWorker(fake, ai) });
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect((result.steps as Record<string, unknown>).llm).toEqual({ ran: false, deployedDailyCallCap: 0 });
      // Read back from the build Studio deployed: generation is off.
      expect((result.steps as Record<string, unknown>).deployedLlmCaps).toMatchObject({ dailyCallCap: 0 });
      expect(ai.modelCalls).toBe(0);
      expect(referenceLlmCapsOps(false)).toEqual([{ opId: "llm-live-caps", type: "configure_brick", brickId: "llm-gateway", config: { dailyCallCap: 0 } }]);
    },
  );

  test(
    "story 3.5 --llm-check: an empty wallet gets 402, the funded wallet pays one Workers AI call once, the next is over the cap (429); at most 5 requests; evidence holds no prompt or text",
    { timeout: 180_000 },
    async () => {
      const { fake, root, lines, deps } = world();
      const ai = { modelCalls: 0, uploadBindings: [] as unknown[] };
      const result = await runLiveStudioDeploy({
        ...deps,
        blueprint: "reference-ai-saas",
        llmCheck: true,
        bundle: assetBundle,
        workerFetch: referenceWorker(fake, ai),
      });
      expect(result.stoppedBecause, lines.join("\n")).toBeNull();
      expect(result.completed).toBe(true);
      const llm = (result.steps as Record<string, Record<string, unknown>>).llm!;
      expect(llm).toMatchObject({
        ran: true,
        deployedCaps: { dailyCallCap: 2, workspaceDailyCallCap: 1, maxTokens: 64 },
        generateRequestsSent: 3,
        modelCallsUsed: 1,
        insufficientCredit: { status: 402, code: "INSUFFICIENT_CREDITS", after: { workspaceCalls: 0, generationRows: 0, aiLedgerRows: 0 } },
        charged: {
          status: 200,
          provider: "workers-ai",
          model: "@cf/ibm-granite/granite-4.0-h-micro",
          billed: true,
          costCredits: 1,
          fundedMilli: LIVE_LLM_FUNDED_MILLI,
          after: { balanceMilli: LIVE_LLM_FUNDED_MILLI - 1000, aiLedgerRows: 1, aiLedgerMilli: -1000, workspaceCalls: 1 },
        },
        overCap: { status: 429, code: "DAILY_CAP_REACHED", after: { balanceMilli: LIVE_LLM_FUNDED_MILLI - 1000, aiLedgerRows: 1, workspaceCalls: 1 } },
      });
      expect(ai.modelCalls).toBe(1);
      // The caps were read back from the build Studio deployed, before any generate request.
      expect((result.steps as Record<string, unknown>).deployedLlmCaps).toEqual({ dailyCallCap: 2, workspaceDailyCallCap: 1, maxTokens: 64 });
      // The uploaded Worker carried the Workers AI binding (Studio read it from the assembled wrangler.jsonc).
      expect(ai.uploadBindings).toContainEqual({ type: "ai", name: "AI" });
      expect(lines.join("\n")).toMatch(/4-llm\. Workers AI: no credit 402, charged 200 .* over the cap 429; 3 requests sent, 1 reached the model/);
      expect(result.teardown!.leftBehind).toEqual([]);
      const resultText = readFileSync(join(root, "evidence", "deployed", REFERENCE_APP_RESULT_FILE), "utf8");
      expect(resultText).toContain('"modelCallsUsed": 1');
      expect(resultText).not.toContain("Reply with the single word");
      expect(resultText).not.toContain('"ready"');
      expect(LIVE_LLM_MAX_GENERATE_REQUESTS).toBe(5);
      expect(LIVE_LLM_REQUEST_MAX_TOKENS).toBeLessThanOrEqual(64);
      expect(referenceLlmCapsOps(true)[0]!.config).toEqual({ dailyCallCap: 2, workspaceDailyCallCap: 1, maxTokens: 64 });
    },
  );

  test("story 3.5 --llm-check: a charged call that does not debit the wallet stops the proof, and it still tears down", { timeout: 180_000 }, async () => {
    const { fake, lines, deps } = world();
    const ai = { modelCalls: 0, uploadBindings: [] as unknown[] };
    const worker = referenceWorker(fake, ai);
    // An app that answers 200 but charges nothing: the proof must refuse it.
    const freeLunch = async (request: Request) => {
      if (new URL(request.url).pathname === "/api/ai/generate" && request.method === "POST") {
        const res = await worker(request);
        if (res.status !== 200) return res;
        const dbName = `${new URL(request.url).hostname.split(".")[0]}-db`;
        fake.exec(dbName, "UPDATE credit_wallets SET balance_milli = ?", [LIVE_LLM_FUNDED_MILLI]);
        fake.exec(dbName, "DELETE FROM credit_ledger");
        return res;
      }
      return worker(request);
    };
    const result = await runLiveStudioDeploy({ ...deps, blueprint: "reference-ai-saas", llmCheck: true, bundle: assetBundle, workerFetch: freeLunch });
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause, lines.join("\n")).toMatch(/debited exactly once/);
    expect(result.teardown!.leftBehind).toEqual([]);
    expect(fake.state().scripts).toEqual([]);
  });

  test(
    "story 3.5 --llm-check: a deployed build without the configured caps stops the proof before any generate request, and it tears down",
    { timeout: 180_000 },
    async () => {
      const { fake, lines, deps } = world();
      const ai = { modelCalls: 0, uploadBindings: [] as unknown[] };
      let generateRequests = 0;
      const worker = referenceWorker(fake, ai);
      const counting = async (request: Request) => {
        if (new URL(request.url).pathname === "/api/ai/generate") generateRequests += 1;
        return worker(request);
      };
      for (const entry of [
        'app.route("/api", createAiRoutes({ provider: "workers-ai", maxTokens: 256, dailyCallCap: 200, workspaceDailyCallCap: 50 }));',
        "// no llm-gateway here",
      ]) {
        const result = await runLiveStudioDeploy({
          ...deps,
          ledgerStore: memoryStore(),
          blueprint: "reference-ai-saas",
          llmCheck: true,
          bundle: assetBundle,
          workerFetch: counting,
          readDeployedEntry: async () => entry,
        });
        expect(result.completed).toBe(false);
        expect(result.stoppedBecause, lines.join("\n")).toMatch(/the deployed build runs llm-gateway with the caps this run configured/);
        expect(result.teardown!.leftBehind).toEqual([]);
      }
      expect(generateRequests).toBe(0);
      expect(ai.modelCalls).toBe(0);
      expect(fake.state().scripts).toEqual([]);
    },
  );

  test("story 3.5: llmCapsFromEntry reads the caps an assembled entry bakes into createAiRoutes", () => {
    expect(
      llmCapsFromEntry(
        'x\napp.route("/api", createAiRoutes({ provider: "workers-ai", maxTokens: 64, charger: walletCharger, dailyCallCap: 2, workspaceDailyCallCap: 1 }));',
      ),
    ).toEqual({ dailyCallCap: 2, workspaceDailyCallCap: 1, maxTokens: 64 });
    expect(llmCapsFromEntry("createAiRoutes({ maxTokens: 64, workspaceDailyCallCap: 1 })")).toBeNull();
    expect(llmCapsFromEntry("no routes")).toBeNull();
    const assembledReference = assemble(referencePreset, catalog);
    if (!assembledReference.ok) throw new Error(assembledReference.errors.join("; "));
    expect(llmCapsFromEntry(assembledReference.files["src/index.ts"]!)).toEqual({ dailyCallCap: 200, workspaceDailyCallCap: 50, maxTokens: 256 });
  });

  test("story 3.5: SIGINT or SIGTERM runs the teardown once, then exits; the handlers can be removed", async () => {
    const handlers = new Map<string, () => void>();
    const proc = {
      once: (signal: "SIGINT" | "SIGTERM", handler: () => void) => handlers.set(signal, handler),
      removeListener: (signal: "SIGINT" | "SIGTERM") => handlers.delete(signal),
    };
    let teardowns = 0;
    const exits: number[] = [];
    const logged: string[] = [];
    const remove = installSignalTeardown(
      proc,
      async () => (teardowns += 1),
      (code) => exits.push(code),
      (line) => logged.push(line),
    );
    expect([...handlers.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
    handlers.get("SIGINT")!();
    handlers.get("SIGTERM")!(); // a second signal while tearing down is ignored
    await new Promise((r) => setTimeout(r, 0));
    expect(teardowns).toBe(1);
    expect(exits).toEqual([130]);
    expect(logged[0]).toMatch(/SIGINT: tearing down/);
    remove();
    expect(handlers.size).toBe(0);

    // A teardown that fails says so and exits non-zero.
    const failing = installSignalTeardown(
      proc,
      async () => Promise.reject(new Error("API down")),
      (code) => exits.push(code),
      (line) => logged.push(line),
    );
    handlers.get("SIGTERM")!();
    await new Promise((r) => setTimeout(r, 0));
    expect(exits).toEqual([130, 1]);
    expect(logged.join("\n")).toMatch(/teardown after SIGTERM failed: API down/);
    failing();
  });

  test("story 3.5: --llm-check is refused for any blueprint but reference-ai-saas, before anything is sent", async () => {
    const { fake, deps } = world();
    const before = fake.requests.length;
    await expect(runLiveStudioDeploy({ ...deps, llmCheck: true })).rejects.toThrow(/--llm-check runs only with --blueprint reference-ai-saas/);
    await expect(runLiveStudioDeploy({ ...deps, blueprint: "core-auth", llmCheck: true })).rejects.toThrow(/reference-ai-saas/);
    expect(fake.requests.length).toBe(before);
  });

  test("--foreign-ledger accepts only another run's ledger: suffix, own-prefixed names, not this run's suffix", () => {
    const ledger = (suffix: string, names: string[]) =>
      JSON.stringify({ suffix, entries: names.map((name, i) => ({ kind: "worker_script", name, status: i === 0 ? "created" : "removed" })) });
    expect(readForeignLedger(ledger("e9e33e6d", ["px-tangebricks-test-e9e33e6d-studio", "px-tangebricks-test-e9e33e6d-old"]), "0a1b2c3d")).toEqual([
      { kind: "worker_script", name: "px-tangebricks-test-e9e33e6d-studio" },
    ]);
    expect(() => readForeignLedger("not json")).toThrow(/not JSON/);
    expect(() => readForeignLedger(JSON.stringify({ entries: [] }))).toThrow(/suffix/);
    expect(() => readForeignLedger(JSON.stringify({ suffix: "e9e33e6d" }))).toThrow(/entries/);
    expect(() => readForeignLedger(ledger("e9e33e6d", ["px-tangebricks-test-ffffffff-studio"]))).toThrow(/does not carry its own prefix/);
    expect(() => readForeignLedger(ledger("e9e33e6d", ["someone-elses-app"]))).toThrow(/does not carry/);
    expect(() => readForeignLedger(ledger("0a1b2c3d", ["px-tangebricks-test-0a1b2c3d-studio"]), "0a1b2c3d")).toThrow(/own ledger/);
  });

  test("another run's ledgered resources (--foreign-ledger) are left alone: the run goes ahead and never touches them", { timeout: 180_000 }, async () => {
    const { fake, deps } = world();
    fake.seedScript("px-tangebricks-test-ffffffff-studio");
    const refused = await runLiveStudioDeploy({ ...deps, blueprint: "reference-ai-saas", bundle: assetBundle, workerFetch: referenceWorker(fake) }).catch(
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(LiveProofRefusal);
    const result = await runLiveStudioDeploy({
      ...deps,
      blueprint: "reference-ai-saas",
      bundle: assetBundle,
      workerFetch: referenceWorker(fake),
      foreignResources: [{ kind: "worker_script", name: "px-tangebricks-test-ffffffff-studio" }],
    });
    expect(result.completed).toBe(true);
    expect(result.teardown!.leftBehind).toEqual([]);
    expect(fake.state().scripts.map((s) => s.name)).toEqual(["px-tangebricks-test-ffffffff-studio"]);
  });
});
