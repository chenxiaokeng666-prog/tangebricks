import type { ProjectIntegration } from "../../src/index.ts";

/** Story 6.13: a small imported integration record, as Studio's import service would store it. */
export function importedIntegration(
  app = "petstore",
  overrides: { unsupported?: ProjectIntegration["manifest"]["fidelity"]["unsupported"]; acknowledged?: ProjectIntegration["acknowledged"] } = {},
): ProjectIntegration {
  const unsupported = overrides.unsupported ?? [];
  return {
    manifest: {
      manifestVersion: 2,
      kind: "integration",
      app,
      version: "1.0.0",
      ui: {
        displayName: "Petstore",
        category: "developer",
        summary: "Imported from an API spec",
        maturity: "experimental",
        maturityReason: "Imported by a builder",
      },
      auth: { type: "none" },
      baseUrl: "https://petstore.example.com/v1",
      allowedHosts: ["petstore.example.com"],
      operations: [
        {
          operationId: "listPets",
          label: "List pets",
          summary: "List pets",
          method: "GET",
          path: "/pets",
          params: [{ name: "limit", in: "query", dataType: "number" }],
          response: {},
          sideEffects: "read",
        },
        {
          operationId: "getPet",
          label: "Get pet",
          summary: "Get pet",
          method: "GET",
          path: "/pets/{petId}",
          params: [{ name: "petId", in: "path", dataType: "string", required: true }],
          response: {},
          sideEffects: "read",
        },
      ],
      fidelity: { specHash: `sha256:${"a".repeat(64)}`, importerVersion: "2.0.0", level: unsupported.length > 0 ? "partial" : "exact", unsupported },
    },
    specHash: `sha256:${"a".repeat(64)}`,
    source: { kind: "url", url: "https://petstore.example.com/openapi.json" },
    acknowledged: overrides.acknowledged ?? unsupported.map((e) => ({ op: e.op, code: e.code, pointer: e.pointer, status: "approximated" as const })),
  };
}
