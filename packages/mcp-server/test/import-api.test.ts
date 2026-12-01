import { describe, expect, it } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import { DESTRUCTIVE_OP_KINDS, OP_SAFETY_METADATA, TOOLS, classifyApplyRisk } from "../src/index.ts";
import type { BlueprintClient } from "../src/index.ts";
import { createEmptyBlueprint } from "@tangebricks/blueprint";

// Story 6.13: the import_api tool runs Studio's import service and always ends in a pending proposal; the op it
// proposes (set_integration) is human-only, so an agent's direct apply is refused.

const importApi = TOOLS.find((t) => t.name === "import_api")!;
const run = (ctx: Record<string, unknown>, args: Record<string, unknown>) =>
  importApi.run({ catalog, blueprint: {} as BlueprintClient, db: {} as never, ...ctx }, args as never);

describe("import_api (story 6.13)", () => {
  it("is registered with safety annotations and a short definition", () => {
    expect(importApi).toBeDefined();
    expect(importApi.readOnly).toBe(false);
    expect(importApi.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(importApi.description.length).toBeLessThan(200);
  });

  it("set_integration is a human-only op: destructive, and refused for an agent's direct apply", () => {
    expect(DESTRUCTIVE_OP_KINDS).toContain("set_integration");
    expect(OP_SAFETY_METADATA.set_integration).toEqual({ destructiveHint: true, moneyAffectingHint: false, tool: "apply_ops" });
    const risk = classifyApplyRisk([{ opId: "x", type: "set_integration", app: "petstore", integration: null }]);
    expect(risk.risky).toBe(true);
    expect(risk.reasons.join(" ")).toContain("set_integration");
  });

  it("needs Studio: a standalone server refuses with nothing changed", async () => {
    const res = await run({}, { project: "p1", url: "https://specs.example/openapi.json", app: "petstore" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("IMPORT_NEEDS_STUDIO");
  });

  it("posts the URL to Studio's proposal route and answers the pending proposal with the report summary", async () => {
    const seen: Array<{ path: string; body: unknown }> = [];
    const studioRequest = async (path: string, init?: RequestInit) => {
      seen.push({ path, body: JSON.parse(String(init?.body)) });
      return Response.json({
        proposalId: "prop_1",
        status: "pending",
        preview: {
          specHash: `sha256:${"d".repeat(64)}`,
          format: "openapi3",
          baseUrl: "https://api.petstore.example/v1",
          authType: "none",
          selection: ["listPets"],
          cap: { total: 1, reason: null },
          report: { summary: { mapped: 3, normalized: 0, curated: 0, approximated: 0, unsupported: 0 } },
          acknowledgements: [],
        },
      });
    };
    const res = await run({ studioRequest }, { project: "p1", url: "https://specs.example/openapi.json", app: "petstore", operations: ["listPets"] });
    expect(res.isError).toBe(false);
    expect(seen).toEqual([
      {
        path: "/api/projects/p1/integrations/import/proposal",
        body: { app: "petstore", source: { kind: "url", url: "https://specs.example/openapi.json" }, operations: ["listPets"] },
      },
    ]);
    const body = JSON.parse(res.text);
    expect(body).toMatchObject({ proposalId: "prop_1", status: "pending", nodes: ["int:petstore.listPets"], report: { mapped: 3 } });
    expect(body.next).toContain("accepts this proposal in Studio");
  });

  it("passes Studio's refusal through with its code", async () => {
    const studioRequest = async () => Response.json({ error: { code: "IMPORT_URL_FORBIDDEN", message: "not public" } }, { status: 400 });
    const res = await run({ studioRequest }, { project: "p1", url: "https://127.0.0.1/x", app: "petstore" });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.text).error.code).toBe("IMPORT_URL_FORBIDDEN");
  });
});

describe("validate_blueprint sees the project's imported integrations (story 6.13)", () => {
  const manifest = {
    manifestVersion: 2 as const,
    kind: "integration" as const,
    app: "acme-imported",
    version: "1.0.0",
    ui: {
      displayName: "Acme",
      category: "developer" as const,
      summary: "Imported",
      maturity: "experimental" as const,
      maturityReason: "Imported by a builder",
    },
    auth: { type: "none" as const },
    baseUrl: "https://api.acme.example/v1",
    allowedHosts: ["api.acme.example"],
    operations: [{ operationId: "ping", label: "Ping", summary: "Ping", method: "GET" as const, path: "/ping", response: {}, sideEffects: "read" as const }],
    fidelity: { specHash: `sha256:${"e".repeat(64)}`, importerVersion: "2.0.0", level: "exact" as const, unsupported: [] },
  };
  const workflow = {
    id: "pings",
    name: "Pings",
    nodes: [
      { id: "start", type: "trigger.manual", data: {} },
      { id: "call", type: "int:acme-imported.ping", data: {} },
    ],
    edges: [{ id: "e1", source: "start", target: "call" }],
  };
  const validate = TOOLS.find((t) => t.name === "validate_blueprint")!;
  const run = async (withImport: boolean) => {
    const state = {
      ...createEmptyBlueprint("p1"),
      workflows: [workflow],
      ...(withImport
        ? { integrations: { "acme-imported": { manifest, specHash: manifest.fidelity.specHash, source: { kind: "upload" as const }, acknowledged: [] } } }
        : {}),
    };
    const blueprint = { getProject: async () => ({ project: "p1", revision: 1, state }) } as unknown as BlueprintClient;
    const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } as never;
    const res = await validate.run({ catalog, blueprint, db }, { project: "p1" } as never);
    return JSON.parse(res.text) as { needs: Array<{ message: string }>; issues: Array<{ message: string }> };
  };

  it("an imported node is a known node of its project, and unknown without the import", async () => {
    const mentions = (body: { needs: Array<{ message: string }>; issues: Array<{ message: string }> }) =>
      [...body.needs, ...body.issues].filter((i) => i.message.includes("int:acme-imported.ping"));
    expect(mentions(await run(true))).toEqual([]);
    expect(mentions(await run(false)).length).toBeGreaterThan(0);
  });
});
