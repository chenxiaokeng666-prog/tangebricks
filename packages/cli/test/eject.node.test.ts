import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { catalog } from "@poc/assembler/catalog";
import { EJECT_MARKER, WRANGLER_VERSION, checkEjectedFiles, checkEjectedFolder, ejectedHeader, planEject, writeEject } from "../src/index.ts";
import { blueprintPath, main, parseEjectArgs } from "../src/bin.ts";
import { parseLockImporters } from "../src/lockfile.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const reference = JSON.parse(readFileSync(join(repoRoot, "presets", "reference-ai-saas.blueprint.json"), "utf8")) as Record<string, unknown>;
const DATE = "2026-11-30";

const made: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "px-eject-test-"));
  made.push(dir);
  return dir;
};
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const plan = (blueprint: unknown = reference, date = DATE, extra: { allowStubIdentity?: boolean } = {}) =>
  planEject({ blueprint, catalog, repoRoot, date, ...extra });

const okPlan = (blueprint: unknown = reference, date = DATE) => {
  const result = plan(blueprint, date);
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return result;
};

describe("ejecting the reference preset", () => {
  const result = okPlan();
  const files = result.files;
  const pkg = JSON.parse(files["package.json"]!) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };

  test("vendors exactly the first-party packages the app reaches, each from vendor/", () => {
    const vendorDirs = [
      ...new Set(
        Object.keys(files)
          .filter((p) => p.startsWith("vendor/"))
          .map((p) => p.split("/")[1]),
      ),
    ].sort();
    expect(vendorDirs).toEqual(result.vendored.map((name) => name.slice("@poc/".length)));
    // Every brick of the blueprint is vendored, with the SDK it is built on.
    const bricks = (reference.bricks as Array<string | { id: string }>).map((b) => `@poc/${typeof b === "string" ? b : b.id}`);
    for (const brick of bricks) expect(result.vendored).toContain(brick);
    expect(result.vendored).toContain("@poc/sdk");
    // Platform code the app does not import is not copied (the assembler, the deploy tool, the graph runtime).
    for (const name of ["@poc/assembler", "@poc/deploy", "@poc/runtime", "@poc/cli"]) expect(result.vendored).not.toContain(name);
    for (const name of result.vendored) expect(pkg.dependencies[name]).toBe(`file:./vendor/${name.slice("@poc/".length)}`);
  });

  test("copies no tests or fixtures, and keeps each vendored package's licence", () => {
    const vendored = Object.keys(files).filter((p) => p.startsWith("vendor/"));
    expect(vendored.filter((p) => /\/(test|tests|fixtures|client)\//.test(p) || p.endsWith(".test.ts"))).toEqual([]);
    for (const name of result.vendored) {
      const dir = `vendor/${name.slice("@poc/".length)}`;
      expect(files[`${dir}/LICENSE`], dir).toContain("Apache License");
      expect(JSON.parse(files[`${dir}/package.json`]!)).toMatchObject({ name, license: "Apache-2.0", private: true });
    }
    expect(files["LICENSE"]).toContain("Apache License");
  });

  test("no workspace: dependency is left, and third-party packages are pinned to the lockfile's exact versions", () => {
    for (const [path, text] of Object.entries(files)) if (path.endsWith("package.json")) expect(text, path).not.toContain("workspace:");
    const locked = parseLockImporters(readFileSync(join(repoRoot, "pnpm-lock.yaml"), "utf8"));
    const lockedAnywhere = (dep: string) => [...locked.values()].some((deps) => deps.get(dep) === pkg.dependencies[dep]);
    for (const dep of Object.keys(pkg.dependencies).filter((d) => !d.startsWith("@poc/"))) expect(lockedAnywhere(dep), dep).toBe(true);
    expect(pkg.devDependencies).toEqual({ wrangler: WRANGLER_VERSION });
  });

  test('generated headers say "yours to edit"; no "Do not edit" is left outside the migrations', () => {
    const header = ejectedHeader((catalog.catalogVersion ?? "").slice(0, 12), DATE);
    expect(files["src/index.ts"]!.split("\n")[0]).toBe(header);
    expect(files["wrangler.jsonc"]!.split("\n")[0]).toBe(header);
    for (const [path, text] of Object.entries(files)) {
      if (path.startsWith("vendor/") || path.startsWith("migrations/")) continue;
      expect(text, path).not.toContain("Do not edit");
      expect(text, path).not.toMatch(/^\/\/ (Assembled|Emitted) by @poc\/assembler/);
    }
  });

  test("migrations are byte for byte what the assembler wrote (the app checks their sha256)", () => {
    const assembled = okPlan();
    for (const path of Object.keys(files).filter((p) => p.startsWith("migrations/"))) expect(files[path]).toBe(assembled.files[path]);
  });

  test("project.json is kept as a record, marked ejected; README, .gitignore and the secret placeholders are written", () => {
    const lock = JSON.parse(files["project.json"]!) as { ejected?: { from: string; date: string }; bricks: unknown[] };
    expect(lock.ejected).toMatchObject({ from: "Tangebricks", date: DATE });
    expect(lock.bricks.length).toBeGreaterThan(0);
    expect(files["README.md"]).toContain("npx wrangler dev");
    expect(files["README.md"]).toContain("npx wrangler deploy");
    expect(files[".gitignore"]).toContain(".dev.vars");
    expect(files[".dev.vars.example"]).toMatch(/^BETTER_AUTH_SECRET=$/m);
    // Placeholders only: every variable line is empty after the "=".
    for (const line of files[".dev.vars.example"]!.split("\n").filter((l) => l && !l.startsWith("#"))) expect(line).toMatch(/^[A-Z0-9_]+=$/);
    expect(JSON.parse(files[EJECT_MARKER]!)).toMatchObject({ ejectedFrom: "Tangebricks", project: "reference-ai-saas", date: DATE });
  });

  test("assembler-time options are already resolved in the emitted code", () => {
    for (const [path, text] of Object.entries(files)) {
      if (path.startsWith("vendor/") || !path.endsWith(".ts")) continue;
      expect(text, path).not.toMatch(/["']\$(import|setting|capability)["']/);
    }
  });

  test("no file names this repository's location", () => {
    for (const [path, text] of Object.entries(files)) {
      expect(text, path).not.toContain(repoRoot);
      expect(text, path).not.toContain(repoRoot.split("\\").join("/"));
    }
  });

  test("its own self-check passes", () => {
    expect(checkEjectedFiles(files)).toEqual([]);
  });

  test("is deterministic: the same blueprint gives the same files, and only the date lines move with the date", () => {
    expect(okPlan().files).toEqual(files);
    const later = okPlan(reference, "2027-01-02").files;
    expect(Object.keys(later)).toEqual(Object.keys(files));
    const differ = Object.keys(files).filter((p) => later[p] !== files[p]);
    for (const path of differ) expect(later[path]!.split(DATE).join("2027-01-02"), path).toBe(later[path]);
    for (const path of differ) expect(files[path]!.split(DATE).join("2027-01-02"), path).toBe(later[path]);
    expect(differ).toContain("src/index.ts");
  });
});

describe("refusals", () => {
  test("a blueprint with an unknown brick is a clear error", () => {
    const result = plan({ ...reference, bricks: [...(reference.bricks as unknown[]), "no-such-brick"] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("no-such-brick");
  });

  test("the header-trusting stub identity is refused unless asked for", () => {
    const stub = { project: "stub-app", bricks: ["multi-workspace", "credit-wallet"] };
    const refused = plan(stub);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.join("\n")).toContain("--allow-stub-identity");
    const allowed = plan(stub, DATE, { allowStubIdentity: true });
    expect(allowed.ok, allowed.ok ? "" : allowed.errors.join("\n")).toBe(true);
    if (allowed.ok) expect(checkEjectedFiles(allowed.files)).toEqual([]);
  });

  test("a date that is not YYYY-MM-DD is refused", () => {
    expect(plan(reference, "30/11/2026").ok).toBe(false);
  });
});

describe("the self-check catches a folder that is not self-contained", () => {
  const base = okPlan().files;
  const withChange = (path: string, edit: (text: string) => string) => checkEjectedFiles({ ...base, [path]: edit(base[path] ?? "") });

  test.each([
    ["a workspace: dependency", "package.json", (t: string) => t.replace('"file:./vendor/sdk"', '"workspace:*"'), "still"],
    [
      "a file: dependency outside the folder",
      "package.json",
      (t: string) => t.replace('"file:./vendor/sdk"', '"file:../../packages/sdk"'),
      "outside the folder",
    ],
    ["a relative import that climbs out", "src/index.ts", (t: string) => `import "../../packages/sdk/src/index.ts";\n${t}`, "climbs out"],
    ["a first-party import that is not vendored", "src/index.ts", (t: string) => `import "@poc/runtime";\n${t}`, "does not declare"],
    ["an undeclared third-party import", "src/index.ts", (t: string) => `import "left-pad";\n${t}`, "does not declare"],
    ["a range instead of an exact version", "package.json", (t: string) => t.replace('"hono": "4.13.20"', '"hono": "^4.13.20"'), "not one exact version"],
    ["a generated header left behind", "src/index.ts", (t: string) => `// Assembled by @poc/assembler. Do not edit.\n${t}`, "Do not edit"],
  ])("%s", (_label, path, edit, message) => {
    const problems = withChange(path, edit);
    expect(problems.join("\n")).toContain(message);
  });
});

describe("writing the folder", () => {
  const files = okPlan().files;

  test("writes into an empty folder and checks what is on disk", () => {
    const out = join(scratch(), "app");
    expect(writeEject(out, files, { repoRoot })).toEqual([]);
    expect(readdirSync(join(out, "vendor")).length).toBeGreaterThan(1);
    expect(checkEjectedFolder(out)).toEqual([]);
  });

  test("refuses a non-empty folder without --force, and with --force one that eject did not write", () => {
    const out = scratch();
    writeFileSync(join(out, "notes.txt"), "mine");
    expect(writeEject(out, files).join("\n")).toContain("--force");
    expect(writeEject(out, files, { force: true }).join("\n")).toContain(EJECT_MARKER);
    expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("mine");
  });

  test("--force replaces an earlier eject, leaving nothing of it behind", () => {
    const out = join(scratch(), "app");
    expect(writeEject(out, files)).toEqual([]);
    mkdirSync(join(out, "extra"));
    writeFileSync(join(out, "extra", "old.ts"), "export {};\n");
    expect(writeEject(out, files, { force: true })).toEqual([]);
    expect(existsSync(join(out, "extra"))).toBe(false);
  });

  test("never writes to the repository root or a folder above it", () => {
    expect(writeEject(repoRoot, files, { repoRoot, force: true }).join("\n")).toContain("the repository");
    expect(writeEject(resolve(repoRoot, ".."), files, { repoRoot, force: true }).join("\n")).toContain("the repository");
  });
});

describe("the projectx command", () => {
  test("parses eject's arguments", () => {
    expect(parseEjectArgs(["reference-ai-saas", "--out", "x", "--force", "--date", DATE])).toEqual({
      input: "reference-ai-saas",
      out: "x",
      force: true,
      allowStubIdentity: false,
      date: DATE,
    });
    expect(parseEjectArgs(["reference-ai-saas"])).toContain("--out");
    expect(parseEjectArgs(["--out", "x"])).toContain("blueprint");
    expect(parseEjectArgs(["a", "--bogus", "--out", "x"])).toContain("--bogus");
  });

  test("finds a preset by name or a blueprint by path", () => {
    expect(blueprintPath("reference-ai-saas", repoRoot)).toBe(join(repoRoot, "presets", "reference-ai-saas.blueprint.json"));
    expect(blueprintPath(join(repoRoot, "presets", "marketplace.blueprint.json"), repoRoot)).toBe(join(repoRoot, "presets", "marketplace.blueprint.json"));
    expect(blueprintPath("no-such-preset", repoRoot)).toBeUndefined();
  });

  test("ejects end to end and exits 0", () => {
    const out = join(scratch(), "app");
    expect(main(["eject", "reference-ai-saas", "--out", out, "--date", DATE])).toBe(0);
    expect(JSON.parse(readFileSync(join(out, EJECT_MARKER), "utf8"))).toMatchObject({ date: DATE });
    expect(main(["eject", "reference-ai-saas", "--out", out])).toBe(1);
    expect(main(["nope"])).toBe(2);
  });
});

describe("the cli knows no brick", () => {
  const sourceDir = join(repoRoot, "packages", "cli", "src");
  const sources = readdirSync(sourceDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ file: f, text: readFileSync(join(sourceDir, f), "utf8") }));
  const names = new Set<string>();
  for (const { manifest } of Object.values(catalog.bricks)) {
    names.add(manifest.id);
    names.add(manifest.worker.package);
    for (const route of manifest.worker.routes) names.add(route.factory);
  }

  test("no brick id, package or route factory appears in the cli's source", () => {
    expect(names.size).toBeGreaterThan(10);
    const found = sources.flatMap(({ file, text }) => [...names].filter((name) => text.includes(name)).map((name) => `${file}: ${name}`));
    expect(found).toEqual([]);
  });
});

describe("reading the lockfile", () => {
  test("takes each importer's resolved exact versions and drops peer suffixes and links", () => {
    const text = [
      "lockfileVersion: '9.0'",
      "",
      "importers:",
      "",
      "  bricks/a:",
      "    dependencies:",
      "      '@poc/sdk':",
      "        specifier: workspace:*",
      "        version: link:../../packages/sdk",
      "      better-auth:",
      "        specifier: 1.7.27",
      "        version: 1.7.27(react@19.3.1)",
      "    devDependencies:",
      "      vitest:",
      "        specifier: 5.1.1",
      "        version: 5.1.1",
      "",
      "packages:",
      "",
      "  hono@4.13.20:",
      "    resolution: {integrity: sha512-x}",
    ].join("\n");
    const lock = parseLockImporters(text);
    expect([...lock.keys()]).toEqual(["bricks/a"]);
    expect(Object.fromEntries(lock.get("bricks/a")!)).toEqual({ "better-auth": "1.7.27", vitest: "5.1.1" });
  });
});
