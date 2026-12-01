import type { Page } from "@playwright/test";

// Story 6.13: stubs for the Import API flow. The preview and proposal routes run the real import service against a spec
// URL; in the browser suite their answers are stubbed (no spec host is reachable from here), and the accept answers with
// the project's current state plus the imported integration. The service itself is tested against the real routes in
// apps/studio-api/test/integration-import.test.ts.

export const IMPORTED_RECORD = {
  manifest: {
    manifestVersion: 2,
    kind: "integration",
    app: "petstore",
    version: "1.0.0",
    ui: {
      displayName: "Petstore",
      category: "developer",
      summary: "Imported from api.petstore.example",
      maturity: "experimental",
      maturityReason: "Imported by a builder",
    },
    auth: { type: "apiKey", in: "header", headerName: "X-API-Key" },
    baseUrl: "https://api.petstore.example/v1",
    allowedHosts: ["api.petstore.example"],
    operations: [{ operationId: "listPets", label: "List pets", summary: "List pets", method: "GET", path: "/pets", response: {}, sideEffects: "read" }],
    fidelity: {
      specHash: `sha256:${"b".repeat(64)}`,
      importerVersion: "2.0.0",
      level: "partial",
      unsupported: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", blocking: false }],
    },
  },
  specHash: `sha256:${"b".repeat(64)}`,
  source: { kind: "url", url: "https://specs.example/petstore.json" },
  acknowledged: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", status: "approximated" }],
};

const IMPORT_PREVIEW = {
  app: "petstore",
  format: "openapi3",
  specHash: `sha256:${"b".repeat(64)}`,
  source: { kind: "url", url: "https://specs.example/petstore.json" },
  baseUrl: "https://api.petstore.example/v1",
  allowedHosts: ["api.petstore.example"],
  authType: "apiKey",
  operations: [
    { operationId: "listPets", method: "GET", path: "/pets", label: "List pets", selected: true, blocking: false, losses: 1 },
    { operationId: "getStatus", method: "GET", path: "/status", label: "Status", selected: false, blocking: true, losses: 1 },
  ],
  selection: ["listPets"],
  cap: { max: 30, total: 2, capped: false, reason: null },
  report: {
    app: "petstore",
    format: "openapi3",
    specHash: `sha256:${"b".repeat(64)}`,
    importerVersion: "2.0.0",
    summary: { mapped: 4, normalized: 0, curated: 1, approximated: 1, unsupported: 0 },
    excludedByCuration: 1,
    entries: [{ op: "listPets", element: "pagination", pointer: "#/paths/~1pets/get", status: "approximated", code: "PAGINATION_UNMODELLED", blocking: false }],
  },
  blockingOperations: [],
  acknowledgements: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", status: "approximated" }],
};

/** Stubs preview, proposal and accept for acme-saas; returns the bodies the page sent to the proposal route. */
export async function stubImportApi(page: Page): Promise<{ proposalBodies: unknown[] }> {
  const proposalBodies: unknown[] = [];
  await page.route("**/api/projects/acme-saas/integrations/import/preview", (route) =>
    route.fulfill({ json: { project: "acme-saas", preview: IMPORT_PREVIEW } }),
  );
  await page.route("**/api/projects/acme-saas/integrations/import/proposal", (route) => {
    proposalBodies.push(route.request().postDataJSON());
    return route.fulfill({ json: { project: "acme-saas", proposalId: "prop_import_e2e", status: "pending", preview: IMPORT_PREVIEW } });
  });
  await page.route("**/api/projects/acme-saas/proposals/prop_import_e2e/accept", async (route) => {
    const current = (await (await page.request.get("/api/projects/acme-saas")).json()) as {
      revision: number;
      state: Record<string, unknown>;
      readiness: unknown;
    };
    return route.fulfill({
      json: {
        revision: current.revision + 1,
        state: { ...current.state, integrations: { petstore: IMPORTED_RECORD } },
        semanticHash: "e2e",
        readiness: current.readiness,
        proposal: { proposalId: "prop_import_e2e", status: "accepted" },
      },
    });
  });
  return { proposalBodies };
}
