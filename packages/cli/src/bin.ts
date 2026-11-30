#!/usr/bin/env node
// The `projectx` command line.
//
//   pnpm projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--date YYYY-MM-DD] [--allow-stub-identity]
//
// <blueprint-file-or-preset> is a blueprint JSON file, or the name of a preset in presets/ (for example
// `reference-ai-saas` for presets/reference-ai-saas.blueprint.json).
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "@poc/assembler/catalog";
import { planEject, writeEject } from "./eject.ts";

const repoRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const USAGE = "usage: projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--date YYYY-MM-DD] [--allow-stub-identity]";

export interface EjectArgs {
  input: string;
  out: string;
  force: boolean;
  date?: string;
  allowStubIdentity: boolean;
}

/** Parses `eject` arguments; a string is the problem. */
export function parseEjectArgs(argv: string[]): EjectArgs | string {
  let input: string | undefined;
  let out: string | undefined;
  let date: string | undefined;
  let force = false;
  let allowStubIdentity = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out") out = argv[++i];
    else if (arg === "--date") date = argv[++i];
    else if (arg === "--force") force = true;
    else if (arg === "--allow-stub-identity") allowStubIdentity = true;
    else if (arg.startsWith("--")) return `unknown option ${arg}`;
    else if (input === undefined) input = arg;
    else return `unexpected argument ${arg}`;
  }
  if (!input) return "name a blueprint file or preset";
  if (!out) return "--out <dir> is required";
  return { input, out, force, allowStubIdentity, ...(date ? { date } : {}) };
}

/** The blueprint file an input names: the path itself, or presets/<name>.blueprint.json. */
export function blueprintPath(input: string, root: string = repoRoot): string | undefined {
  if (existsSync(input)) return resolve(input);
  const preset = join(root, "presets", `${input}.blueprint.json`);
  return existsSync(preset) ? preset : undefined;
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
  const plan = planEject({
    blueprint,
    catalog,
    repoRoot,
    date: args.date ?? new Date().toISOString().slice(0, 10),
    allowStubIdentity: args.allowStubIdentity,
  });
  if (!plan.ok) {
    console.error(`projectx eject: refused\n  ${plan.errors.join("\n  ")}`);
    return 1;
  }
  const problems = writeEject(args.out, plan.files, { force: args.force, repoRoot });
  if (problems.length > 0) {
    console.error(`projectx eject: ${resolve(args.out)} failed\n  ${problems.join("\n  ")}`);
    return 1;
  }
  for (const warning of plan.warnings) console.warn(`warning: ${warning}`);
  console.log(
    `ejected ${plan.project} to ${resolve(args.out)}: ${Object.keys(plan.files).length} files, vendored ${plan.vendored.join(", ")}\n` +
      `next: cd ${resolve(args.out)} && npm install && npx wrangler dev`,
  );
  return 0;
}

export function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command === "eject") return runEject(rest);
  console.error(command ? `projectx: unknown command "${command}"\n${USAGE}` : USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
