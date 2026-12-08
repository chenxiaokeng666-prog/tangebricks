#!/usr/bin/env node
/**
 * scripts/npm-trust.ts (`pnpm npm:trust`, story 4.5): sets up npm trusted publishing for every package on the publish
 * list, so later tags publish from the release workflow with no token at all. npm sets it up per package, and only on a
 * package that already exists: run it after the first (bootstrap-token) publish.
 *
 * By default it only prints the commands. With `--apply` it runs, for each package, 2 seconds apart:
 *
 *   npm trust github <package> --file release.yml --repo tangebricks/tangebricks --env npm-publish --allow-publish -y
 *
 * then reads each back with `npm trust list <package>`, which must name the repository and the workflow. It needs npm >=
 * 11.15.0 and the owner logged in to npm (`npm login`, with 2FA); it never takes a token, and NODE_AUTH_TOKEN, NPM_TOKEN
 * and npm_config_* are removed from npm's environment so the owner's own login is what is used.
 *
 * Usage:
 *   pnpm npm:trust             print the commands
 *   pnpm npm:trust -- --apply  run them, then verify each
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { atLeast } from "./lib/npm-publish.ts";
import { publishList } from "./lib/publish-list.ts";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

export const TRUST_REPO = "tangebricks/tangebricks";
export const TRUST_WORKFLOW = "release.yml";
export const TRUST_ENVIRONMENT = "npm-publish";
export const MIN_NPM_FOR_TRUST = "11.15.0";
/** The pause between two packages' trust commands. */
export const TRUST_PAUSE_MS = 2_000;

/** The `npm trust github` arguments for one package. */
export function trustArgs(name: string): string[] {
  return ["trust", "github", name, "--file", TRUST_WORKFLOW, "--repo", TRUST_REPO, "--env", TRUST_ENVIRONMENT, "--allow-publish", "-y"];
}

/** Whether `npm trust list` output names this repository and workflow. */
export function trustListed(output: string): boolean {
  return output.includes(TRUST_REPO) && output.includes(TRUST_WORKFLOW);
}

/** npm's environment: this process's, without any npm token or npm/pnpm setting, so npm uses the owner's own login. */
export function trustEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const k = key.toLowerCase();
    if (
      k === "node_auth_token" ||
      k === "npm_token" ||
      k.startsWith("npm_config_") ||
      k.startsWith("npm_package_") ||
      k.startsWith("npm_lifecycle_") ||
      k.startsWith("pnpm")
    )
      continue;
    out[key] = value;
  }
  return out;
}

export type NpmRunner = (args: string[]) => { status: number | null; out: string };

export interface TrustOptions {
  packages: readonly string[];
  apply: boolean;
  npm: NpmRunner;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export interface TrustResult {
  commands: string[];
  trusted: string[];
  failed: Array<{ name: string; why: string }>;
}

/** Prints the trust commands, or (apply) runs them 2 s apart and verifies each with `npm trust list`. */
export async function setUpTrust(options: TrustOptions): Promise<TrustResult> {
  const commands = options.packages.map((name) => `npm ${trustArgs(name).join(" ")}`);
  const result: TrustResult = { commands, trusted: [], failed: [] };
  if (!options.apply) {
    for (const c of commands) options.log(c);
    options.log(`dry run: ${commands.length} commands printed, nothing run; run them with --apply (npm >= ${MIN_NPM_FOR_TRUST}, logged in with 2FA)`);
    return result;
  }
  const version = options.npm(["--version"]).out.trim().split(/\s+/).at(-1) ?? "";
  if (!/^\d+\.\d+\.\d+/.test(version) || !atLeast(version, MIN_NPM_FOR_TRUST))
    throw new Error(`npm ${version || "(unknown)"} cannot set up trusted publishing: it needs npm >= ${MIN_NPM_FOR_TRUST} (npm i -g npm@latest)`);
  const who = options.npm(["whoami"]);
  if (who.status !== 0) throw new Error("npm is not logged in: run npm login (the owner's account, with 2FA) first; this never takes a token");
  for (const [i, name] of options.packages.entries()) {
    if (i > 0) await options.sleep(TRUST_PAUSE_MS);
    options.log(commands[i]!);
    const run = options.npm(trustArgs(name));
    if (run.status !== 0) result.failed.push({ name, why: `npm trust github exited ${run.status}: ${run.out.trim().slice(-400)}` });
  }
  for (const name of options.packages) {
    if (result.failed.some((f) => f.name === name)) continue;
    const listed = options.npm(["trust", "list", name]);
    if (listed.status === 0 && trustListed(listed.out)) result.trusted.push(name);
    else result.failed.push({ name, why: `npm trust list does not show ${TRUST_REPO} ${TRUST_WORKFLOW}: ${listed.out.trim().slice(-400)}` });
  }
  return result;
}

export async function main(argv: string[]): Promise<number> {
  const env = trustEnv(process.env);
  const npm: NpmRunner = (args) => {
    const result =
      process.platform === "win32"
        ? spawnSync(["npm", ...args].join(" "), { cwd: repoRoot, env, encoding: "utf8", shell: true, stdio: ["inherit", "pipe", "pipe"] })
        : spawnSync("npm", args, { cwd: repoRoot, env, encoding: "utf8", stdio: ["inherit", "pipe", "pipe"] });
    const out = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`;
    if (out.trim()) console.log(out.trim());
    return { status: result.status, out };
  };
  try {
    const result = await setUpTrust({
      packages: publishList(repoRoot).map((p) => p.name),
      apply: argv.includes("--apply"),
      npm,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => console.log(line),
    });
    if (!argv.includes("--apply")) return 0;
    console.log(`trusted publishing set up and verified for ${result.trusted.length} of ${result.commands.length} packages`);
    if (result.failed.length === 0) return 0;
    for (const f of result.failed) console.error(`${f.name}: ${f.why}`);
    console.error("fix the cause, then set up the packages above (or run pnpm npm:trust -- --apply again)");
    return 1;
  } catch (error) {
    console.error(`npm:trust refused: ${(error as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
