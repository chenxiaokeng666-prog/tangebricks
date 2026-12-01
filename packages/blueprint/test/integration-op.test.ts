import { describe, expect, test } from "vitest";
import { catalog } from "../../assembler/catalog.generated.ts";
import {
  PROJECT_INTEGRATIONS_MAX,
  applyOp,
  applyOps,
  buildImportOps,
  catalogForState,
  computeReadiness,
  computeSemanticDiff,
  createEmptyBlueprint,
  exportBlueprintBundle,
  parseBlueprintBundle,
  semanticHash,
  computeBlueprintBuildHash,
} from "../src/index.ts";
import type { BlueprintState, Op } from "../src/index.ts";
import { importedIntegration } from "./support/imported-integration.ts";

// Story 6.13: the set_integration op stores an imported integration in one project's state, never in the catalog.

const withIntegration = (state: BlueprintState, app = "petstore"): BlueprintState => {
  const res = applyOp(state, { opId: `imp-${app}`, type: "set_integration", app, integration: importedIntegration(app) }, catalog);
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  return res.state;
};

const codes = (res: ReturnType<typeof applyOp>) => (res.ok ? [] : res.errors.map((e) => e.code));

// Built at runtime so no Stripe-format literal sits in the source (secret scanners).
const FAKE_LIVE_KEY = ["sk", "live", "51Habcdefghijklmnop"].join("_");

describe("set_integration (story 6.13)", () => {
  test("adds the integration to this project's state; its nodes are known in this project only", () => {
    const a = withIntegration(createEmptyBlueprint("project-a"));
    expect(a.integrations?.petstore?.manifest.operations.map((o) => o.operationId)).toEqual(["listPets", "getPet"]);

    // The shipped catalog object is never changed.
    expect(catalog.integrations?.petstore).toBeUndefined();
    expect(catalogForState(catalog, a).integrations?.petstore?.scope).toBe("project");

    // Project A may add an int:petstore.* node; project B (no import) may not.
    const node: Op = {
      opId: "wf",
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
    };
    expect(applyOp(a, node, catalog).ok).toBe(true);
    const b = applyOp(createEmptyBlueprint("project-b"), node, catalog);
    expect(b.ok).toBe(false);
  });

  test("refuses an app that collides with a catalog integration or one already imported", () => {
    const catalogApp = Object.keys(catalog.integrations ?? {})[0]!;
    const collide = applyOp(
      createEmptyBlueprint("p"),
      { opId: "x", type: "set_integration", app: catalogApp, integration: importedIntegration(catalogApp) },
      catalog,
    );
    expect(codes(collide)).toEqual(["INTEGRATION_APP_EXISTS"]);
    const again = applyOp(
      withIntegration(createEmptyBlueprint("p")),
      { opId: "y", type: "set_integration", app: "petstore", integration: importedIntegration() },
      catalog,
    );
    expect(codes(again)).toEqual(["INTEGRATION_APP_EXISTS"]);
  });

  test("refuses a selected operation with a blocking entry, naming it", () => {
    const blocked = importedIntegration("petstore", {
      unsupported: [{ op: "getPet", code: "OPERATION_SERVER_OVERRIDE", pointer: "#/paths/~1pets~1{petId}/get/servers/0", blocking: true }],
    });
    const res = applyOp(createEmptyBlueprint("p"), { opId: "x", type: "set_integration", app: "petstore", integration: blocked }, catalog);
    expect(codes(res)).toEqual(["INTEGRATION_BLOCKING_OPERATION"]);
    expect(res.ok ? "" : res.errors[0]!.message).toContain("getPet");
  });

  test("refuses unacknowledged approximated or unsupported entries", () => {
    const lossy = importedIntegration("petstore", {
      unsupported: [{ op: "listPets", code: "SCHEMA_COMPOSITION_ERASED", pointer: "#/paths/~1pets/get/responses/200", blocking: false }],
      acknowledged: [],
    });
    const res = applyOp(createEmptyBlueprint("p"), { opId: "x", type: "set_integration", app: "petstore", integration: lossy }, catalog);
    expect(codes(res)).toEqual(["INTEGRATION_UNACKNOWLEDGED"]);
  });

  test("refuses a manifest that still carries a credential", () => {
    const leaky = importedIntegration();
    leaky.manifest.operations[0]!.params = [{ name: "api_key", in: "query", dataType: "string", default: FAKE_LIVE_KEY }];
    const res = applyOp(createEmptyBlueprint("p"), { opId: "x", type: "set_integration", app: "petstore", integration: leaky }, catalog);
    expect(codes(res)).toEqual(["INTEGRATION_CREDENTIAL_PRESENT"]);
    expect(JSON.stringify(res)).not.toContain(FAKE_LIVE_KEY);
  });

  test("holds at most 10 imported integrations", () => {
    let state = createEmptyBlueprint("p");
    for (let i = 0; i < PROJECT_INTEGRATIONS_MAX; i++) state = withIntegration(state, `api-${i}`);
    const res = applyOp(state, { opId: "x", type: "set_integration", app: "api-extra", integration: importedIntegration("api-extra") }, catalog);
    expect(codes(res)).toEqual(["INTEGRATION_LIMIT"]);
  });

  test("caps one imported integration's size, and counts integrations and assets toward one content budget", () => {
    const padded = (app: string, chars: number) => {
      const record = importedIntegration(app);
      record.manifest.operations[0]!.params = [
        {
          name: "kind",
          in: "query",
          dataType: "string",
          enum: Array.from({ length: 256 }, (_, i) => `${"v".repeat(chars)}${String.fromCharCode(97 + (i % 26))}`),
        },
      ];
      return record;
    };
    const huge = applyOp(createEmptyBlueprint("p"), { opId: "x", type: "set_integration", app: "huge", integration: padded("huge", 600) }, catalog);
    expect(codes(huge)).toEqual(["INTEGRATION_TOO_LARGE"]);

    let state = createEmptyBlueprint("p");
    for (let i = 0; i < 5; i++) {
      const res = applyOp(state, { opId: `i${i}`, type: "set_integration", app: `big-${i}`, integration: padded(`big-${i}`, 420) }, catalog);
      if (!res.ok) throw new Error(JSON.stringify(res.errors));
      state = res.state;
    }
    const assets = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`page-${i}.html`, "x".repeat(170 * 1024)]));
    expect(codes(applyOp(state, { opId: "a", type: "set_assets", assets }, catalog))).toEqual(["STATE_BUDGET_EXCEEDED"]);
    expect(applyOp(createEmptyBlueprint("p"), { opId: "a", type: "set_assets", assets }, catalog).ok).toBe(true);
  });

  test("removal is refused while a workflow uses the integration, and restores the previous state otherwise", () => {
    const state = withIntegration(createEmptyBlueprint("p"));
    const used = applyOps(
      state,
      [
        {
          opId: "wf",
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
      catalog,
    );
    expect(used.ok).toBe(true);
    if (!used.ok) return;
    expect(codes(applyOp(used.state, { opId: "rm", type: "set_integration", app: "petstore", integration: null }, catalog))).toEqual(["INTEGRATION_IN_USE"]);
    const removed = applyOp(state, { opId: "rm", type: "set_integration", app: "petstore", integration: null }, catalog);
    expect(removed.ok && removed.state.integrations).toBeUndefined();
  });

  test("readiness, diff, hashes and export see the integration", () => {
    const empty = createEmptyBlueprint("p");
    const state = withIntegration(empty);
    expect(computeReadiness(state, catalog).needs.some((n) => n.message.includes("petstore"))).toBe(false);

    const diff = computeSemanticDiff(empty, state);
    expect(diff.isEmpty).toBe(false);
    expect(diff.integrations?.requiresHumanApproval).toBe(true);
    expect(diff.integrations?.added[0]).toMatchObject({ app: "petstore", baseUrl: "https://petstore.example.com/v1", authType: "none" });
    expect(computeSemanticDiff(state, state).integrations).toBeUndefined();

    expect(semanticHash(state)).not.toBe(semanticHash(empty));
    expect(computeBlueprintBuildHash({ ...state, bricks: [] })).not.toBe(computeBlueprintBuildHash({ ...empty, bricks: [] }));

    const bundle = exportBlueprintBundle(state);
    expect(bundle.integrations?.petstore?.specHash).toBe(state.integrations?.petstore?.specHash);
    const parsed = parseBlueprintBundle(JSON.parse(JSON.stringify(bundle)), { catalog });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.state.integrations?.petstore?.manifest.app).toBe("petstore");

    // Replacing a project with an import puts the integration in before the workflows that use it.
    const ops = buildImportOps(state, empty);
    expect(ops.some((op) => op.type === "set_integration")).toBe(true);
  });
});
