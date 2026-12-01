import { describe, expect, it } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import { withProjectIntegrations } from "@tangebricks/assembler";
import type { IntegrationManifestFile } from "@tangebricks/assembler";
import type { ExecutionContext } from "@tangebricks/sdk";
import { buildExecutorsFromCatalog, buildRegistryFromCatalog, createIntegrationOperationExecutor, getRegisteredIntegrationOperation } from "../src/index.ts";

// Story 6.13: a project's imported integration is registered for that project only. Building one project's registry and
// executors (or binding one of its operations) must not make the operation reachable from another project in the same
// isolate.

const manifest: IntegrationManifestFile = {
  manifestVersion: 2,
  kind: "integration",
  app: "acme-imported",
  version: "1.0.0",
  ui: { displayName: "Acme", category: "developer", summary: "Imported", maturity: "experimental", maturityReason: "Imported by a builder" },
  auth: { type: "none" },
  baseUrl: "https://api.acme.example/v1",
  allowedHosts: ["api.acme.example"],
  operations: [{ operationId: "ping", label: "Ping", summary: "Ping", method: "GET", path: "/ping", response: {}, sideEffects: "read" }],
  fidelity: { specHash: `sha256:${"b".repeat(64)}`, importerVersion: "2.0.0", level: "exact", unsupported: [] },
};

const ctxFor = (nodeType: string): ExecutionContext => ({ nodeId: "n1", nodeType, data: {}, input: {} }) as unknown as ExecutionContext;

describe("project-scoped imported integrations (story 6.13)", () => {
  it("project A's registry and executors have its operation; project B's, built afterwards in the same isolate, do not", async () => {
    const projectA = withProjectIntegrations(catalog, { [manifest.app]: manifest });
    expect(projectA.integrations?.[manifest.app]?.scope).toBe("project");
    expect(catalog.integrations?.[manifest.app]).toBeUndefined();

    const registryA = buildRegistryFromCatalog(projectA);
    const executorsA = buildExecutorsFromCatalog(projectA);
    createIntegrationOperationExecutor(manifest, manifest.operations[0]!);
    expect(registryA.has("int:acme-imported.ping")).toBe(true);
    expect(executorsA.has("int:acme-imported.ping")).toBe(true);

    // Nothing isolate-wide learned the operation.
    expect(getRegisteredIntegrationOperation("int:acme-imported.ping")).toBeUndefined();

    const registryB = buildRegistryFromCatalog(catalog);
    const executorsB = buildExecutorsFromCatalog(catalog);
    expect(registryB.has("int:acme-imported.ping")).toBe(false);
    expect(executorsB.has("int:acme-imported.ping")).toBe(false);
    // B's generic integration executor cannot reach A's operation either.
    await expect(executorsB.get("integration.operation")!(ctxFor("int:acme-imported.ping"))).rejects.toThrow(/INTEGRATION_OPERATION_NOT_FOUND/);
  });

  it("the shipped catalog's integrations stay registered isolate-wide", () => {
    buildRegistryFromCatalog(catalog);
    const [app, entry] = Object.entries(catalog.integrations ?? {})[0]!;
    expect(getRegisteredIntegrationOperation(`int:${app}.${entry.manifest.operations[0]!.operationId}`)).toBeDefined();
  });
});
