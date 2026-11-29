// Story 3.8: benchmark line 12's judge (scripts/lib/mcp-second-agent.ts) against a small app served by the real sdk MCP
// handler and the tools the assembler derives. Pass needs the read-only refusal; without a read-only key it is partial.
import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { catalog } from "../../packages/assembler/catalog.generated.ts";
import { generateOpenApiSpec } from "../../packages/assembler/src/openapi.ts";
import { deriveMcpTools } from "../../packages/assembler/src/mcp-tools.ts";
import { PX_RATE_LIMITS_DDL, createAppMcpHandler } from "../../packages/sdk/src/index.ts";
import { openSqliteD1 } from "../lib/sqlite-d1.ts";
import { secondAgentViaMcp } from "../lib/mcp-second-agent.ts";

const ENTITY = { name: "books", fields: [{ name: "title", type: "text", required: true }] };
const ROUTES = [
  { method: "GET", path: "/api/books" },
  { method: "POST", path: "/api/books" },
  { method: "GET", path: "/api/books/{id}" },
  { method: "PATCH", path: "/api/books/{id}" },
  { method: "DELETE", path: "/api/books/{id}" },
];

/** An app whose keys are `full` and `read`; `readCanWrite` breaks the scope rule on purpose. */
function app(options: { readCanWrite?: boolean } = {}) {
  const keys: Record<string, string[]> = { sk_live_full: ["*"], sk_live_read: ["read"] };
  const rows = new Map<string, Record<string, unknown>>();
  const db = openSqliteD1(":memory:");
  const ready = db.prepare(PX_RATE_LIMITS_DDL).run();
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const routes = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const scopes = keys[(request.headers.get("authorization") ?? "").replace(/^Bearer /, "")];
    if (!scopes) return json(401, { error: { code: "INVALID_API_KEY" } });
    if (!scopes.includes("*") && request.method !== "GET" && !options.readCanWrite) return json(403, { error: { code: "API_KEY_SCOPE" } });
    const id = url.pathname.split("/")[3];
    if (!id && request.method === "POST") {
      const item = { id: randomBytes(6).toString("hex"), ...((await request.json()) as Record<string, unknown>) };
      rows.set(item.id, item);
      return json(201, { item });
    }
    const item = id ? rows.get(id) : undefined;
    return item ? json(200, { item }) : json(404, { error: { code: "NOT_FOUND" } });
  };
  const handler = createAppMcpHandler({
    tools: deriveMcpTools(
      generateOpenApiSpec({ project: "p", bricks: ["multi-workspace", "dynamic-entities"], entities: [ENTITY] } as never, catalog as never),
      {
        routes: ROUTES,
      },
    ),
    authenticate: async (token) =>
      keys[token]
        ? { ok: true, caller: { keyId: token, workspaceId: "ws", actorId: `apikey:${token}`, allowsMethod: (m) => keys[token]!.includes("*") || m === "GET" } }
        : { ok: false, status: 401, code: "INVALID_API_KEY", message: "no" },
    audit: { record: async () => ({}) },
    dispatch: (request) => routes(request),
    db: () => db,
  });
  return async (request: Request): Promise<Response> => {
    await ready;
    return new URL(request.url).pathname === "/mcp" ? handler({ req: { raw: request }, env: {} }) : routes(request);
  };
}

describe("benchmark line 12 over the app's MCP server (story 3.8)", () => {
  test("pass: create and read back through MCP, and a read-only key refused on the write", async () => {
    const report = await secondAgentViaMcp({ origin: "https://app.example", key: "sk_live_full", readKey: "sk_live_read", fetch: app() });
    expect(report.outcome, report.evidence).toBe("pass");
    expect(report.detail.readOnlyKey).toMatchObject({ writeToolsListed: 0, writeRefusedStatus: 403, writeRefusedCode: "API_KEY_SCOPE" });
  });

  test("no read-only key: at most partial (the scope refusal was not checked)", async () => {
    const report = await secondAgentViaMcp({ origin: "https://app.example", key: "sk_live_full", fetch: app() });
    expect(report.outcome).toBe("partial");
    expect(report.evidence).toContain("no read-only key");
  });

  test("a read-only key whose write goes through: fail", async () => {
    const report = await secondAgentViaMcp({ origin: "https://app.example", key: "sk_live_full", readKey: "sk_live_read", fetch: app({ readCanWrite: true }) });
    expect(report.outcome).toBe("fail");
  });
});
