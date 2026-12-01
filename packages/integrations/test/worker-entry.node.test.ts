import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { computeSpecHash, importIntegrationSpec } from "../src/index.ts";
import {
  collectSpecCredentials,
  computeSpecHashWeb,
  importIntegrationCore,
  listSpecOperations,
  redactCredentials,
  scrubImportedManifest,
  specServerUrls,
} from "../src/worker.ts";
import type { CurationConfig } from "../src/worker.ts";

// Story 6.13: the importer's Worker entry. It imports without the tokenizer or node:crypto, hashes exactly as the CLI
// does, lists a spec's operations and servers before any curation exists, and finds and scrubs credentials.

const KEY = ["sk", "live", "51HcanaryLEAKEDKEY0123456789abcd"].join("_");
const spec = {
  openapi: "3.0.3",
  info: { title: "Petstore", version: "1.0.0" },
  servers: [
    { url: "https://{region}.petstore.example/v1", variables: { region: { default: "eu" } } },
    { url: "https://mirror.example/?token=Zx9canaryTOKEN44551122" },
  ],
  components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key", "x-tokenName": "id_token", example: KEY } } },
  security: [{ key: [] }],
  paths: {
    "/pets": {
      get: {
        operationId: "listPets",
        description: `Call with ${KEY} for testing`,
        parameters: [
          { name: "X-API-Key", in: "header", schema: { type: "string" }, example: KEY },
          { name: "api_key", in: "query", schema: { type: "string", default: KEY } },
          { name: "limit", in: "query", schema: { type: "integer", default: 10 } },
        ],
        responses: { "200": { description: "ok" } },
      },
    },
  },
};

const curation = (app: string): CurationConfig => ({
  app,
  specProvenance: "upstream",
  ui: { displayName: "Petstore", category: "developer", summary: "Imported", maturity: "experimental", maturityReason: "Imported by a builder" },
  auth: { type: "apiKey", in: "header", headerName: "X-API-Key" },
  baseUrl: "https://eu.petstore.example/v1",
  allowedHosts: ["eu.petstore.example"],
});

describe("@tangebricks/integrations/worker (story 6.13)", () => {
  test("loads neither the tokenizer nor node:crypto", () => {
    const sources = ["worker.ts", "import-core.ts", "spec-hash-web.ts", "credential-scrub.ts", "spec-operations.ts", "util.ts"].map((f) =>
      readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"),
    );
    for (const text of sources) {
      expect(text).not.toMatch(/from "gpt-tokenizer|from "node:crypto"|from "\.\/metrics\.ts"|from "\.\/spec-hash\.ts"|from "\.\/importer\.ts"/);
    }
  });

  test("hashes the same bytes as the CLI, for text and for a parsed spec", async () => {
    const text = JSON.stringify(spec, null, 2);
    expect(await computeSpecHashWeb(text)).toBe(computeSpecHash(text));
    expect(await computeSpecHashWeb(structuredClone(spec))).toBe(computeSpecHash(structuredClone(spec)));
  });

  test("the core import is the CLI import without token metrics", async () => {
    const cli = importIntegrationSpec({ spec: structuredClone(spec), curation: curation("pets"), mode: "lenient" });
    const core = importIntegrationCore({
      spec: structuredClone(spec),
      curation: curation("pets"),
      mode: "lenient",
      specHash: await computeSpecHashWeb(structuredClone(spec)),
    });
    expect(core.manifest).toEqual(cli.manifest);
    expect(core.report).toEqual(cli.report);
    expect("tokenMetrics" in core).toBe(false);
  });

  test("lists operations and server URLs (variables expanded) before any curation", () => {
    expect(listSpecOperations(spec).map((o) => [o.operationId, o.method, o.path])).toEqual([["listPets", "GET", "/pets"]]);
    expect(specServerUrls(spec)[0]).toBe("https://eu.petstore.example/v1");
  });

  test("finds the key in examples, defaults and free text, and the token in a server URL; leaves names alone", () => {
    const found = collectSpecCredentials(spec);
    expect(found).toContain(KEY);
    expect(found).toContain("Zx9canaryTOKEN44551122");
    expect(found).not.toContain("id_token");
    expect(found).not.toContain("X-API-Key");
  });

  test("scrubs the manifest and the report: no default on a key parameter, the key gone from every string", async () => {
    const secrets = collectSpecCredentials(spec);
    const result = importIntegrationCore({
      spec: structuredClone(spec),
      curation: curation("pets"),
      mode: "lenient",
      specHash: await computeSpecHashWeb(structuredClone(spec)),
    });
    const manifest = scrubImportedManifest(result.manifest, secrets);
    const report = redactCredentials(result.report, secrets);
    const text = JSON.stringify({ manifest, report });
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("Zx9canaryTOKEN44551122");
    expect(manifest.operations[0]!.params?.find((p) => p.name === "api_key")?.default).toBeUndefined();
    expect(manifest.operations[0]!.params?.find((p) => p.name === "limit")?.default).toBe(10);
    expect(manifest.auth).toMatchObject({ type: "apiKey", headerName: "X-API-Key" });
    expect(manifest.defaultHeaders).toBeUndefined();
  });

  test("structural identifiers and ordinary ids are never secrets: a digit-heavy operationId and a UUID example import cleanly", async () => {
    const reports = {
      openapi: "3.0.3",
      info: { title: "Reports 2024 Q1 v20240101", version: "1.0.0" },
      servers: [{ url: "https://reports.example/v1" }],
      paths: {
        "/reports/20240101/{reportId}": {
          get: {
            operationId: "getReportsByDate20240101V2",
            summary: "Reports for 2024-01-01 (batch 7f3a9c21e5b84d06aa11)",
            parameters: [{ name: "reportId", in: "path", required: true, schema: { type: "string" }, example: "123e4567-e89b-12d3-a456-426614174000" }],
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };
    expect(collectSpecCredentials(reports)).toEqual([]);
    const cur = { ...curation("reports"), auth: { type: "none" as const }, baseUrl: "https://reports.example/v1", allowedHosts: ["reports.example"] };
    const result = importIntegrationCore({
      spec: structuredClone(reports),
      curation: cur,
      mode: "lenient",
      specHash: await computeSpecHashWeb(structuredClone(reports)),
    });
    const manifest = scrubImportedManifest(result.manifest, collectSpecCredentials(reports));
    expect(manifest.operations.map((o) => o.operationId)).toEqual(["getReportsByDate20240101V2"]);
    expect(manifest.operations[0]!.path).toBe("/reports/20240101/{reportId}");
    // the literal-key spec stays redacted
    expect(collectSpecCredentials(spec)).toContain(KEY);
  });

  test("redaction keeps object keys and leaves values without secrets as they were", () => {
    expect(redactCredentials({ [KEY.slice(0, 4)]: `a ${KEY} b`, n: 1 }, [KEY])).toEqual({ [KEY.slice(0, 4)]: "a [redacted] b", n: 1 });
    expect(redactCredentials("plain", [])).toBe("plain");
  });
});
