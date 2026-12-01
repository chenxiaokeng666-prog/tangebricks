import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { ManifestSchema, assemble, checkBrickConfig } from "@tangebricks/assembler";
import { catalog } from "../../assembler/catalog.generated.ts";
import { TWO_BRICK_BLUEPRINT } from "../../../test/support/blueprints.ts";
import { createByocProvisioner, createHttpCloudflareApiClient } from "../src/index.ts";
import type { DeployTarget } from "../src/index.ts";
import {
  cpuLimitFromProjectFiles,
  createClient,
  createRequestBudget,
  memoryStore,
  openLedger,
  resourceNames,
  uploadMetadata,
} from "../src/provisioner/index.ts";
import type { DeployInput } from "../src/provisioner/index.ts";
import { createFakeCloudflare } from "./support/fake-cloudflare.ts";

// Story 6.17: a brick's settings can refuse a combination (manifest `settingRules`, fail closed) and ask for a CPU limit
// (manifest `cpuLimits`). core-auth uses both: `authProfile: "free"` with `passwords: true` is refused, and the "paid"
// profile (OWASP password hashes, ~155 ms of CPU each) records 1000 ms, which the deploy sets on the upload.

const authApp = (config: Record<string, unknown>) => ({ project: "auth-profile-app", bricks: [{ id: "core-auth", config }] });
const lockOf = (files: Record<string, string>) => JSON.parse(files["project.json"]!) as { limits?: { cpuMs: number } };
const wranglerOf = (files: Record<string, string>) => JSON.parse(files["wrangler.jsonc"]!.replace(/^\/\/.*\n/, "")) as { limits?: { cpu_ms: number } };

describe("assembly (story 6.17)", () => {
  test("free (the default): no CPU limit is recorded; the routes get authProfile free", () => {
    for (const config of [{}, { authProfile: "free" }]) {
      const built = assemble(authApp(config), catalog);
      expect(built.ok, JSON.stringify(!built.ok && built.errors)).toBe(true);
      if (!built.ok) continue;
      expect(lockOf(built.files).limits).toBeUndefined();
      expect(wranglerOf(built.files).limits).toBeUndefined();
      expect(built.files["src/index.ts"]).toContain('authProfile: "free"');
      expect(built.files["src/index.ts"]).not.toContain("passwords:");
    }
  });

  test("paid: the lock records limits.cpuMs 1000 and the wrangler.jsonc limits.cpu_ms 1000", () => {
    const built = assemble(authApp({ authProfile: "paid", passwords: true }), catalog);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(lockOf(built.files).limits).toEqual({ cpuMs: 1000 });
    expect(wranglerOf(built.files).limits).toEqual({ cpu_ms: 1000 });
    expect(built.files["src/index.ts"]).toContain('authProfile: "paid", passwords: true');
    expect(cpuLimitFromProjectFiles(built.files)).toBe(1000);
  });

  test("free with an explicit passwords: true is refused (assembly and a setting change alike); nothing is built", () => {
    const built = assemble(authApp({ authProfile: "free", passwords: true }), catalog);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.errors.join("\n")).toMatch(/core-auth: passwords: true needs authProfile paid/);
    const defaulted = assemble(authApp({ passwords: true }), catalog);
    expect(defaulted.ok).toBe(false);
    expect(checkBrickConfig("core-auth", { passwords: true }, catalog)).toEqual([expect.stringContaining("needs authProfile paid")]);
    expect(checkBrickConfig("core-auth", { authProfile: "paid", passwords: true }, catalog)).toEqual([]);
  });

  test("an app without such a brick records no limit", () => {
    const built = assemble(TWO_BRICK_BLUEPRINT, catalog);
    expect(built.ok).toBe(true);
    if (built.ok) expect(lockOf(built.files).limits).toBeUndefined();
  });

  test("the manifest schema: rules and limits may name only the brick's own settings; a limit stays in the platform's range", () => {
    const base = {
      manifestVersion: 2,
      kind: "brick",
      id: "my-brick",
      version: "1.0.0",
      trust: "first-party",
      settings: { mode: { type: "enum", values: ["a", "b"], default: "a" } },
      worker: { package: "@tangebricks/my-brick", routes: [] },
    };
    expect(ManifestSchema.safeParse({ ...base, settingRules: [{ when: [{ setting: "mode", equals: "b" }], message: "mode b is refused here" }] }).success).toBe(
      true,
    );
    expect(
      ManifestSchema.safeParse({ ...base, settingRules: [{ when: [{ setting: "other", equals: "b" }], message: "mode b is refused here" }] }).success,
    ).toBe(false);
    expect(ManifestSchema.safeParse({ ...base, cpuLimits: [{ cpuMs: 1000, when: { setting: "mode", equals: "b" } }] }).success).toBe(true);
    expect(ManifestSchema.safeParse({ ...base, cpuLimits: [{ cpuMs: 1000, when: { setting: "other", equals: "b" } }] }).success).toBe(false);
    for (const cpuMs of [5, 300_001, 1.5]) expect(ManifestSchema.safeParse({ ...base, cpuLimits: [{ cpuMs }] }).success).toBe(false);
  });
});

describe("the deploy (story 6.17)", () => {
  test("cpuLimitFromProjectFiles: none recorded is undefined; anything malformed is refused rather than uploaded", () => {
    expect(cpuLimitFromProjectFiles({})).toBeUndefined();
    expect(cpuLimitFromProjectFiles({ "project.json": "{}" })).toBeUndefined();
    expect(cpuLimitFromProjectFiles({ "project.json": JSON.stringify({ limits: { cpuMs: 300000 } }) })).toBe(300000);
    for (const limits of [{ cpuMs: 9 }, { cpuMs: 300001 }, { cpuMs: "1000" }, { cpuMs: 1000, memory: 1 }, null, 5]) {
      expect(() => cpuLimitFromProjectFiles({ "project.json": JSON.stringify({ limits }) })).toThrow(/limit/);
    }
  });

  const TOKEN = "cfut_S617CpuLimitTokeneeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  const ACCOUNT = "0123456789abcdef0123456789abcdef";
  const target: DeployTarget = { type: "byoc", accountId: ACCOUNT, tokenRef: "tok_s617_reference", envName: "preview" };

  test("Studio's upload (the HTTP control plane) sets limits.cpu_ms only when asked", async () => {
    const fake = createFakeCloudflare({
      token: TOKEN,
      accountId: ACCOUNT,
      tokenGroups: ["Account Settings Read", "Workers Scripts Write", "D1 Write", "Queues Write"],
    });
    const sleep = async () => {};
    const cp = createHttpCloudflareApiClient({ fetch: fake.fetch, sleep, budgetFor: () => createRequestBudget({ sleep }) });
    const provisioner = createByocProvisioner({ apiClient: cp, resolveToken: async () => TOKEN });
    const apply = (project: string, extra: Record<string, unknown>) =>
      provisioner.apply({
        target,
        project,
        buildHash: "b1",
        codeHash: "c1",
        graphHash: "g1",
        bundle: { code: "export default {};", sha256: "c1" },
        ...extra,
      } as never);
    await apply("s617-paid", { cpuMs: 1000 });
    expect(fake.metadataOf("px-s617-paid-preview")?.limits).toEqual({ cpu_ms: 1000 });
    await apply("s617-free", {});
    expect(fake.metadataOf("px-s617-free-preview")?.limits).toBeUndefined();
  });

  test("the provisioner's upload metadata (scripts and the CLI path) carries limits.cpu_ms only when asked", () => {
    const code = "export default {};";
    const input: DeployInput = {
      client: createClient({ credentials: { token: TOKEN, accountId: ACCOUNT }, fetch: async () => new Response("{}") }),
      ledger: openLedger(memoryStore(), () => "6a17c0de"),
      names: resourceNames("6a17c0de"),
      accessKey: "9f".repeat(32),
      bundle: { code, sha256: createHash("sha256").update(code).digest("hex") },
      migrations: [],
      compatibilityDate: "2026-10-01",
      environment: "dev",
    };
    expect(uploadMetadata({ ...input, cpuMs: 1000 }, "db-id", false).limits).toEqual({ cpu_ms: 1000 });
    expect("limits" in uploadMetadata(input, "db-id", false)).toBe(false);
  });
});
