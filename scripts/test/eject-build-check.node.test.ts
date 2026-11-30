import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cleanEnv } from "../../packages/cli/src/index.ts";
import { installProblems, isInside, metafileProblems } from "../eject-build-check.ts";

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

  test("isInside", () => {
    expect(isInside(resolve("/a/b/c"), resolve("/a/b"))).toBe(true);
    expect(isInside(resolve("/a/b"), resolve("/a/b"))).toBe(true);
    expect(isInside(resolve("/a/bc"), resolve("/a/b"))).toBe(false);
  });
});
