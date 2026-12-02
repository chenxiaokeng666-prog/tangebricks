#!/usr/bin/env node
// The `projectx` command line.
//
//   pnpm projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--no-lockfile] [--date YYYY-MM-DD] [--allow-stub-identity]
//
// <blueprint-file-or-preset> is a blueprint JSON file, a Studio export (the JSON Studio's export gives), or the name of a preset in presets/ (for example
// `reference-ai-saas` for presets/reference-ai-saas.blueprint.json). Relative paths are read from the folder the command
// was started in (pnpm passes it as INIT_CWD), not from the repository root that pnpm runs scripts in.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "@tangebricks/assembler/catalog";
import { toAssemblerBlueprint } from "@tangebricks/blueprint";
import type { BlueprintState } from "@tangebricks/blueprint";
import { planEject } from "./eject.ts";
import { writeEject, writeLockfile } from "./write.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const USAGE = "usage: projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--no-lockfile] [--date YYYY-MM-DD] [--allow-stub-identity]";

export interface EjectArgs {
  input: string;
  out: string;
  force: boolean;
  lockfile: boolean;
  date?: string;
  allowStubIdentity: boolean;
}

/** Parses `eject` arguments; a string is the problem. */
export function parseEjectArgs(argv: string[]): EjectArgs | string {
  let input: string | undefined;
  let out: string | undefined;
  let date: string | undefined;
  let force = false;
  let lockfile = true;
  let allowStubIdentity = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out") out = argv[++i];
    else if (arg === "--date") date = argv[++i];
    else if (arg === "--force") force = true;
    else if (arg === "--no-lockfile") lockfile = false;
    else if (arg === "--allow-stub-identity") allowStubIdentity = true;
    else if (arg.startsWith("--")) return `unknown option ${arg}`;
    else if (input === undefined) input = arg;
    else return `unexpected argument ${arg}`;
  }
  if (!input) return "name a blueprint file or preset";
  if (!out) return "--out <dir> is required";
  return { input, out, force, lockfile, allowStubIdentity, ...(date ? { date } : {}) };
}

/** The folder the user started the command in: pnpm runs scripts from the repository root and passes it as INIT_CWD. */
export function userCwd(env: NodeJS.ProcessEnv = process.env): string {
  return env.INIT_CWD && env.INIT_CWD.length > 0 ? env.INIT_CWD : process.cwd();
}

/** The blueprint file an input names: the path (relative to the user's folder), or presets/<name>.blueprint.json. */
export function blueprintPath(input: string, root: string = repoRoot, cwd: string = userCwd()): string | undefined {
  const asPath = resolve(cwd, input);
  if (existsSync(asPath)) return asPath;
  const preset = join(root, "presets", `${input}.blueprint.json`);
  return existsSync(preset) ? preset : undefined;
}

/**
 * The blueprint an input file holds. A Studio export (Studio's Export button, or GET /api/projects/<id>/export: a
 * blueprint state with `exportedRevision`) becomes the blueprint Studio itself assembles and deploys; anything else is
 * passed on as it is (the assembler checks it).
 */
export function blueprintFromInput(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input) || !("exportedRevision" in input)) return input;
  const { exportedRevision: _revision, ...state } = input as Record<string, unknown>;
  return toAssemblerBlueprint(state as unknown as BlueprintState);
}

function runEject(argv: string[]): number {
  const args = parseEjectArgs(argv);
  if (typeof args === "string") {
    console.error(`projectx eject: ${args}\n${USAGE}`);
    return 2;
  }
  const path = blueprintPath(args.input);
  if (!path) {
    console.error(`projectx eject: "${args.input}" is neither a blueprint file nor a preset in presets/`);
    return 2;
  }
  let blueprint: unknown;
  try {
    blueprint = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`projectx eject: ${path} is not valid JSON (${(error as Error).message})`);
    return 1;
  }
  try {
    blueprint = blueprintFromInput(blueprint);
  } catch (error) {
    console.error(`projectx eject: ${path} is not a valid Studio export (${(error as Error).message})`);
    return 1;
  }
  const plan = planEject({
    blueprint,
    catalog,
    repoRoot,
    date: args.date ?? new Date().toISOString().slice(0, 10),
    allowStubIdentity: args.allowStubIdentity,
    lockfile: args.lockfile,
  });
  if (!plan.ok) {
    console.error(`projectx eject: refused\n  ${plan.errors.join("\n  ")}`);
    return 1;
  }
  const out = resolve(userCwd(), args.out);
  const problems = writeEject(out, plan.files, { force: args.force, repoRoot });
  if (problems.length > 0) {
    console.error(`projectx eject: ${out} failed\n  ${problems.join("\n  ")}`);
    return 1;
  }
  for (const warning of plan.warnings) console.warn(`warning: ${warning}`);
  const lockProblem = args.lockfile ? writeLockfile(out) : "--no-lockfile";
  if (lockProblem && args.lockfile) console.warn(`warning: no package-lock.json: ${lockProblem}`);
  console.log(
    `ejected ${plan.project} to ${out}: ${Object.keys(plan.files).length} files, vendored ${plan.vendored.join(", ")}\n` +
      `next: cd ${out} && ${lockProblem ? "npm install" : "npm ci"} && npx wrangler dev\n` +
      "taking over the database of an app deployed with Tangebricks: set database_id in wrangler.jsonc, then npm run adopt-database -- --remote (README)",
  );
  return 0;
}

export function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command === "eject") return runEject(rest);
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(USAGE);
    return 0;
  }
  console.error(command ? `projectx: unknown command "${command}"\n${USAGE}` : USAGE);
  return 2;
}

/**
 * Whether this module is the command: process.argv[1] names it, directly or (an installed package's bin, story 4.2)
 * through a node_modules/.bin link, so both sides are compared as real paths.
 */
function isCommand(argv1: string | undefined): boolean {
  if (!argv1) return false;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(resolve(argv1)) === real(fileURLToPath(import.meta.url));
}

if (isCommand(process.argv[1])) process.exitCode = main(process.argv.slice(2));
