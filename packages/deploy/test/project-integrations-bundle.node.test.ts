import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { PROJECT_INTEGRATIONS_FILE, assemble, withProjectIntegrations } from "@tangebricks/assembler";
import type { IntegrationManifestFile } from "@tangebricks/assembler";
import { catalog } from "../../assembler/catalog.generated.ts";
import { TWO_BRICK_BLUEPRINT } from "../../../test/support/blueprints.ts";
import { OUT_DIR, writeProject } from "../../../test/support/emitted.ts";
import { bundleWorker, readProjectIntegrations } from "../src/bundle.ts";
import { createDeployBricks } from "../src/worker/catalog-bricks.ts";

// Story 6.13: a project's imported integrations reach its deployed app. The assembler writes them to
// project-integrations.json (only when the project has any), the bundle passes them to createDeployBricks, and the
// deployed Workflow's registry and executors then hold the project's `int:<app>.*` operations. Another project's bundle
// does not.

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
  fidelity: { specHash: `sha256:${"c".repeat(64)}`, importerVersion: "2.0.0", level: "exact", unsupported: [] },
};

describe("imported integrations in the deploy bundle (story 6.13)", () => {
  test("the assembler writes project-integrations.json only for a project with imports", () => {
    const plain = assemble(TWO_BRICK_BLUEPRINT, catalog);
    const withImport = assemble(TWO_BRICK_BLUEPRINT, withProjectIntegrations(catalog, [manifest]));
    if (!plain.ok || !withImport.ok) throw new Error("assemble failed");
    expect(plain.files[PROJECT_INTEGRATIONS_FILE]).toBeUndefined();
    expect(JSON.parse(withImport.files[PROJECT_INTEGRATIONS_FILE]!)).toEqual([manifest]);
  });

  test("createDeployBricks puts the project's operations in its registry and executors, and only there", () => {
    const own = createDeployBricks({ projectIntegrations: [manifest] });
    expect(own.registry.has("int:acme-imported.ping")).toBe(true);
    expect(own.executors.has("int:acme-imported.ping")).toBe(true);
    const other = createDeployBricks();
    expect(other.registry.has("int:acme-imported.ping")).toBe(false);
    expect(other.executors.has("int:acme-imported.ping")).toBe(false);
  });

  test("the bundle reads the file and carries the manifests into the Worker", async () => {
    const assembled = assemble(TWO_BRICK_BLUEPRINT, withProjectIntegrations(catalog, [manifest]));
    if (!assembled.ok) throw new Error(assembled.errors.join("; "));
    const dir = join(OUT_DIR, "project-integrations-bundle");
    rmSync(dir, { recursive: true, force: true });
    await writeProject(dir, assembled.files);
    expect(JSON.parse(readProjectIntegrations(dir)!)).toEqual([manifest]);
    const bundle = await bundleWorker({ projectDir: dir, demoHtml: "<!doctype html>" });
    expect(bundle.code).toContain("api.acme.example");
  }, 120_000);
});
