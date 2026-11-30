#!/usr/bin/env node
/**
 * scripts/eject-build-check.ts (`pnpm eject:check`, story 6.5)
 *
 * Proves an ejected app stands on its own. It ejects the reference preset (presets/reference-ai-saas) to a new folder
 * outside this repository, writes its package-lock.json, installs it with `npm ci` (public packages only), type-checks it
 * (`npm run typecheck`, which must pass), builds it with `npx wrangler deploy --dry-run --outdir dist`, applies its migrations to a local D1
 * with `npx wrangler d1 migrations apply --local`, and runs the built Worker on that database (the folder's own Miniflare)
 * to check that GET /readyz answers ready. Nothing is deployed. Fails unless:
 * - eject's own self-check passes on the written folder (no `workspace:`, no path out of the folder, every @tangebricks/* from vendor/);
 * - after the install, every installed @tangebricks/* package, at any depth of node_modules, is the folder's own vendor/ copy, and
 *   no installed package resolves into this repository;
 * - wrangler's build reads nothing outside the folder and no @tangebricks/* source from outside vendor/ (its metafile says);
 * - /readyz answers 200 with every check ok once wrangler has applied the migrations.
 *
 * Usage:
 *   node scripts/eject-build-check.ts [--out <empty folder outside the repo>] [--keep]
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { catalog } from "../packages/assembler/catalog.generated.ts";
import { checkEjectedFolder, forbiddenPaths, planEject, runNpm, writeEject, writeLockfile } from "../packages/cli/src/index.ts";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PRESET = "reference-ai-saas";

/** Whether `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Problems with wrangler's metafile: an input outside the folder, or a first-party source not read from vendor/. */
export function metafileProblems(meta: { inputs?: Record<string, unknown> }, folder: string): string[] {
  const problems: string[] = [];
  for (const input of Object.keys(meta.inputs ?? {})) {
    const abs = resolve(folder, input);
    if (!isInside(abs, folder)) problems.push(`the build read ${input}, outside the ejected folder`);
    else if (/(^|\/)node_modules\/@tangebricks\//.test(input)) problems.push(`the build read ${input}, not a vendor/ source`);
  }
  return problems;
}

/** Every package folder under a node_modules folder, at any depth (scoped ones as `@scope/name`), as absolute paths. */
function installedPackages(modules: string): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [];
  const visit = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(".")) continue;
      const full = join(dir, entry);
      if (entry.startsWith("@") && lstatSync(full).isDirectory()) {
        for (const inner of readdirSync(full)) {
          out.push({ name: `${entry}/${inner}`, path: join(full, inner) });
          if (!lstatSync(join(full, inner)).isSymbolicLink()) visit(join(full, inner, "node_modules"));
        }
      } else {
        out.push({ name: entry, path: full });
        if (!lstatSync(full).isSymbolicLink()) visit(join(full, "node_modules"));
      }
    }
  };
  visit(modules);
  return out;
}

/** Problems with what npm installed: a @tangebricks/* package (at any depth) that is not the folder's vendor/ copy, or any package resolving into the repo. */
export function installProblems(folder: string, repo: string): string[] {
  const problems: string[] = [];
  const modules = join(folder, "node_modules");
  if (!existsSync(modules)) return ["npm left no node_modules"];
  const vendor = realpathSync(join(folder, "vendor"));
  const roots = [modules, ...(existsSync(vendor) ? readdirSync(vendor).map((p) => join(vendor, p, "node_modules")) : [])];
  for (const { name, path } of roots.flatMap(installedPackages)) {
    const real = realpathSync(path);
    const shown = relative(folder, path).split("\\").join("/");
    if (isInside(real, repo)) problems.push(`${shown} resolves into the repository (${real})`);
    if (name.startsWith("@tangebricks/") && !isInside(real, vendor)) problems.push(`${shown} is not from vendor/ (${real})`);
  }
  return problems;
}

/** The Worker's compatibility settings and its D1 database, read from the ejected wrangler.jsonc. */
function wranglerSettings(folder: string): { date: string; flags: string[]; database: string; databaseId: string } {
  const text = readFileSync(join(folder, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  const config = JSON.parse(text) as {
    compatibility_date: string;
    compatibility_flags?: string[];
    d1_databases?: Array<{ database_name: string; database_id: string }>;
  };
  const db = config.d1_databases?.[0];
  if (!db) throw new Error("wrangler.jsonc declares no D1 database");
  return { date: config.compatibility_date, flags: config.compatibility_flags ?? [], database: db.database_name, databaseId: db.database_id };
}

/** Runs the built Worker on the local D1 that wrangler migrated, with the folder's own Miniflare, and reads GET /readyz. */
async function readyz(folder: string): Promise<{ status: number; body: unknown }> {
  const settings = wranglerSettings(folder);
  const require = createRequire(join(folder, "package.json"));
  const { Miniflare, convertV4MiniflareOptions } = (await import(pathToFileURL(require.resolve("miniflare")).href)) as typeof import("miniflare");
  // The same layout wrangler gives Miniflare locally: the database keyed by its id, stored under .wrangler/state/v3.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      // Relative to the app, not to wherever this script runs (a root path with spaces breaks workerd's startup).
      rootPath: folder,
      modules: true,
      scriptPath: join(folder, "dist", "index.js"),
      compatibilityDate: settings.date,
      compatibilityFlags: settings.flags,
      d1Databases: { DB: settings.databaseId },
      resourcePersistencePath: join(folder, ".wrangler", "state", "v3"),
    } as never),
  );
  try {
    const res = await mf.dispatchFetch("http://localhost/readyz");
    return { status: res.status, body: await res.json() };
  } finally {
    await mf.dispose();
  }
}

function run(command: "npm" | "npx", args: string[], cwd: string): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  const { status, error } = runNpm(command, args, cwd);
  if (error || status !== 0) throw new Error(`${command} ${args.join(" ")} ${error ? `could not run (${error.message})` : `exited ${status}`}`);
}

function fail(problems: string[], what: string): void {
  if (problems.length === 0) return;
  throw new Error(`${what}:\n  ${problems.join("\n  ")}`);
}

export async function main(argv: string[]): Promise<number> {
  const keep = argv.includes("--keep");
  const outArg = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : undefined;
  const folder = resolve(outArg ?? join(mkdtempSync(join(tmpdir(), "px-eject-")), PRESET));
  try {
    if (isInside(folder, repoRoot) || isInside(repoRoot, folder)) throw new Error(`${folder} must be outside the repository (${repoRoot})`);
    const blueprint = JSON.parse(readFileSync(join(repoRoot, "presets", `${PRESET}.blueprint.json`), "utf8")) as unknown;
    const plan = planEject({ blueprint, catalog, repoRoot, date: new Date().toISOString().slice(0, 10) });
    if (!plan.ok) throw new Error(`eject refused:\n  ${plan.errors.join("\n  ")}`);
    fail(writeEject(folder, plan.files, { repoRoot }), "eject's self-check");
    console.log(`ejected ${plan.project} to ${folder}; vendored ${plan.vendored.join(", ")}`);

    const lockProblem = writeLockfile(folder, "inherit");
    if (lockProblem) throw new Error(lockProblem);
    run("npm", ["ci", "--no-audit", "--no-fund"], folder);
    fail(installProblems(folder, repoRoot), "the install");
    run("npm", ["run", "typecheck"], folder);
    run("npx", ["--no-install", "wrangler", "deploy", "--dry-run", "--outdir", "dist", "--metafile", "dist/meta.json"], folder);

    const bundle = join(folder, "dist", "index.js");
    if (!existsSync(bundle)) throw new Error("wrangler wrote no dist/index.js");
    fail(metafileProblems(JSON.parse(readFileSync(join(folder, "dist", "meta.json"), "utf8")) as { inputs?: Record<string, unknown> }, folder), "the build");
    fail(checkEjectedFolder(folder, { forbiddenPaths: forbiddenPaths(repoRoot) }), "the folder after install and build");

    const before = await readyz(folder);
    if (before.status !== 503) throw new Error(`/readyz before any migration answered ${before.status}, not 503: ${JSON.stringify(before.body)}`);
    run("npx", ["--no-install", "wrangler", "d1", "migrations", "apply", wranglerSettings(folder).database, "--local"], folder);
    const after = await readyz(folder);
    const checks = (after.body as { ok?: boolean; checks?: Record<string, string> }) ?? {};
    if (after.status !== 200 || checks.ok !== true)
      throw new Error(`/readyz after wrangler's migrations answered ${after.status}: ${JSON.stringify(after.body)}`);
    console.log(`/readyz: 503 before the migrations, 200 after them (${JSON.stringify(checks.checks)})`);

    const code = readFileSync(bundle);
    console.log(
      `eject check passed: ${plan.project} installed (npm ci) and built outside the repository with public packages only, type-checked, and ready on a local D1 migrated by wrangler; dist/index.js ${(code.length / 1024).toFixed(1)} KiB (gzip ${(gzipSync(code).length / 1024).toFixed(1)} KiB)`,
    );
    return 0;
  } catch (error) {
    console.error(`eject check failed: ${(error as Error).message}`);
    return 1;
  } finally {
    if (keep) console.log(`kept ${folder}`);
    else if (!outArg) rmSync(resolve(folder, ".."), { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
