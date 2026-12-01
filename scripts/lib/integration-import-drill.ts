// Story 6.13, --integration-import-check: the live drill of "import your own API", on the reference app and the owner's
// test account (resources named px-tangebricks-test-<8 hex>-..., ledgered, torn down by the caller):
//
//   1. The reference app is applied through Studio (llm-gateway with dailyCallCap 0, checked in the deployed build: no
//      model call can happen).
//   2. A public spec URL is imported through Studio's API as the owner: the preview (lenient importer, generated
//      curation) answers the report.
//   3. Refusals, all before any request to the target: a private address, the metadata address, a loopback address and a
//      plain-http URL (IMPORT_URL_FORBIDDEN / IMPORT_URL_NOT_HTTPS), and a spec over 2 MiB (413 IMPORT_SPEC_TOO_LARGE).
//   4. The owner approves one operation: the import proposal is created and accepted in Studio; the project's state holds
//      the integration (manifest, spec hash, source; no spec, no credential) and one workflow runs its node.
//   5. The project is deployed to preview; the build carries project-integrations.json.
//   6. The workflow is run once on the deployed preview (a signed run, with the preview's access key); Cloudflare's own
//      record of the Workflow run shows the imported operation's step succeeded: one GET to the public API, from the
//      deployed app.
//
// The public API (DEFAULT_IMPORT_API) is chosen for the constraints of the plan: a read-only GET, no auth, no rate-limit
// risk for one call, stable and well known. See docs/integration-importer.md ("Import your own API").
import type { CallLine, StudioCall } from "./live-studio.ts";
import type { EnvironmentBuild } from "./upgrade-drill-run.ts";
import { buildImportOps } from "../../packages/blueprint/src/index.ts";
import { instantiateStarterTemplateForProject } from "../../apps/studio-api/src/templates.ts";
import { PROJECT_INTEGRATIONS_FILE } from "../../packages/assembler/src/index.ts";
import { IMPORT_SPEC_MAX_BYTES } from "../../apps/studio-api/src/integration-import.ts";
import { KEY_HEADER } from "../../packages/deploy/src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../../packages/deploy/src/worker/proof-routes.ts";
import { signControlPlaneRequest } from "../../packages/telemetry/src/index.ts";

export const INTEGRATION_IMPORT_RESULT_FILE = "studio-integration-import-result.json";
export const INTEGRATION_IMPORT_CALLS_FILE = "studio-integration-import-calls.json";

/**
 * The public API the live drill imports and calls once. httpbin.org: its spec (Swagger 2.0) is served by the API itself
 * at https://httpbin.org/spec.json; GET /get echoes the request and changes nothing; it needs no auth and no key; one
 * call is far below any limit; it has been the standard HTTP test service for over a decade.
 */
export const DEFAULT_IMPORT_API = {
  specUrl: "https://httpbin.org/spec.json",
  app: "httpbin",
  operation: "get_get",
  why: "read-only GET (GET /get echoes the request), no auth, one call, stable and well known; its Swagger 2.0 spec is served by the API itself",
} as const;

export interface ImportApiChoice {
  specUrl: string;
  app: string;
  operation: string;
  why?: string;
}

/** The workflow the drill adds: a manual trigger, then the imported operation. */
export const IMPORT_CHECK_WORKFLOW_ID = "import-check";
const IMPORT_NODE_ID = "call";

export const INTEGRATION_IMPORT_MECHANISM =
  "The reference app applied through Studio; a public spec URL imported through Studio's import routes as the owner (preview, then a set_integration proposal the owner accepts); a workflow with the imported node; the project deployed to preview through Studio; one signed run on the deployed preview, read back from Cloudflare's own record of the Workflow run.";

/** URLs refused before any request is made to them, with the code each must get. */
export const REFUSED_SPEC_URLS: ReadonlyArray<{ url: string; code: string; what: string }> = [
  { url: "https://10.0.0.1/openapi.json", code: "IMPORT_URL_FORBIDDEN", what: "a private address" },
  { url: "https://169.254.169.254/latest/meta-data/", code: "IMPORT_URL_FORBIDDEN", what: "the metadata address" },
  { url: "https://127.0.0.1/openapi.json", code: "IMPORT_URL_FORBIDDEN", what: "a loopback address" },
  { url: "http://httpbin.org/spec.json", code: "IMPORT_URL_NOT_HTTPS", what: "plain http" },
];

/**
 * One answer of the deployed preview, and whether it came from this Worker (a JSON body) or from Cloudflare in front of
 * it (its HTML error page: `page` keeps its title, status code line and cf-ray, never the whole page).
 */
interface WorkerAnswer {
  status: number;
  fromWorker: boolean;
  body?: Record<string, unknown>;
  page?: { title: string | null; cfRay: string | null; server: string | null };
}

async function answerOf(res: Response): Promise<WorkerAnswer> {
  const text = await res.text();
  try {
    const body = JSON.parse(text) as unknown;
    if (body !== null && typeof body === "object" && !Array.isArray(body))
      return { status: res.status, fromWorker: true, body: body as Record<string, unknown> };
  } catch {
    // not JSON: not this Worker's answer
  }
  return {
    status: res.status,
    fromWorker: false,
    page: {
      title: /<title>([^<]{0,200})<\/title>/i.exec(text)?.[1]?.trim() ?? null,
      cfRay: res.headers.get("cf-ray"),
      server: res.headers.get("server"),
    },
  };
}

export interface IntegrationImportDrillParams {
  call: StudioCall;
  /** POSTs an uploaded spec to Studio as the raw request body (Studio's upload form for the import routes). */
  postRawSpec: (path: string, text: string, session: string, orgId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
  session: string;
  orgId: string;
  project: string;
  steps: Record<string, unknown>;
  secrets: Record<string, string>;
  say: (line: string) => void;
  must: (what: string, ok: boolean, detail: unknown) => void;
  setPhase: (phase: string) => void;
  calls: CallLine[];
  workerFetch: (request: Request) => Promise<Response>;
  randomHex: (bytes: number) => string;
  sleep: (ms: number) => Promise<void>;
  pollTimeoutMs: number;
  pollIntervalMs: number;
  readGeneratedSecret: () => Promise<string | null>;
  readEnvBuild: (envName: string) => Promise<EnvironmentBuild | null>;
  /** The preview's access key and the project's control-plane secret: a run on the deployed preview is signed with them. */
  previewAccessKey: string;
  controlPlaneSecret: string;
  /** Cloudflare's own record of a run of the preview's Workflow (describeWorkflowRun through the guard, redacted). */
  describeRun: (instanceId: string) => Promise<Record<string, unknown>>;
  llmCapsOps: Array<Record<string, unknown>>;
  llmCapsFromEntry: (entry: string) => { dailyCallCap: number } | null;
  api: ImportApiChoice;
}

const codeOf = (body: Record<string, unknown>) => (body.error as { code?: string } | undefined)?.code;

/** The add_workflow op of the drill: trigger.manual, then the imported operation's node. */
export function importCheckWorkflowOp(app: string, operation: string, opId: string): Record<string, unknown> {
  return {
    opId,
    type: "add_workflow",
    workflow: {
      id: IMPORT_CHECK_WORKFLOW_ID,
      name: "Import check",
      nodes: [
        { id: "start", type: "trigger.manual", data: {} },
        { id: IMPORT_NODE_ID, type: `int:${app}.${operation}`, data: {} },
      ],
      edges: [{ id: "e1", source: "start", target: IMPORT_NODE_ID }],
    },
  };
}

export async function runIntegrationImportDrill(p: IntegrationImportDrillParams): Promise<void> {
  const { call, session, orgId, project, must, say, api } = p;
  const drill: Record<string, unknown> = {
    ran: true,
    mechanism: INTEGRATION_IMPORT_MECHANISM,
    api: { specUrl: api.specUrl, app: api.app, operation: api.operation, ...(api.why ? { why: api.why } : {}) },
  };
  p.steps.integrationImport = drill;
  const importPath = (kind: "preview" | "proposal") => `/api/projects/${project}/integrations/import/${kind}`;

  // ---- 1. the reference app (generation off)
  p.setPhase("blueprint");
  const template = instantiateStarterTemplateForProject("reference-ai-saas", project);
  must("the reference-ai-saas template exists", template !== null, {});
  const applied = await call(
    "POST",
    `/api/projects/${project}/ops`,
    { summary: "Live import drill (story 6.13)", ops: [...buildImportOps(template!.state, undefined, "reference"), ...p.llmCapsOps] },
    session,
    orgId,
  );
  must("applying the reference-ai-saas template", applied.status === 200, applied);

  // ---- 2. the preview of a public spec URL
  p.setPhase("import-preview");
  const previewed = await call(
    "POST",
    importPath("preview"),
    { app: api.app, source: { kind: "url", url: api.specUrl }, operations: [api.operation] },
    session,
    orgId,
  );
  must("previewing the public spec through Studio", previewed.status === 200, previewed);
  const preview = previewed.body.preview as {
    specHash: string;
    format: string;
    baseUrl: string;
    allowedHosts: string[];
    authType: string;
    selection: string[];
    blockingOperations: string[];
    cap: { total: number };
    report: { summary: Record<string, number>; entries: unknown[] };
    acknowledgements: unknown[];
  };
  must("the operation is in the spec and not blocking", preview.selection.includes(api.operation) && preview.blockingOperations.length === 0, {
    selection: preview.selection,
    blocking: preview.blockingOperations,
  });
  drill.preview = {
    specHash: preview.specHash,
    format: preview.format,
    baseUrl: preview.baseUrl,
    allowedHosts: preview.allowedHosts,
    authType: preview.authType,
    operationsInSpec: preview.cap.total,
    selected: preview.selection,
    report: preview.report.summary,
    acknowledgements: preview.acknowledgements.length,
  };
  say(`1i. previewed ${api.specUrl} through Studio: ${preview.format}, ${preview.cap.total} operations, report ${JSON.stringify(preview.report.summary)}`);

  // ---- 3. refusals: no request is made to any of these
  p.setPhase("import-refusals");
  const refusals: Record<string, unknown> = {};
  for (const refused of REFUSED_SPEC_URLS) {
    const res = await call("POST", importPath("preview"), { app: `${api.app}-refused`, source: { kind: "url", url: refused.url } }, session, orgId);
    refusals[refused.what] = { status: res.status, code: codeOf(res.body) };
    must(`a spec URL at ${refused.what} is refused (${refused.code})`, res.status === 400 && codeOf(res.body) === refused.code, res);
  }
  // An upload is the raw request body (the rest in the query), so the 2 MiB cap is counted on the spec's own bytes.
  const oversized = await p.postRawSpec(
    `${importPath("preview")}?app=${encodeURIComponent(`${api.app}-large`)}&filename=large.json`,
    `{"openapi":"3.0.3","padding":"${"x".repeat(IMPORT_SPEC_MAX_BYTES)}"}`,
    session,
    orgId,
  );
  refusals.oversizedSpec = { status: oversized.status, code: codeOf(oversized.body) };
  must("a spec over 2 MiB is refused (413 IMPORT_SPEC_TOO_LARGE)", oversized.status === 413 && codeOf(oversized.body) === "IMPORT_SPEC_TOO_LARGE", oversized);
  drill.refusals = refusals;
  say(`2i. refused before any request: private, metadata, loopback and http URLs; a spec over 2 MiB (413)`);

  // ---- 4. the owner approves one operation, and wires it into a workflow
  p.setPhase("import-approve");
  const proposed = await call(
    "POST",
    importPath("proposal"),
    { app: api.app, source: { kind: "url", url: api.specUrl }, operations: [api.operation], expectedSpecHash: preview.specHash },
    session,
    orgId,
  );
  must("creating the import proposal", proposed.status === 200 && proposed.body.status === "pending", proposed);
  const proposalId = String(proposed.body.proposalId);
  const accepted = await call("POST", `/api/projects/${project}/proposals/${proposalId}/accept`, {}, session, orgId);
  must("the owner accepts the import proposal", accepted.status === 200, accepted);
  const state = await call("GET", `/api/projects/${project}`, undefined, session, orgId);
  const record = ((state.body.state as { integrations?: Record<string, Record<string, unknown>> } | undefined)?.integrations ?? {})[api.app] as
    | { manifest: { operations: Array<{ operationId: string }>; allowedHosts: string[] }; specHash: string; source: unknown; acknowledgedBy?: string }
    | undefined;
  must("the project's state holds the imported integration", record?.manifest.operations.some((o) => o.operationId === api.operation) === true, {
    found: Boolean(record),
  });
  const wired = await call(
    "POST",
    `/api/projects/${project}/ops`,
    { summary: "Wire the imported operation (story 6.13)", ops: [importCheckWorkflowOp(api.app, api.operation, `import-check-${p.randomHex(3)}`)] },
    session,
    orgId,
  );
  must("adding the workflow with the imported node", wired.status === 200, wired);
  drill.approve = {
    proposalId,
    accepted: accepted.status,
    stored: {
      operations: record!.manifest.operations.map((o) => o.operationId),
      allowedHosts: record!.manifest.allowedHosts,
      specHash: record!.specHash,
      source: record!.source,
    },
    acknowledgedByRecorded: typeof record!.acknowledgedBy === "string",
    workflow: wired.status,
  };
  say(`3i. the owner accepted the import; int:${api.app}.${api.operation} is wired into workflow ${IMPORT_CHECK_WORKFLOW_ID}`);

  // ---- 5. deploy the preview
  p.setPhase("deploy-preview");
  const dep = await call("POST", `/api/projects/${project}/environments/preview/deploy`, {}, session, orgId);
  const generated = await p.readGeneratedSecret();
  if (generated) p.secrets.generatedBetterAuthSecret = generated;
  must("deploying the reference app with the import to preview", dep.status === 200 && dep.body.ok === true, dep);
  const previewUrl = String((dep.body.deployment as { url?: string } | undefined)?.url ?? "");
  must("the preview deploy gave a workers.dev address", /^https:\/\/[^/]+\.workers\.dev/.test(previewUrl), { url: previewUrl });
  const origin = new URL(previewUrl).origin;
  const build = await p.readEnvBuild("preview");
  const caps = p.llmCapsFromEntry(build?.files["src/index.ts"] ?? "");
  must("the deployed build runs llm-gateway with dailyCallCap 0 (no model call can happen)", caps?.dailyCallCap === 0, { caps });
  const shipped = build?.files[PROJECT_INTEGRATIONS_FILE] ?? "";
  must(`the deployed build carries ${PROJECT_INTEGRATIONS_FILE} with the import`, shipped.includes(`"app": "${api.app}"`), { present: shipped.length > 0 });
  let healthz = 0;
  for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    healthz = await p
      .workerFetch(new Request(`${origin}/healthz`, { redirect: "manual" }))
      .then((r) => r.status)
      .catch(() => 0);
    if (healthz === 200) break;
  }
  must("preview /healthz", healthz === 200, { healthz });
  drill.deploy = { status: dep.status, buildCarriesImport: true, healthz };

  // ---- 6. one run of the imported operation, from the deployed preview
  p.setPhase("import-run");
  // /healthz is public and answered by the project; the signed run is a key-only control-plane route, which a new
  // workers.dev address (just redeployed by the secrets Studio sets after the upload) can still answer with Cloudflare's
  // own error page instead of this Worker for a while. So: first wait until a key-only route answers from this Worker
  // (GET /readyz with the access key, JSON), then start the run, asking again while the answer is Cloudflare's page and
  // not the Worker's (nothing was started then; each attempt is signed afresh with a new request id).
  let readyz: WorkerAnswer = { status: 0, fromWorker: false };
  for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    readyz = await answerOf(await p.workerFetch(new Request(`${origin}/readyz`, { headers: { [KEY_HEADER]: p.previewAccessKey }, redirect: "manual" })));
    if (readyz.fromWorker) break;
  }
  must("a key-only route of the preview answers from the Worker (GET /readyz with the access key)", readyz.fromWorker, readyz);
  const workspaceId = `ws_import_${p.randomHex(4)}`;
  const attempts: WorkerAnswer[] = [];
  let requestId = "";
  let startedRes: WorkerAnswer = { status: 0, fromWorker: false };
  for (const started = Date.now(); attempts.length === 0 || Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    requestId = crypto.randomUUID();
    const body = JSON.stringify({ requestId, graphId: IMPORT_CHECK_WORKFLOW_ID, workspaceId, payload: {} });
    const signature = await signControlPlaneRequest(p.controlPlaneSecret, "POST", WORKFLOW_RUNS_PATH, body);
    startedRes = await answerOf(
      await p.workerFetch(
        new Request(`${origin}${WORKFLOW_RUNS_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json", [KEY_HEADER]: p.previewAccessKey, ...signature },
          body,
          redirect: "manual",
        }),
      ),
    );
    attempts.push(startedRes);
    if (startedRes.fromWorker) break;
  }
  const startedBody = startedRes.body ?? {};
  must("starting the signed run on the preview", startedRes.status === 202, { url: `${origin}${WORKFLOW_RUNS_PATH}`, attempts });
  const instanceId = String(startedBody.id ?? requestId);
  let instance: Record<string, unknown> = {};
  for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    instance = await p.describeRun(instanceId);
    if (["complete", "errored", "terminated"].includes(String(instance.status))) break;
  }
  // The deployed graph suffixes node ids (`call` runs as step `node:call-1`, as live runs show), so match the id with or without it.
  const nodeStepName = new RegExp(String.raw`^node:${IMPORT_NODE_ID}(?:-\d+)?$`);
  const nodeStep = ((instance.steps as Array<{ name: string; success: boolean | null }> | undefined) ?? []).filter((s) => nodeStepName.test(s.name));
  drill.run = {
    readyz: readyz.status,
    started: startedRes.status,
    startAttempts: attempts.map((a) => ({ status: a.status, fromWorker: a.fromWorker, ...(a.page ? { page: a.page } : {}) })),
    instance,
    importedStepRuns: nodeStep.length,
  };
  must(
    `the imported operation ran once from the deployed preview (Workflow ${String(instance.status)})`,
    instance.status === "complete" && instance.success !== false && nodeStep.length === 1 && nodeStep[0]!.success === true,
    drill.run,
  );
  say(`4i. int:${api.app}.${api.operation} ran once on the deployed preview: Workflow ${String(instance.status)}, its step succeeded`);
}
