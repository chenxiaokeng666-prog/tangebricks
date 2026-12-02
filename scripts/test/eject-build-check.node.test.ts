import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cleanEnv, registryEnv } from "../../packages/cli/src/index.ts";
import { installProblems, isInside, metafileProblems, registryInstallProblems, registryLeaks } from "../eject-build-check.ts";
import { NPM_CACHE_DIR, npmEnv } from "../registry-check.ts";

const made: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "px-eject-check-"));
  made.push(dir);
  return dir;
};
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("the eject CI check's guards", () => {
  test("a build input outside the folder, or a first-party source from node_modules, is refused", () => {
    const folder = resolve(scratch(), "app");
    expect(metafileProblems({ inputs: { "src/index.ts": {}, "vendor/sdk/src/index.ts": {}, "node_modules/hono/dist/index.js": {} } }, folder)).toEqual([]);
    expect(metafileProblems({ inputs: { "../../repo/packages/sdk/src/index.ts": {} } }, folder).join()).toContain("outside the ejected folder");
    expect(metafileProblems({ inputs: { "node_modules/@tangebricks/sdk/src/index.ts": {} } }, folder).join()).toContain("not a vendor/ source");
  });

  test("an installed @tangebricks package that is not the vendor/ copy, or one that resolves into the repository, is refused", () => {
    const root = scratch();
    const app = join(root, "app");
    const repo = join(root, "repo");
    mkdirSync(join(app, "vendor", "sdk"), { recursive: true });
    mkdirSync(join(repo, "packages", "sdk"), { recursive: true });
    mkdirSync(join(app, "node_modules", "@tangebricks"), { recursive: true });
    mkdirSync(join(app, "node_modules", "hono"));
    writeFileSync(join(app, "node_modules", "hono", "package.json"), "{}");
    symlinkSync(join(app, "vendor", "sdk"), join(app, "node_modules", "@tangebricks", "sdk"), "junction");
    expect(installProblems(app, repo)).toEqual([]);
    rmSync(join(app, "node_modules", "@tangebricks", "sdk"));
    symlinkSync(join(repo, "packages", "sdk"), join(app, "node_modules", "@tangebricks", "sdk"), "junction");
    const problems = installProblems(app, repo).join("\n");
    expect(problems).toContain("resolves into the repository");
    expect(problems).toContain("not from vendor/");
  });

  test("npm and wrangler run without the script runner's npm settings or Cloudflare credentials", () => {
    const env = cleanEnv({ PATH: "/bin", npm_config_registry: "x", PNPM_HOME: "y", CLOUDFLARE_API_TOKEN: "z", HOME: "/h" });
    expect(env).toMatchObject({ PATH: "/bin", HOME: "/h", WRANGLER_SEND_METRICS: "false" });
    expect(Object.keys(env)).not.toEqual(expect.arrayContaining(["npm_config_registry"]));
    expect(env.PNPM_HOME).toBeUndefined();
    expect(env.CLOUDFLARE_API_TOKEN).toBeUndefined();
  });

  // Story 4.3: registry mode.
  test("a registry-mode install: every @tangebricks package a published, built copy in node_modules, no vendor/", () => {
    const root = scratch();
    const app = join(root, "app");
    const repo = join(root, "repo");
    mkdirSync(repo, { recursive: true });
    const put = (name: string, manifest: Record<string, unknown>) => {
      mkdirSync(join(app, "node_modules", name), { recursive: true });
      writeFileSync(join(app, "node_modules", name, "package.json"), JSON.stringify({ name, ...manifest }));
    };
    put("@tangebricks/sdk", { private: false, exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } } });
    put("hono", {});
    expect(registryInstallProblems(app, repo, ["@tangebricks/sdk"], ["@tangebricks/sdk"])).toEqual([]);
    expect(registryInstallProblems(app, repo, ["@tangebricks/sdk"], ["@tangebricks/sdk", "@tangebricks/core-auth"]).join()).toContain(
      "@tangebricks/core-auth was not installed",
    );
    put("@tangebricks/sdk", { private: false, exports: { ".": "./src/index.ts" } });
    expect(registryInstallProblems(app, repo, ["@tangebricks/sdk"], []).join()).toContain("TypeScript source");
    put("@tangebricks/sdk", { private: false, exports: { ".": "./dist/index.js" } });
    expect(registryInstallProblems(app, repo, [], []).join()).toContain("not on the publish list");
    mkdirSync(join(app, "vendor", "sdk"), { recursive: true });
    expect(registryInstallProblems(app, repo, ["@tangebricks/sdk"], []).join()).toContain("vendor/");
  });

  test("the registry an eject resolved against is named only in package-lock.json, and no .npmrc is written", () => {
    const app = scratch();
    const url = "http://127.0.0.1:4873/";
    mkdirSync(join(app, "src"));
    mkdirSync(join(app, "node_modules"));
    writeFileSync(join(app, "package-lock.json"), JSON.stringify({ resolved: `${url}hono/-/hono-4.13.20.tgz` }));
    writeFileSync(join(app, "node_modules", "x.json"), url);
    writeFileSync(join(app, "src", "index.ts"), "export {};\n");
    expect(registryLeaks(app, url)).toEqual([]);
    writeFileSync(join(app, ".npmrc"), "registry=x\n");
    writeFileSync(join(app, "src", "index.ts"), `// ${url}\n`);
    const leaks = registryLeaks(app, url).join("\n");
    expect(leaks).toContain(".npmrc");
    expect(leaks).toContain("src/index.ts");
  });

  test("every npm and npx child gets a throwaway cache inside the run's work dir; the allowlist is otherwise cleanEnv's", () => {
    const work = scratch();
    const parent = { PATH: "/bin", HOME: "/h", npm_config_cache: "/global/npm-cache", npm_config_registry: "x", CLOUDFLARE_API_TOKEN: "z" };
    const env = npmEnv(work, cleanEnv(parent));
    expect(env.npm_config_cache).toBe(join(work, NPM_CACHE_DIR));
    expect(isInside(env.npm_config_cache!, work)).toBe(true);
    expect({ ...env, npm_config_cache: undefined }).toEqual({ ...cleanEnv(parent), npm_config_cache: undefined });
    // With the registry an eject resolves against: both reach npm, through the environment only.
    const withRegistry = npmEnv(work, registryEnv("http://127.0.0.1:4873/", parent));
    expect(withRegistry).toMatchObject({ npm_config_registry: "http://127.0.0.1:4873/", npm_config_cache: join(work, NPM_CACHE_DIR) });
    expect(withRegistry.CLOUDFLARE_API_TOKEN).toBeUndefined();
    expect(isInside(npmEnv(work).npm_config_cache!, work)).toBe(true);
  });

  test("isInside", () => {
    expect(isInside(resolve("/a/b/c"), resolve("/a/b"))).toBe(true);
    expect(isInside(resolve("/a/b"), resolve("/a/b"))).toBe(true);
    expect(isInside(resolve("/a/bc"), resolve("/a/b"))).toBe(false);
  });
});
