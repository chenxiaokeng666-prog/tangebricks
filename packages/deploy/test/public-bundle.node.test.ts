import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { assemble } from "@tangebricks/assembler";
import { applyMigration } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import { catalog } from "../../assembler/catalog.generated.ts";
import { TWO_BRICK_BLUEPRINT } from "../../../test/support/blueprints.ts";
import { OUT_DIR, writeProject } from "../../../test/support/emitted.ts";
import { PublicModeRefusedError, bundleWorker, resolvePublicMode } from "../src/bundle.ts";
import type { WorkerBundle } from "../src/bundle.ts";
import { KEY_HEADER } from "../src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../src/worker/proof-routes.ts";
import referenceBlueprint from "../../../presets/reference-ai-saas.blueprint.json" with { type: "json" };

// Story 3.1: the bundled reference app (core-auth identity) is built in public mode with its public/ folder as assets, and
// the uploaded script itself, run in real workerd, serves sign-up without the key while the deploy's routes keep needing
// it. The stub identity is never bundled public.

const KEY = "public-bundle-key-0123456789abcdef";
const dir = (name: string) => join(OUT_DIR, "public-bundle", name);
let referenceFiles: Record<string, string>;
let bundle: WorkerBundle;
let mf: Miniflare;

beforeAll(async () => {
  const assembled = assemble(referenceBlueprint, catalog);
  if (!assembled.ok) throw new Error(assembled.errors.join("; "));
  referenceFiles = assembled.files;
  rmSync(dir("reference"), { recursive: true, force: true });
  await writeProject(dir("reference"), referenceFiles);
  bundle = await bundleWorker({ projectDir: dir("reference"), environment: "preview", resolveRepoBricks: true });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.code,
      compatibilityDate: "2026-10-01",
      compatibilityFlags: bundle.compatibilityFlags,
      d1Databases: ["DB"],
      bindings: { POC_ACCESS_KEY: KEY, BETTER_AUTH_SECRET: "public-bundle-better-auth-secret-0123456789" },
    }),
  );
  const db = (await mf.getD1Database("DB")) as unknown as D1Like;
  for (const [path, sql] of Object.entries(referenceFiles).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (path.startsWith("migrations/")) await applyMigration(db, sql);
}, 180_000);

afterAll(async () => {
  await mf?.dispose();
});

describe("the reference app's bundle", () => {
  test("is built in public mode and carries the public/ folder as assets, with a hash", () => {
    expect(bundle.publicMode).toBe(true);
    expect(bundle.assets?.map((a) => a.path).sort()).toEqual(["/app.js", "/index.html", "/styles.css"]);
    expect(bundle.assetsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.compatibilityFlags).toEqual(["nodejs_compat"]);
    expect(bundle.code).toContain("publicMode: true");
  });

  test("the uploaded script, in workerd: sign-up and the identity guard answer without the key; the deploy's routes do not", async () => {
    const origin = "http://deployed.invalid";
    const call = (path: string, init: RequestInit = {}) => mf.dispatchFetch(`${origin}${path}`, init as never) as unknown as Promise<Response>;
    expect((await call("/healthz")).status).toBe(200);
    expect((await call("/api/workspaces")).status).toBe(401);
    // Story 6.17: the reference app runs core-auth's "free" profile: a password sign-up is refused (403
    // PASSWORDS_DISABLED) and sign-up is by emailed code, whose send answers without the key.
    const passwordSignUp = await call("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: "bundle@example.test", password: "bundle-pass-123456", name: "Bundle" }),
    });
    expect(passwordSignUp.status).toBe(403);
    const signUp = await call("/api/auth/email-otp/send-verification-otp", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: "bundle@example.test", type: "sign-in" }),
    });
    expect(signUp.status).toBe(200);
    for (const path of [WORKFLOW_RUNS_PATH, "/__px/events", "/poc/wallet", "/readyz", "/demo"]) {
      expect((await call(path, { method: path === WORKFLOW_RUNS_PATH ? "POST" : "GET" })).status, path).toBe(401);
    }
    // with the key the probe reaches the project (503 here only because this test applied no _projectx_migrations record)
    expect((await call("/readyz", { headers: { [KEY_HEADER]: KEY } })).status).not.toBe(401);
  });
});

describe("the stub identity is never public", () => {
  test("resolvePublicMode: real identity defaults to public, stub to gated; stub with public or with assets is refused", () => {
    expect(resolvePublicMode("core-auth", undefined, false)).toBe(true);
    expect(resolvePublicMode("core-auth", false, false)).toBe(false);
    expect(resolvePublicMode("stub", undefined, false)).toBe(false);
    expect(() => resolvePublicMode("stub", true, false)).toThrow(PublicModeRefusedError);
    expect(() => resolvePublicMode("stub", undefined, true)).toThrow(PublicModeRefusedError);
  });

  test("bundling a stub project with publicMode, or with a public/ folder, is refused before esbuild runs", async () => {
    const assembled = assemble(TWO_BRICK_BLUEPRINT, catalog);
    if (!assembled.ok) throw new Error(assembled.errors.join("; "));
    rmSync(dir("stub"), { recursive: true, force: true });
    await writeProject(dir("stub"), assembled.files);
    await expect(bundleWorker({ projectDir: dir("stub"), demoHtml: "<p>demo</p>", publicMode: true })).rejects.toThrow(PublicModeRefusedError);
    mkdirSync(join(dir("stub"), "public"), { recursive: true });
    writeFileSync(join(dir("stub"), "public", "index.html"), "<p>hi</p>");
    await expect(bundleWorker({ projectDir: dir("stub"), demoHtml: "<p>demo</p>" })).rejects.toThrow(/identity "stub"/);
  });

  test("a stub project without assets bundles exactly as before: gated, demo page served", async () => {
    rmSync(join(dir("stub"), "public"), { recursive: true, force: true });
    const stub = await bundleWorker({ projectDir: dir("stub"), demoHtml: "<p>demo</p>" });
    expect(stub.publicMode).toBe(false);
    expect(stub.assets).toBeUndefined();
    expect(stub.code).not.toContain("publicMode: true");
  }, 120_000);
});
