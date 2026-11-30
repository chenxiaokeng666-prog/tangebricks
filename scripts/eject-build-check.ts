#!/usr/bin/env node
/**
 * scripts/eject-build-check.ts (`pnpm eject:check`, story 6.5)
 *
 * Proves an ejected app stands on its own. It ejects the reference preset (presets/reference-ai-saas) to a new folder
 * outside this repository, installs it with plain `npm install` (public packages only), and builds it with
 * `npx wrangler deploy --dry-run --outdir dist`. Nothing is deployed. Fails unless:
 * - eject's own self-check passes on the written folder (no `workspace:`, no path out of the folder, every @poc/* from vendor/);
 * - after the install, every installed @poc/* package is the folder's own vendor/ copy, and no installed package resolves
 *   into this repository;
 * - wrangler's build reads nothing outside the folder and no @poc/* source from outside vendor/ (its metafile says).
 *
 * Usage:
 *   node scripts/eject-build-check.ts [--out <empty folder outside the repo>] [--keep]
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { catalog } from "../packages/assembler/catalog.generated.ts";
import { checkEjectedFolder, planEject, writeEject } from "../packages/cli/src/index.ts";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PRESET = "reference-ai-saas";

/** Whether `path` is `folder` or inside it (case-insensitive on Windows). */
export function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The environment for npm and wrangler: no pnpm or npm settings inherited from the repo's script runner, no Cloudflare credentials, no telemetry. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const k = key.toLowerCase();
    if (k.startsWith("npm_") || k.startsWith("pnpm") || k.startsWith("cloudflare_") || k === "init_cwd") continue;
    out[key] = value;
  }
  out.WRANGLER_SEND_METRICS = "false";
  out.CI = env.CI ?? "1";
  return out;
}

/** Problems with wrangler's metafile: an input outside the folder, or a first-party source not read from vendor/. */
export function metafileProblems(meta: { inputs?: Record<string, unknown> }, folder: string): string[] {
  const problems: string[] = [];
  for (const input of Object.keys(meta.inputs ?? {})) {
    const abs = resolve(folder, input);
    if (!isInside(abs, folder)) problems.push(`the build read ${input}, outside the ejected folder`);
    else if (/(^|\/)node_modules\/@poc\//.test(input)) problems.push(`the build read ${input}, not a vendor/ source`);
  }
  return problems;
}

/** Problems with what npm installed: a @poc/* package that is not the folder's vendor/ copy, or any package resolving into the repo. */
export function installProblems(folder: string, repo: string): string[] {
  const problems: string[] = [];
  const modules = join(folder, "node_modules");
  if (!existsSync(modules)) return ["npm install left no node_modules"];
  const vendor = realpathSync(join(folder, "vendor"));
  const entries = readdirSync(modules).flatMap((name) =>
    name.startsWith("@") && lstatSync(join(modules, name)).isDirectory() ? readdirSync(join(modules, name)).map((n) => `${name}/${n}`) : [name],
  );
  for (const name of entries) {
    const real = realpathSync(join(modules, name));
    if (isInside(real, repo)) problems.push(`node_modules/${name} resolves into the repository (${real})`);
    if (name.startsWith("@poc/") && !isInside(real, vendor)) problems.push(`node_modules/${name} is not from vendor/ (${real})`);
  }
  return problems;
}

function run(command: string, args: string[], cwd: string): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  // On Windows npm and npx are .cmd files, which only a shell runs; the arguments are fixed words with no spaces or quotes.
  const result =
    process.platform === "win32"
      ? spawnSync([command, ...args].join(" "), { cwd, env: cleanEnv(process.env), stdio: "inherit", shell: true })
      : spawnSync(command, args, { cwd, env: cleanEnv(process.env), stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status ?? result.signal}`);
}

function fail(problems: string[], what: string): void {
  if (problems.length === 0) return;
  throw new Error(`${what}:\n  ${problems.join("\n  ")}`);
}

export function main(argv: string[]): number {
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

    run("npm", ["install", "--no-audit", "--no-fund"], folder);
    fail(installProblems(folder, repoRoot), "the install");
    run("npx", ["--no-install", "wrangler", "deploy", "--dry-run", "--outdir", "dist", "--metafile", "dist/meta.json"], folder);

    const bundle = join(folder, "dist", "index.js");
    if (!existsSync(bundle)) throw new Error("wrangler wrote no dist/index.js");
    fail(metafileProblems(JSON.parse(readFileSync(join(folder, "dist", "meta.json"), "utf8")) as { inputs?: Record<string, unknown> }, folder), "the build");
    fail(checkEjectedFolder(folder), "the folder after install and build");
    const code = readFileSync(bundle);
    console.log(
      `eject check passed: ${plan.project} built outside the repository with public packages only; dist/index.js ${(code.length / 1024).toFixed(1)} KiB (gzip ${(gzipSync(code).length / 1024).toFixed(1)} KiB)`,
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
