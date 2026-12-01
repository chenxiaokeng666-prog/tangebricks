// Story 6.13: import your own API from Studio and MCP. Every row of the plan's I/O matrix, against made-up hosts
// (`*.example`) only: the spec URLs are answered by a stub fetch passed through the app's seam, and host resolution is
// an offline table, so no test reaches a real address. The spec under test embeds a literal key in a default, an example
// and a server URL; the last checks scan every answer, the stored state, the proposal and the audit rows for it.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import { createStudioApiApp, ensureStudioD1Schema } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";
import { IMPORT_SPEC_MAX_BYTES } from "../src/integration-import.ts";
import { defaultOwnerSessionHeaders, signInTestHuman } from "./human-session.ts";
import { ensureTestProjectToken } from "./project-token.ts";

const studioEnv = env as unknown as StudioApiEnv;
const LEAKED_KEY = ["sk", "live", "51HcanaryLEAKEDKEY0123456789abcd"].join("_");
const LEAKED_TOKEN = "Zx9canaryTOKEN44551122aabbccddeeff";
const PUBLIC_IP = "93.184.216.34";

/** An OpenAPI 3 spec with a key in the security scheme's example, a header default and a server URL's query. */
function petstoreSpec(extraOps = 0) {
  const paths: Record<string, unknown> = {
    "/pets": {
      get: {
        operationId: "listPets",
        summary: "List pets",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "X-API-Key", in: "header", schema: { type: "string", default: LEAKED_KEY }, example: LEAKED_KEY },
        ],
        responses: {
          "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { count: { type: "integer" } } } } } },
        },
      },
    },
    "/pets/{petId}": {
      get: {
        operationId: "getPet",
        summary: "Get a pet",
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok" } },
      },
    },
    "/status": {
      get: {
        operationId: "getStatus",
        summary: "Status on another host",
        servers: [{ url: "https://status.other.example" }],
        responses: { "200": { description: "ok" } },
      },
    },
  };
  for (let i = 0; i < extraOps; i++)
    paths[`/extra/${i}`] = { get: { operationId: `extra${String(i).padStart(2, "0")}`, responses: { "200": { description: "ok" } } } };
  return {
    openapi: "3.0.3",
    info: { title: "Petstore", version: "1.2.3" },
    servers: [{ url: `https://mirror.petstore.example/v1?token=${LEAKED_TOKEN}` }, { url: "https://api.petstore.example/v1" }],
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key", "x-example": LEAKED_KEY } } },
    security: [{ key: [] }],
    paths,
  };
}

const swagger2Spec = {
  swagger: "2.0",
  info: { title: "Legacy", version: "1.0.0" },
  host: "legacy.example",
  basePath: "/api",
  schemes: ["https"],
  paths: { "/items": { get: { operationId: "listItems", responses: { "200": { description: "ok" } } } } },
};

const discoverySpec = {
  kind: "discovery#restDescription",
  discoveryVersion: "v1",
  id: "books:v1",
  name: "books",
  version: "v1",
  protocol: "rest",
  rootUrl: "https://books.example/",
  servicePath: "books/v1/",
  resources: {
    volumes: {
      methods: {
        list: { id: "books.volumes.list", path: "volumes", httpMethod: "GET", parameters: { "max-results": { type: "integer", location: "query" } } },
      },
    },
  },
};

const fetched: string[] = [];
async function specFetch(request: Request): Promise<Response> {
  fetched.push(request.url);
  const url = new URL(request.url);
  switch (`${url.hostname}${url.pathname}`) {
    case "specs.example/petstore.json":
      return Response.json(petstoreSpec());
    case "specs.example/many.json":
      return Response.json(petstoreSpec(35));
    case "specs.example/swagger2.json":
      return Response.json(swagger2Spec);
    case "specs.example/discovery.json":
      return Response.json(discoverySpec);
    case "specs.example/declared-huge.json":
      return new Response("{}", { headers: { "content-length": String(IMPORT_SPEC_MAX_BYTES + 1) } });
    case "specs.example/streamed-huge.json": {
      const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
      let sent = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent > IMPORT_SPEC_MAX_BYTES + chunk.byteLength) return controller.close();
            sent += chunk.byteLength;
            controller.enqueue(chunk);
          },
        }),
      );
    }
    default:
      return new Response("not found", { status: 404 });
  }
}

async function resolveHost(host: string): Promise<string[]> {
  if (host === "internal.example") return ["10.1.2.3"];
  if (host.endsWith(".example")) return [PUBLIC_IP];
  return [];
}

const studio = createStudioApiApp({ integrationImport: { fetch: specFetch, resolveHost } });
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const projectA = `imp-a-${suffix}`;
const projectB = `imp-b-${suffix}`;
let human: Record<string, string>;
let agentA: Record<string, string>;
let agentB: Record<string, string>;
const transcript: string[] = [];

async function call(
  path: string,
  headers: Record<string, string>,
  body?: unknown,
  contentType = "application/json",
): Promise<{ status: number; text: string; json: any }> {
  const res = await studio.request(
    path,
    {
      method: body === undefined ? "GET" : "POST",
      headers: { ...headers, "content-type": contentType },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    },
    studioEnv,
  );
  const text = await res.text();
  transcript.push(text);
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, text, json };
}

let rpcId = 1;
async function mcp(headers: Record<string, string>, name: string, args: Record<string, unknown>) {
  const res = await call("/api/mcp", headers, { jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } });
  expect(res.status, res.text).toBe(200);
  const text = res.json.result.content[0].text as string;
  return { isError: res.json.result.isError === true, text, json: () => JSON.parse(text) };
}

const preview = (project: string, headers: Record<string, string>, body: Record<string, unknown>) =>
  call(`/api/projects/${project}/integrations/import/preview`, headers, body);
const propose = (project: string, headers: Record<string, string>, body: Record<string, unknown>) =>
  call(`/api/projects/${project}/integrations/import/proposal`, headers, body);
const urlSource = (path: string) => ({ kind: "url", url: `https://specs.example/${path}` });
/** An uploaded spec: the raw body, the rest in the query. */
const upload = (project: string, headers: Record<string, string>, kind: "preview" | "proposal", query: Record<string, string>, text: string) =>
  call(`/api/projects/${project}/integrations/import/${kind}?${new URLSearchParams(query).toString()}`, headers, text, "application/yaml");

beforeAll(async () => {
  await ensureStudioD1Schema(studioEnv.STUDIO_DB);
  agentA = (await ensureTestProjectToken(studioEnv, projectA)).headers;
  agentB = (await ensureTestProjectToken(studioEnv, projectB)).headers;
  human = await defaultOwnerSessionHeaders(studioEnv);
});

describe("import your own API (story 6.13)", () => {
  let studioReport: unknown;
  let proposalId: string;

  test("Studio previews a public https spec URL: the report, every operation, the generated curation", async () => {
    const res = await preview(projectA, human, { app: "petstore", source: urlSource("petstore.json") });
    expect(res.status, res.text).toBe(200);
    const p = res.json.preview;
    expect(p.specHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    // The first https server without credentials or a query is the base URL; allowedHosts is its host only.
    expect(p.baseUrl).toBe("https://api.petstore.example/v1");
    expect(p.allowedHosts).toEqual(["api.petstore.example"]);
    expect(p.authType).toBe("apiKey");
    expect(p.operations.map((o: { operationId: string }) => o.operationId)).toEqual(["listPets", "getPet", "getStatus"]);
    expect(p.report.summary).toMatchObject({ mapped: expect.any(Number) });
    // getStatus calls another host: a blocking entry, flagged.
    expect(p.blockingOperations).toEqual(["getStatus"]);
    expect(p.operations.find((o: { operationId: string }) => o.operationId === "getStatus").blocking).toBe(true);
    studioReport = p.report;
  });

  test("the same URL through the MCP tool: a pending proposal with the identical report; nothing applied", async () => {
    const blocked = await mcp(agentA, "import_api", { project: projectA, url: "https://specs.example/petstore.json", app: "petstore" });
    expect(blocked.isError).toBe(true);
    expect(blocked.json().error.code).toBe("IMPORT_BLOCKING_OPERATION");
    expect(blocked.text).toContain("getStatus");

    const res = await mcp(agentA, "import_api", {
      project: projectA,
      url: "https://specs.example/petstore.json",
      app: "petstore",
      operations: ["listPets", "getPet"],
    });
    expect(res.isError, res.text).toBe(false);
    const body = res.json();
    expect(body.status).toBe("pending");
    expect(body.nodes).toEqual(["int:petstore.listPets", "int:petstore.getPet"]);
    proposalId = body.proposalId;

    // The route import_api calls answers the same report JSON as Studio's preview for the same spec and selection.
    const viaRoute = await propose(projectA, agentA, { app: "petstore", source: urlSource("petstore.json"), operations: ["listPets", "getPet"] });
    const studioSame = await preview(projectA, human, { app: "petstore", source: urlSource("petstore.json"), operations: ["listPets", "getPet"] });
    expect(viaRoute.json.preview.report).toEqual(studioSame.json.preview.report);
    expect(viaRoute.json.preview.specHash).toBe((studioReport as { specHash: string }).specHash);
    expect(body.specHash).toBe(studioSame.json.preview.specHash);
    expect(body.report).toEqual(studioSame.json.preview.report.summary);
    await call(`/api/projects/${projectA}/proposals/${viaRoute.json.proposalId}/reject`, human, {});

    const state = await call(`/api/projects/${projectA}`, human);
    expect(state.json.state.integrations).toBeUndefined();
  });

  test("an MCP token cannot accept the proposal; a human session can, and the nodes appear for this project only", async () => {
    const refused = await call(`/api/projects/${projectA}/proposals/${proposalId}/accept`, agentA, {});
    expect(refused.status).toBe(403);

    const accepted = await call(`/api/projects/${projectA}/proposals/${proposalId}/accept`, human, {});
    expect(accepted.status, accepted.text).toBe(200);
    const state = await call(`/api/projects/${projectA}`, human);
    const record = state.json.state.integrations.petstore;
    expect(record.manifest.operations.map((o: { operationId: string }) => o.operationId)).toEqual(["listPets", "getPet"]);
    expect(record.manifest.auth).toMatchObject({ type: "apiKey", headerName: "X-API-Key" });
    expect(record.source).toEqual({ kind: "url", url: "https://specs.example/petstore.json" });
    expect(typeof record.acknowledgedBy).toBe("string");
    expect(record.manifest.fidelity.unsupported.every((e: { blocking: boolean }) => !e.blocking)).toBe(true);

    const nodesA = await mcp(agentA, "search_nodes", { app: "petstore", source: "integration" });
    expect(
      nodesA
        .json()
        .items.map((i: { type: string }) => i.type)
        .sort(),
    ).toEqual(["int:petstore.getPet", "int:petstore.listPets"]);
    const nodesB = await mcp(agentB, "search_nodes", { app: "petstore", source: "integration" });
    expect(nodesB.json().items).toEqual([]);
    expect((await mcp(agentB, "get_node", { type: "int:petstore.listPets" })).isError).toBe(true);

    // Project A may wire the node into a workflow; project B may not.
    const wf = {
      ops: [
        {
          opId: `wf-${suffix}`,
          type: "add_workflow",
          workflow: {
            id: "pets",
            name: "Pets",
            nodes: [
              { id: "start", type: "trigger.manual", data: {} },
              { id: "list", type: "int:petstore.listPets", data: {} },
            ],
            edges: [{ id: "e1", source: "start", target: "list" }],
          },
        },
      ],
    };
    expect((await call(`/api/projects/${projectA}/ops`, human, wf)).status).toBe(200);
    expect((await call(`/api/projects/${projectB}/ops`, human, wf)).status).toBe(422);
  });

  test("a colliding app id is refused", async () => {
    const catalogApp = Object.keys(catalog.integrations ?? {})[0]!;
    const shipped = await preview(projectA, human, { app: catalogApp, source: urlSource("petstore.json") });
    expect(shipped.status).toBe(409);
    expect(shipped.json.error.code).toBe("INTEGRATION_APP_EXISTS");
    const again = await preview(projectA, human, { app: "petstore", source: urlSource("petstore.json") });
    expect(again.json.error.code).toBe("INTEGRATION_APP_EXISTS");
  });

  test("http, private, loopback, metadata and userinfo URLs are refused with stable codes, with no request to them", async () => {
    const before = fetched.length;
    const cases: Array<[string, string]> = [
      ["http://specs.example/petstore.json", "IMPORT_URL_NOT_HTTPS"],
      ["https://localhost/openapi.json", "IMPORT_URL_FORBIDDEN"],
      ["https://127.0.0.1/openapi.json", "IMPORT_URL_FORBIDDEN"],
      ["https://10.0.0.8/openapi.json", "IMPORT_URL_FORBIDDEN"],
      ["https://169.254.169.254/latest/meta-data/", "IMPORT_URL_FORBIDDEN"],
      ["https://internal.example/openapi.json", "IMPORT_URL_FORBIDDEN"],
      ["https://user:pass@specs.example/petstore.json", "IMPORT_URL_CREDENTIALS"],
      ["https://specs.example/petstore.json?api_key=abcd1234efgh", "IMPORT_URL_CREDENTIALS"],
    ];
    for (const [url, code] of cases) {
      const res = await preview(projectB, human, { app: "anything", source: { kind: "url", url } });
      expect(res.status, url).toBe(400);
      expect(res.json.error.code, url).toBe(code);
    }
    expect(fetched.length).toBe(before);
  });

  test("a spec over 2 MiB is 413 IMPORT_SPEC_TOO_LARGE: declared, streamed without a length, uploaded, or as a body", async () => {
    for (const path of ["declared-huge.json", "streamed-huge.json"]) {
      const res = await preview(projectB, human, { app: "huge", source: urlSource(path) });
      expect(res.status, path).toBe(413);
      expect(res.json.error.code).toBe("IMPORT_SPEC_TOO_LARGE");
    }
    // A 3 MiB upload: the raw body is the spec, so the stream is cut at 2 MiB, before anything is parsed.
    const big = await upload(projectB, human, "preview", { app: "huge" }, `{"openapi":"3.0.0","x":"${"a".repeat(3 * 1024 * 1024)}"}`);
    expect(big.status).toBe(413);
    expect(big.json.error.code).toBe("IMPORT_SPEC_TOO_LARGE");
    expect(big.json.error.message).toContain("2 MiB");
    // A JSON request carries a URL and options only: over 64 KiB it is refused with its own cap.
    const json = await preview(projectB, human, { app: "huge", source: urlSource("petstore.json"), summary: "x".repeat(70 * 1024) });
    expect(json.status).toBe(413);
    expect(json.json.error.code).toBe("IMPORT_REQUEST_TOO_LARGE");
    // An uploaded spec inside JSON is refused: uploads are sent raw.
    expect((await preview(projectB, human, { app: "huge", source: { kind: "upload", text: "{}" } })).status).toBe(422);
  });

  test("Swagger 2.0 and Google Discovery, by URL or upload, preview with normalized entries", async () => {
    const swagger = await preview(projectB, human, { app: "legacy", source: urlSource("swagger2.json") });
    expect(swagger.status, swagger.text).toBe(200);
    expect(swagger.json.preview.format).toBe("swagger2");
    expect(
      swagger.json.preview.report.entries.some((e: { status: string; code: string }) => e.status === "normalized" && e.code === "SWAGGER2_UPCONVERTED"),
    ).toBe(true);

    const uploaded = await upload(projectB, human, "preview", { app: "books", filename: "books.json" }, JSON.stringify(discoverySpec));
    expect(uploaded.status, uploaded.text).toBe(200);
    expect(uploaded.json.preview.format).toBe("google-discovery");
    expect(uploaded.json.preview.baseUrl).toBe("https://books.example");
    expect(uploaded.json.preview.source).toEqual({ kind: "upload", filename: "books.json" });
    expect(uploaded.json.preview.report.summary.normalized).toBeGreaterThan(0);
    const byUrl = await preview(projectB, human, { app: "books", source: urlSource("discovery.json") });
    expect(byUrl.json.preview.report).toEqual(uploaded.json.preview.report);
  });

  test("more than 30 operations: the preview lists all, selects the first 30 and says why; 31 selected is refused", async () => {
    const res = await preview(projectB, human, { app: "many", source: urlSource("many.json") });
    expect(res.status, res.text).toBe(200);
    expect(res.json.preview.operations).toHaveLength(38);
    expect(res.json.preview.selection).toHaveLength(30);
    expect(res.json.preview.cap).toMatchObject({ max: 30, total: 38, capped: true });
    expect(res.json.preview.cap.reason).toContain("at most 30");
    const tooMany = await preview(projectB, human, {
      app: "many",
      source: urlSource("many.json"),
      operations: res.json.preview.operations.slice(0, 31).map((o: { operationId: string }) => o.operationId),
    });
    expect(tooMany.json.error.code).toBe("IMPORT_TOO_MANY_OPERATIONS");
  });

  test("approval is refused while a selected operation is blocking, naming it", async () => {
    const res = await propose(projectB, human, { app: "pets-b", source: urlSource("petstore.json"), operations: ["listPets", "getStatus"] });
    expect(res.status).toBe(422);
    expect(res.json.error.code).toBe("IMPORT_BLOCKING_OPERATION");
    expect(res.json.error.message).toContain("getStatus");
  });

  test("the key embedded in the spec is absent from every answer, the state, the proposals and the audit log", async () => {
    const state = await call(`/api/projects/${projectA}`, human);
    const proposals = await call(`/api/projects/${projectA}/proposals`, human);
    const audit = await studioEnv.STUDIO_DB.prepare("SELECT * FROM studio_audit_logs WHERE project_id IN (?, ?)").bind(projectA, projectB).all();
    const everything = [...transcript, state.text, proposals.text, JSON.stringify(audit.results)].join("\n");
    expect(everything).toContain("int:petstore.listPets");
    expect(JSON.stringify(audit.results)).toContain("project.integration.import.preview");
    expect(JSON.stringify(audit.results)).toContain("project.integration.import.propose");
    expect(everything).not.toContain(LEAKED_KEY);
    expect(everything).not.toContain(LEAKED_TOKEN);
    // The refused URL-credential cases are audited as origin and path only: no userinfo, no query value.
    const auditText = JSON.stringify(audit.results);
    expect(auditText).toContain("https://specs.example/petstore.json?api_key=…");
    expect(auditText).not.toContain("user:pass");
    expect(auditText).not.toContain("abcd1234efgh");
  });

  test("import, remove, re-import the same spec: the re-import is a new proposal and is applied", async () => {
    const project = `imp-c-${suffix}`;
    await ensureTestProjectToken(studioEnv, project);
    const once = async () => {
      const proposed = await upload(project, human, "proposal", { app: "pets-c", operations: "listPets,getPet" }, JSON.stringify(petstoreSpec()));
      expect(proposed.status, proposed.text).toBe(200);
      expect((await call(`/api/projects/${project}/proposals/${proposed.json.proposalId}/accept`, human, {})).status).toBe(200);
      return proposed.json.proposal.ops[0].opId as string;
    };
    const first = await once();
    const removed = await call(`/api/projects/${project}/ops`, human, {
      ops: [{ opId: `rm-${suffix}`, type: "set_integration", app: "pets-c", integration: null }],
    });
    expect(removed.status, removed.text).toBe(200);
    expect((await call(`/api/projects/${project}`, human)).json.state.integrations).toBeUndefined();
    const second = await once();
    expect(second).not.toBe(first);
    expect((await call(`/api/projects/${project}`, human)).json.state.integrations["pets-c"]).toBeDefined();
  });

  test("human A proposes, human B accepts: the stored import is acknowledged by B", async () => {
    const project = `imp-d-${suffix}`;
    await ensureTestProjectToken(studioEnv, project);
    const a = await signInTestHuman(studioEnv, "import-a");
    const b = await signInTestHuman(studioEnv, "import-b");
    const proposed = await propose(project, a.headers, { app: "pets-d", source: urlSource("petstore.json"), operations: ["listPets"] });
    expect(proposed.status, proposed.text).toBe(200);
    expect((await call(`/api/projects/${project}/proposals/${proposed.json.proposalId}/accept`, b.headers, {})).status).toBe(200);
    const record = (await call(`/api/projects/${project}`, human)).json.state.integrations["pets-d"];
    expect(record.acknowledgedBy).toBe(b.userId);
  });
  test("story 6.14: a spec whose operation ids collide previews every member under its own id, and each imports alone", async () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "Orders", version: "1.0.0" },
      servers: [{ url: "https://api.orders.example/pg" }],
      paths: {
        "/orders": { post: { operationId: "create_order", responses: { "200": { description: "ok" } } } },
        "/orders/batch": { post: { operationId: "create-order", responses: { "200": { description: "ok" } } } },
      },
    };
    const all = await upload(projectB, human, "preview", { app: "orders" }, JSON.stringify(spec));
    expect(all.status, all.text).toBe(200);
    expect(all.json.preview.operations.map((o: { operationId: string }) => o.operationId)).toEqual(["create_order_post", "create_order_post_2"]);
    expect(all.json.preview.selection).toEqual(["create_order_post", "create_order_post_2"]);
    for (const id of ["create_order_post", "create_order_post_2"]) {
      const one = await upload(projectB, human, "preview", { app: "orders", operations: id }, JSON.stringify(spec));
      expect(one.status, one.text).toBe(200);
      expect(one.json.preview.selection).toEqual([id]);
    }
    // The shared base id (or the raw spec id) names several operations: refused as ambiguous, listing the candidates.
    for (const name of ["create_order", "create-order"]) {
      const base = await upload(projectB, human, "preview", { app: "orders", operations: name }, JSON.stringify(spec));
      expect(base.status, base.text).toBe(422);
      expect(base.text).toContain("IMPORT_AMBIGUOUS_OPERATION");
      expect(base.text).toContain("create_order_post, create_order_post_2");
    }
    const missing = await upload(projectB, human, "preview", { app: "orders", operations: "nope" }, JSON.stringify(spec));
    expect(missing.text).toContain("IMPORT_UNKNOWN_OPERATION");
  });
});
