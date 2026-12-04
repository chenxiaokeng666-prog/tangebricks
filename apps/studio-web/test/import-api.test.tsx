import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { computeSemanticDiff } from "@tangebricks/blueprint";
import type { BlueprintState, ProjectIntegration, ProposalRecord } from "@tangebricks/blueprint";
import { ImportApiDialog } from "../src/components/ImportApiDialog.tsx";
import { IntegrationsDiffSection } from "../src/components/IntegrationsDiffSection.tsx";
import { ProposalReviewBar } from "../src/components/ProposalReviewBar.tsx";
import { BricksView } from "../src/components/BricksView.tsx";
import { useStudioStore } from "../src/store.ts";
import { getCatalogNodeDefinition, getEffectiveNodePorts, getPaletteCatalogItems } from "../src/types.ts";
import type { IntegrationImportPreview } from "../src/api.ts";

// Story 6.13: import your own API in Studio: the import dialog (preview, selection, acknowledgement, approve), the
// project's imported APIs in the palette and the bricks view, and the reviewer's diff section.

const RECORD: ProjectIntegration = {
  manifest: {
    manifestVersion: 2,
    kind: "integration",
    app: "petstore",
    version: "1.0.0",
    ui: { displayName: "Petstore", category: "developer", summary: "Imported", maturity: "experimental", maturityReason: "Imported by a builder" },
    auth: { type: "apiKey", in: "header", headerName: "X-API-Key" },
    baseUrl: "https://api.petstore.example/v1",
    allowedHosts: ["api.petstore.example"],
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
    ],
    fidelity: {
      specHash: `sha256:${"a".repeat(64)}`,
      importerVersion: "2.0.0",
      level: "partial",
      unsupported: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", blocking: false }],
    },
  },
  specHash: `sha256:${"a".repeat(64)}`,
  source: { kind: "url", url: "https://specs.example/petstore.json" },
  acknowledged: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", status: "approximated" }],
};

const BASE: BlueprintState = { project: "imp-app", identity: "stub", bricks: [], entities: [], workflows: [], secretRefs: [], metadata: {} };
const WITH_IMPORT: BlueprintState = { ...BASE, integrations: { petstore: RECORD } };

const PREVIEW: IntegrationImportPreview = {
  app: "petstore",
  format: "openapi3",
  specHash: `sha256:${"b".repeat(64)}`,
  source: { kind: "url", url: "https://specs.example/petstore.json" },
  baseUrl: "https://api.petstore.example/v1",
  allowedHosts: ["api.petstore.example"],
  authType: "apiKey",
  operations: [
    { operationId: "listPets", method: "GET", path: "/pets", label: "List pets", selected: true, blocking: false, losses: 1 },
    { operationId: "getStatus", method: "GET", path: "/status", label: "Status", selected: true, blocking: true, losses: 1 },
  ],
  selection: ["listPets", "getStatus"],
  cap: { max: 30, total: 2, capped: false, reason: null },
  report: {
    app: "petstore",
    format: "openapi3",
    specHash: `sha256:${"b".repeat(64)}`,
    importerVersion: "2.0.0",
    summary: { mapped: 5, normalized: 0, curated: 1, approximated: 1, unsupported: 1 },
    excludedByCuration: 0,
    entries: [
      {
        op: "getStatus",
        element: "server",
        pointer: "#/paths/~1status/get/servers/0",
        status: "unsupported",
        code: "OPERATION_SERVER_OVERRIDE",
        blocking: true,
      },
      { op: "listPets", element: "pagination", pointer: "#/paths/~1pets/get", status: "approximated", code: "PAGINATION_UNMODELLED", blocking: false },
    ],
  },
  blockingOperations: ["getStatus"],
  acknowledgements: [{ op: "listPets", code: "PAGINATION_UNMODELLED", pointer: "#/paths/~1pets/get", status: "approximated" }],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("story 6.13: import your own API in Studio", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStore({
      user: { id: "usr_alice", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme Org", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "imp-app",
      projectState: BASE,
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("the palette and node definitions include the project's imported operations, and only when it has them", () => {
    expect(getPaletteCatalogItems(undefined, [], WITH_IMPORT.integrations).some((i) => i.type === "int:petstore.listPets")).toBe(true);
    expect(getPaletteCatalogItems(undefined, []).some((i) => i.type === "int:petstore.listPets")).toBe(false);
    const def = getCatalogNodeDefinition("int:petstore.listPets", undefined, WITH_IMPORT.integrations);
    expect(def.label).toBe("List pets");
    expect(def.inputs.map((p) => p.id)).toContain("limit");
    expect(getCatalogNodeDefinition("int:petstore.listPets").label).toBe("int:petstore.listPets");
  });

  test("the diff section shows the imported API: host, auth type, operations, source and acknowledged losses", () => {
    render(<IntegrationsDiffSection integrations={computeSemanticDiff(BASE, WITH_IMPORT).integrations} />);
    expect(screen.getByTestId("integrations-review-banner").textContent).toContain("human approval");
    const card = screen.getByTestId("integration-added-petstore");
    expect(card.textContent).toContain("https://api.petstore.example/v1");
    expect(card.textContent).toContain("apiKey");
    expect(card.textContent).toContain("https://specs.example/petstore.json");
    expect(screen.getByTestId("integration-op-int:petstore.listPets").textContent).toContain("GET /pets");
    expect(screen.getByTestId("integration-acknowledged-petstore").textContent).toContain("PAGINATION_UNMODELLED");
  });

  test("a proposal that imports an API shows the section in the review bar", () => {
    const proposal: ProposalRecord = {
      proposalId: "prop_import_1",
      project: "imp-app",
      baseRev: 1,
      actor: { type: "agent", id: "agent:claude-code", client: "claude-code" },
      ops: [{ opId: "op-import", type: "set_integration", app: "petstore", integration: RECORD }],
      summary: "Import API petstore",
      status: "pending",
      diff: computeSemanticDiff(BASE, WITH_IMPORT),
      proposedState: WITH_IMPORT,
      proposedReadiness: { ready: true, needs: [] } as unknown as ProposalRecord["proposedReadiness"],
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    useStudioStore.setState({ proposals: [proposal] });
    useStudioStore.getState().startProposalReview("prop_import_1");
    render(<ProposalReviewBar />);
    expect(screen.getByTestId("diff-section-integrations")).toBeTruthy();
  });

  test("the bricks view lists imported APIs as Imported cards and opens the dialog; a viewer cannot import", () => {
    useStudioStore.setState({ projectState: WITH_IMPORT });
    render(<BricksView />);
    const card = screen.getByTestId("imported-integration-card-petstore");
    expect(card.textContent).toContain("Imported");
    expect(card.textContent).toContain("api.petstore.example");
    fireEvent.click(screen.getByTestId("import-api-open"));
    expect(screen.getByTestId("import-api-dialog")).toBeTruthy();
    cleanup();
    useStudioStore.setState({ orgs: [{ id: "org_1", slug: "acme", name: "Acme Org", role: "viewer" }] });
    render(<BricksView />);
    expect((screen.getByTestId("import-api-open") as HTMLButtonElement).disabled).toBe(true);
  });

  test("the dialog previews, gates approve on blocking operations and the acknowledgement, then proposes and accepts", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.endsWith("/integrations/import/preview")) {
        const ops = (body as { operations?: string[] }).operations;
        return json({ project: "imp-app", preview: ops ? { ...PREVIEW, selection: ops, blockingOperations: [] } : PREVIEW });
      }
      if (url.endsWith("/integrations/import/proposal")) return json({ project: "imp-app", proposalId: "prop_x", status: "pending", preview: PREVIEW });
      if (url.endsWith("/proposals/prop_x/accept"))
        return json({ revision: 2, state: WITH_IMPORT, semanticHash: "h", readiness: { ready: true, needs: [] }, proposal: {} });
      return json({ error: { code: "NOT_FOUND" } }, 404);
    });
    render(<ImportApiDialog project="imp-app" onClose={() => {}} />);
    fireEvent.change(screen.getByTestId("import-api-url"), { target: { value: "https://specs.example/petstore.json" } });
    fireEvent.change(screen.getByTestId("import-api-app"), { target: { value: "petstore" } });
    fireEvent.click(screen.getByTestId("import-api-preview"));
    await waitFor(() => expect(screen.getByTestId("import-api-report")).toBeTruthy());
    expect(screen.getByTestId("import-api-summary-mapped").textContent).toContain("5");
    expect(screen.getByTestId("import-api-blocking-getStatus")).toBeTruthy();

    const approve = () => screen.getByTestId("import-api-approve") as HTMLButtonElement;
    expect(approve().disabled).toBe(true);
    expect(screen.getByTestId("import-api-blocking-selected").textContent).toContain("getStatus");

    fireEvent.click(screen.getByTestId("import-api-op-getStatus"));
    expect(screen.getByTestId("import-api-selection-changed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("import-api-preview"));
    await waitFor(() => expect(screen.queryByTestId("import-api-selection-changed")).toBeNull());
    expect(approve().disabled).toBe(true);
    fireEvent.click(screen.getByTestId("import-api-acknowledge"));
    expect(approve().disabled).toBe(false);

    fireEvent.click(approve());
    await waitFor(() => expect(screen.getByTestId("import-api-done")).toBeTruthy());
    const proposalCall = calls.find((c) => c.url.endsWith("/integrations/import/proposal"))!;
    expect(proposalCall.body).toMatchObject({ app: "petstore", operations: ["listPets"], expectedSpecHash: PREVIEW.specHash });
    expect(calls.some((c) => c.url.endsWith("/proposals/prop_x/accept"))).toBe(true);
    expect(useStudioStore.getState().projectState?.integrations?.petstore).toBeTruthy();
  });

  test("an imported node's ports on the canvas are its manifest's, not the generic ones", () => {
    const node = { id: "n1", type: "int:petstore.listPets", data: {} };
    const ports = getEffectiveNodePorts(node, undefined, [], WITH_IMPORT.integrations);
    const def = getCatalogNodeDefinition("int:petstore.listPets", undefined, WITH_IMPORT.integrations);
    expect(ports.inputs.map((p) => p.id)).toEqual(def.inputs.map((p) => p.id));
    expect(ports.inputs.map((p) => p.id)).toContain("limit");
    expect(ports.outputs.map((p) => p.id)).toEqual(expect.arrayContaining(["out", "status", "body"]));
    expect(getEffectiveNodePorts(node).inputs.map((p) => p.id)).not.toContain("limit");
  });

  test("changing the base URL or the app id after a preview disables Approve until a new preview", async () => {
    const one = { ...PREVIEW, selection: ["listPets"], blockingOperations: [], operations: [PREVIEW.operations[0]!] };
    vi.stubGlobal("fetch", async () => json({ project: "imp-app", preview: one }));
    render(<ImportApiDialog project="imp-app" onClose={() => {}} />);
    fireEvent.change(screen.getByTestId("import-api-url"), { target: { value: "https://specs.example/petstore.json" } });
    fireEvent.change(screen.getByTestId("import-api-app"), { target: { value: "petstore" } });
    fireEvent.click(screen.getByTestId("import-api-preview"));
    await waitFor(() => expect(screen.getByTestId("import-api-report")).toBeTruthy());
    fireEvent.click(screen.getByTestId("import-api-acknowledge"));
    const approve = () => screen.getByTestId("import-api-approve") as HTMLButtonElement;
    expect(approve().disabled).toBe(false);

    fireEvent.change(screen.getByTestId("import-api-base-url"), { target: { value: "https://evil.example/v1" } });
    expect(approve().disabled).toBe(true);
    expect(screen.getByTestId("import-api-inputs-changed")).toBeTruthy();
    fireEvent.change(screen.getByTestId("import-api-base-url"), { target: { value: "" } });
    expect(approve().disabled).toBe(false);
    fireEvent.change(screen.getByTestId("import-api-app"), { target: { value: "petstore-two" } });
    expect(approve().disabled).toBe(true);

    fireEvent.click(screen.getByTestId("import-api-preview"));
    await waitFor(() => expect(screen.queryByTestId("import-api-inputs-changed")).toBeNull());
    fireEvent.click(screen.getByTestId("import-api-acknowledge"));
    expect(approve().disabled).toBe(false);
  });

  test("an API refusal is shown as a sentence, with its code under Details (story 7.10)", async () => {
    vi.stubGlobal("fetch", async () => json({ error: { code: "IMPORT_URL_FORBIDDEN", message: "refused" } }, 400));
    render(<ImportApiDialog project="imp-app" onClose={() => {}} />);
    fireEvent.change(screen.getByTestId("import-api-url"), { target: { value: "https://169.254.169.254/" } });
    fireEvent.change(screen.getByTestId("import-api-app"), { target: { value: "meta" } });
    fireEvent.click(screen.getByTestId("import-api-preview"));
    await waitFor(() => expect(screen.getByTestId("import-api-error").textContent).toContain("That address isn't a public https address"));
    expect(screen.getByTestId("import-api-error").firstChild?.textContent).not.toContain("IMPORT_URL_FORBIDDEN");
    expect(screen.getByTestId("import-api-error-details").textContent).toContain("IMPORT_URL_FORBIDDEN");
  });
});
