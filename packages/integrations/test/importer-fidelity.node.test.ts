import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { IntegrationManifestSchema, projectIntegrationToNodes } from "@tangebricks/assembler";
import { analyzeSpec, extractOpenApi3Operations, importIntegrationSpec, sanitizeOperationId } from "../src/importer.ts";
import type { CurationConfig } from "../src/importer.ts";
import { collisionOperationId } from "../src/util.ts";
import { measureSpecFidelity } from "../src/fidelity/measure.ts";

// Story 6.14: collision-safe operation ids, OpenAPI auto-pagination, and the importer-aware fidelity checks.

const __dirname = dirname(fileURLToPath(import.meta.url));
const cashfreeSpec = JSON.parse(readFileSync(resolve(__dirname, "fixtures/wire-name/cashfree-pg-min.openapi.json"), "utf8"));

const curationFor = (includeOperations: string[], pagination?: Record<string, unknown>): CurationConfig =>
  ({
    app: "fixture",
    specProvenance: "upstream" as const,
    ui: { displayName: "Fixture", category: "developer", summary: "Fixture", maturity: "beta" as const, maturityReason: "Test fixture" },
    auth: { type: "none" as const },
    baseUrl: "https://api.example.com",
    allowedHosts: ["api.example.com"],
    includeOperations,
    ...(pagination ? { operations: { [includeOperations[0]!]: { pagination } } } : {}),
  }) as CurationConfig;

const opId = (raw: string) => ({ operationId: raw, responses: { "200": { description: "ok" } } });

describe("Story 6.14 operation ids", () => {
  it("collisionOperationId truncates the base before suffixing, never leaves `__`, and skips taken ids", () => {
    const base = sanitizeOperationId(`${"a".repeat(57)}_b${"c".repeat(20)}`);
    const id = collisionOperationId(base, "post", () => false);
    expect(id.length).toBeLessThanOrEqual(64);
    expect(id).toMatch(/^[A-Za-z0-9_]{1,64}$/);
    expect(id).not.toContain("__");
    expect(sanitizeOperationId(id)).toBe(id);
    const taken = new Set([id]);
    const next = collisionOperationId(base, "post", (c) => taken.has(c));
    expect(next).not.toBe(id);
    expect(next.length).toBeLessThanOrEqual(64);
    expect(sanitizeOperationId(next)).toBe(next);
  });

  it("cashfree-pg-min: both colliding ops import on their own by their own ids", () => {
    const ids = [...extractOpenApi3Operations(cashfreeSpec).keys()];
    expect(ids).toEqual(["create_order_post", "create_order_post_2"]);
    for (const id of ids) {
      const res = importIntegrationSpec({ spec: cashfreeSpec, format: "openapi3", curation: curationFor([id]), mode: "lenient" });
      expect(res.manifest.operations.map((o) => o.operationId)).toEqual([id]);
      expect(IntegrationManifestSchema.safeParse(res.manifest).success).toBe(true);
    }
    const first = importIntegrationSpec({ spec: cashfreeSpec, format: "openapi3", curation: curationFor(["create_order_post"]), mode: "lenient" });
    const op = first.manifest.operations[0]!;
    expect(op.params?.find((p) => p.name === "x_client_id")?.wireName).toBe("x-client-id");
    expect(op.params?.find((p) => p.name === "filter_status_")?.wireName).toBe("filter[status]");
    expect(op.body?.fields?.find((f) => f.name === "billing_address")?.wireName).toBe("billing-address");
  });

  it("a base id (or raw spec id) with colliding siblings is refused as ambiguous, listing the candidates", () => {
    for (const name of ["create_order", "create-order"]) {
      expect(() => importIntegrationSpec({ spec: cashfreeSpec, format: "openapi3", curation: curationFor([name]) })).toThrow(
        /OPENAPI_IMPORT_AMBIGUOUS_OPERATION.*create_order_post, create_order_post_2/,
      );
    }
  });

  it("a colliding id near 64 characters stays <= 64, unique and sanitize-stable, and each member imports", () => {
    const long = `${"x".repeat(62)}_y`;
    const spec = {
      openapi: "3.0.3",
      info: { title: "long", version: "1.0.0" },
      paths: { "/a": { get: opId(`${long}_one`) }, "/b": { get: opId(`${long}_two`), post: opId(`${long}_three`) } },
    };
    const ids = [...extractOpenApi3Operations(spec).keys()];
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_]{1,64}$/);
      expect(sanitizeOperationId(id)).toBe(id);
      const res = importIntegrationSpec({ spec, format: "openapi3", curation: curationFor([id]), mode: "lenient" });
      expect(res.manifest.operations[0]!.operationId).toBe(id);
    }
  });

  it("ids that collide with nothing are unchanged, and a suffix never takes an existing op's id", () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "keep", version: "1.0.0" },
      paths: {
        "/a": { post: opId("create_order") },
        "/b": { post: opId("create-order") },
        "/c": { post: opId("create_order_post"), get: opId("listThings") },
      },
    };
    const ids = [...extractOpenApi3Operations(spec).keys()].sort();
    expect(ids).toEqual(["create_order_post", "create_order_post_2", "create_order_post_3", "listThings"].sort());
    const ops = extractOpenApi3Operations(spec);
    expect(ops.get("create_order_post")!.path).toBe("/c");
    expect(ops.get("listThings")!.path).toBe("/c");
  });
});

const listSpec = (responses: Record<string, unknown>, params: unknown[] = []) => ({
  openapi: "3.0.3",
  info: { title: "lists", version: "1.0.0" },
  paths: { "/v1/things": { get: { operationId: "listThings", parameters: params, responses } } },
});
const q = (name: string, type = "string") => ({ name, in: "query", required: false, schema: { type } });
const hasMoreResponse = {
  "200": {
    description: "ok",
    content: {
      "application/json": {
        schema: { type: "object", properties: { data: { type: "array", items: { type: "object" } }, has_more: { type: "boolean" }, url: { type: "string" } } },
      },
    },
  },
};

describe("Story 6.14 OpenAPI auto-pagination", () => {
  it("has_more + starting_after becomes lastItemCursor that does not follow pages by default", () => {
    const spec = listSpec(hasMoreResponse, [q("starting_after"), q("limit", "integer")]);
    const report = analyzeSpec({ spec, format: "openapi3", appName: "lists" });
    const op = extractOpenApi3Operations(spec).get("listThings")!;
    expect(op.pagination).toEqual({
      style: "lastItemCursor",
      paramName: "starting_after",
      responsePath: "data",
      itemIdPath: "id",
      hasMorePath: "has_more",
      maxPages: 5,
      followPages: false,
    });
    expect(report.entries.some((e) => e.code === "PAGINATION_MAPPED" && e.op === "listThings")).toBe(true);
    expect(report.entries.some((e) => e.code === "PAGINATION_UNMODELLED")).toBe(false);

    const res = importIntegrationSpec({ spec, format: "openapi3", curation: curationFor(["listThings"]), mode: "lenient" });
    const node = projectIntegrationToNodes(res.manifest)[0]!;
    expect(node.inputs.find((i) => i.id === "followPages")).toEqual({ id: "followPages", dataType: "boolean" });
    expect(node.outputs.map((o) => o.id)).toEqual(expect.arrayContaining(["truncated", "nextCursor"]));
  });

  it("a Link header on a top-level array response becomes link pagination over the root", () => {
    const spec = listSpec(
      {
        "200": {
          description: "ok",
          headers: { Link: { schema: { type: "string" } } },
          content: { "application/json": { schema: { type: "array", items: { type: "object" } } } },
        },
      },
      [q("page", "integer")],
    );
    expect(extractOpenApi3Operations(spec).get("listThings")!.pagination).toMatchObject({ style: "link", responsePath: ".", followPages: false, maxPages: 5 });
  });

  it("a signal without a usable cursor param stays unmodelled and reported", () => {
    const spec = listSpec(hasMoreResponse, [q("limit", "integer")]);
    const report = analyzeSpec({ spec, format: "openapi3", appName: "lists" });
    expect(extractOpenApi3Operations(spec).get("listThings")!.pagination).toBeUndefined();
    expect(report.entries.some((e) => e.code === "PAGINATION_UNMODELLED")).toBe(true);
  });

  it("curated pagination replaces auto-detection and keeps following by default", () => {
    const curated = { style: "lastItemCursor", paramName: "starting_after", responsePath: "data", maxPages: 3, itemIdPath: "id", hasMorePath: "has_more" };
    const spec = listSpec(hasMoreResponse, [q("starting_after")]);
    const res = importIntegrationSpec({ spec, format: "openapi3", curation: curationFor(["listThings"], curated), mode: "lenient" });
    expect(res.manifest.operations[0]!.pagination).toEqual(curated);
    expect(res.manifest.operations[0]!.pagination?.followPages).toBeUndefined();
  });
});

// One spec that exercises every importer-aware class: a typed response, auto-pagination, altered header / query /
// path / body names, and a collision group.
const fidelitySpec = {
  openapi: "3.0.3",
  info: { title: "aware", version: "1.0.0" },
  servers: [{ url: "https://api.example.com" }],
  paths: {
    "/v1/things": { get: { operationId: "listThings", parameters: [q("starting_after")], responses: hasMoreResponse } },
    "/v1/things/{thing-id}": {
      post: {
        operationId: "updateThing",
        parameters: [
          { name: "thing-id", in: "path", required: true, schema: { type: "string" } },
          { name: "x-api-version", in: "header", schema: { type: "string" } },
          { name: "filter[status]", in: "query", schema: { type: "string" } },
        ],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { "billing-address": { type: "string" } } } } } },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
      },
    },
    "/v1/a": { post: opId("create_order") },
    "/v1/b": { post: opId("create-order") },
  },
};
const ASPECT_CLASSES = [
  "response_schema_ignored",
  "pagination_unmodelled",
  "header_name_altered",
  "path_query_name_altered",
  "body_field_name_altered",
  "op_id_collision_overwrites",
] as const;

const degrade = (fn: (op: any) => any) => (m: Map<string, any>) => new Map([...m].map(([k, op]) => [k, fn(structuredClone(op))]));

describe("Story 6.14 importer-aware fidelity checks", () => {
  it("a faithful import clears every importer-aware class", () => {
    const report = measureSpecFidelity(fidelitySpec, "openapi3");
    for (const c of ASPECT_CLASSES) expect(report.classes[c], c).toBeUndefined();
    expect(report.importableOps).toBe(4);
  });

  it("outputs stripped (or status/body-only) keeps response_schema_ignored flagged", () => {
    const stripped = measureSpecFidelity(fidelitySpec, "openapi3", { transformExtracted: degrade((op) => ({ ...op, response: {} })) });
    expect(stripped.classes.response_schema_ignored).toBe(2);
    const statusOnly = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: degrade((op) => ({
        ...op,
        response: {
          outputs: [
            { id: "status", dataType: "number" },
            { id: "body", dataType: "any" },
          ],
        },
      })),
    });
    expect(statusOnly.classes.response_schema_ignored).toBe(2);
    const mistyped = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: degrade((op) => ({
        ...op,
        response: {
          outputs: [
            { id: "id", dataType: "number" },
            { id: "data", dataType: "string" },
          ],
        },
      })),
    });
    expect(mistyped.classes.response_schema_ignored).toBe(2);
  });

  it("reserved or untyped ports never clear response_schema_ignored, even when the schema has body/status properties", () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "envelope", version: "1.0.0" },
      paths: {
        "/issue": {
          get: {
            operationId: "getIssue",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: { type: "object", properties: { body: { type: "string" }, status: { type: "string" }, title: { type: "string" } } },
                  },
                },
              },
            },
          },
        },
      },
    };
    expect(measureSpecFidelity(spec, "openapi3").classes.response_schema_ignored).toBeUndefined();
    const statusBodyOnly = measureSpecFidelity(spec, "openapi3", {
      transformExtracted: degrade((op) => ({
        ...op,
        response: {
          outputs: [
            { id: "status", dataType: "number" },
            { id: "body", dataType: "any" },
            { id: "body", dataType: "string" },
          ],
        },
      })),
    });
    expect(statusBodyOnly.classes.response_schema_ignored).toBe(1);
    const allAny = measureSpecFidelity(spec, "openapi3", {
      transformExtracted: degrade((op) => ({ ...op, response: { outputs: [{ id: "title", dataType: "any" }] } })),
    });
    expect(allAny.classes.response_schema_ignored).toBe(1);
  });

  it("any clears only a property the schema itself leaves mixed", () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "mixed", version: "1.0.0" },
      paths: {
        "/v": {
          get: {
            operationId: "getV",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      oneOf: [
                        { type: "object", properties: { value: { type: "string" } } },
                        { type: "object", properties: { value: { type: "number" } } },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    expect(measureSpecFidelity(spec, "openapi3").classes.response_schema_ignored).toBeUndefined();
    const typed = measureSpecFidelity(spec, "openapi3", {
      transformExtracted: degrade((op) => ({ ...op, response: { outputs: [{ id: "value", dataType: "string" }] } })),
    });
    expect(typed.classes.response_schema_ignored).toBe(1);
  });

  it("degraded tests never change importableOps (importability uses the real importer)", () => {
    const report = measureSpecFidelity(fidelitySpec, "openapi3", { transformExtracted: () => new Map() });
    expect(report.importableOps).toBe(4);
    expect(report.extractedOps).toBe(4);
  });

  it("pagination removed (or of a style that does not read the signal) keeps pagination_unmodelled flagged", () => {
    const removed = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: degrade(({ pagination: _p, ...op }) => op),
    });
    expect(removed.classes.pagination_unmodelled).toBe(1);
    const wrongStyle = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: degrade((op) => (op.pagination ? { ...op, pagination: { style: "link", responsePath: "data", maxPages: 5 } } : op)),
    });
    expect(wrongStyle.classes.pagination_unmodelled).toBe(1);
  });

  it("wireName removed keeps the three name classes flagged", () => {
    const report = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: degrade((op) => ({
        ...op,
        ...(op.params ? { params: op.params.map(({ wireName: _w, ...p }: any) => p) } : {}),
        ...(op.body?.fields ? { body: { ...op.body, fields: op.body.fields.map(({ wireName: _w, ...f }: any) => f) } } : {}),
      })),
    });
    expect(report.classes.header_name_altered).toBe(1);
    expect(report.classes.path_query_name_altered).toBe(1);
    expect(report.classes.body_field_name_altered).toBe(1);
  });

  it("duplicate ids keep op_id_collision_overwrites flagged", () => {
    const report = measureSpecFidelity(fidelitySpec, "openapi3", {
      transformExtracted: (m) => {
        const out = new Map<string, any>();
        for (const [k, op] of m) {
          const id = k.startsWith("create_order") ? "create_order" : k;
          out.set(id, { ...op, operationId: id });
        }
        return out;
      },
    });
    expect(report.classes.op_id_collision_overwrites).toBe(1);
  });

  it("cashfree-pg-min measures 2/2 importable with no name or collision class", () => {
    const report = measureSpecFidelity(cashfreeSpec, "openapi3", { appName: "cashfree-pg-min" });
    expect(report.importableOps).toBe(2);
    expect(report.opsWithStructuralDefect).toBe(0);
    for (const c of ASPECT_CLASSES) expect(report.classes[c], c).toBeUndefined();
  });
});

// A small Discovery document exercising every Discovery check measure-discovery.ts makes importer-aware.
const discoveryDoc = {
  kind: "discovery#restDescription",
  discoveryVersion: "v1",
  name: "things",
  version: "v1",
  rootUrl: "https://things.googleapis.com/",
  servicePath: "things/v1/",
  schemas: {
    ThingList: {
      id: "ThingList",
      type: "object",
      properties: { items: { type: "array", items: { type: "object" } }, nextPageToken: { type: "string" } },
    },
  },
  resources: {
    things: {
      methods: {
        list: {
          id: "things.list",
          httpMethod: "GET",
          path: "things",
          flatPath: "things",
          parameters: {
            pageToken: { type: "string", location: "query" },
            "filter.status": { type: "string", location: "query" },
          },
          response: { $ref: "ThingList" },
        },
        "list-all": { id: "things.things-list", httpMethod: "GET", path: "all", flatPath: "all", parameters: {} },
        list_all: { id: "things.things_list", httpMethod: "POST", path: "all2", flatPath: "all2", parameters: {} },
      },
    },
  },
};

describe("Story 6.14 importer-aware Discovery checks", () => {
  const measure = (transformExtracted?: (m: Map<string, any>) => Map<string, any>) =>
    measureSpecFidelity([discoveryDoc], "google-discovery", transformExtracted ? { transformExtracted } : undefined);

  it("a faithful import clears response, pagination, name and collision classes", () => {
    const report = measure();
    for (const c of ASPECT_CLASSES) expect(report.classes[c], c).toBeUndefined();
  });

  it("outputs stripped keeps response_schema_ignored flagged", () => {
    expect(measure(degrade((op) => ({ ...op, response: {} }))).classes.response_schema_ignored).toBe(1);
  });

  it("pagination removed keeps pagination_unmodelled flagged", () => {
    expect(measure(degrade(({ pagination: _p, ...op }) => op)).classes.pagination_unmodelled).toBe(1);
  });

  it("wireName removed keeps path_query_name_altered flagged", () => {
    const report = measure(degrade((op) => (op.params ? { ...op, params: op.params.map(({ wireName: _w, ...p }: any) => p) } : op)));
    expect(report.classes.path_query_name_altered).toBe(1);
  });

  it("duplicate ids keep op_id_collision_overwrites flagged", () => {
    const report = measure((m) => {
      const out = new Map<string, any>();
      for (const [k, op] of m) {
        const id = k.startsWith("things_things_list_") ? "things_things_list" : k;
        out.set(id, { ...op, operationId: id });
      }
      return out;
    });
    expect(report.classes.op_id_collision_overwrites).toBe(1);
  });
});
