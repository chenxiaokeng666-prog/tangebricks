#!/usr/bin/env node
/**
 * scripts/create-check.ts (`pnpm create:check`, story 4.4)
 *
 * Proves `npm create @tangebricks` works from a registry, outside this repository. Nothing is deployed and nothing is
 * published to the real npm registry.
 *
 * 1. Every package on the publish list (now with @tangebricks/create) is packed, checked and published to a local
 *    Verdaccio (registry-check.ts's `publishLocally`; create's prepack bakes its templates from `projectx eject`). The
 *    create tarball holds only dist/, README, LICENSE, NOTICE, CHANGELOG and package.json, and every @tangebricks
 *    version a template names is the published one.
 * 2. In a folder outside the repository, with the local registry and a throwaway npm cache in the environment only (no
 *    .npmrc) and no terminal, for each offered preset: `npm create @tangebricks@latest <dir>` (the default
 *    reference-ai-saas, then `-- --preset b2b-workspace-app`). The app is written and installed (npm install ran), the
 *    printed steps name `npm run dev` and `npm run deploy`, it is named after its folder, every @tangebricks package is
 *    a built registry copy (no vendor/, nothing from the repository), no file but package-lock.json names the registry,
 *    `npm run typecheck` and `npm run build` pass (every bundled @tangebricks file from node_modules/<name>/dist/), and
 *    `npm run dev` (local migrations, then wrangler dev) answers GET /readyz 200 and serves the landing page. All of
 *    step 2 runs with no Cloudflare login (empty home and wrangler config, no CLOUDFLARE_* or WRANGLER_*), as on CI.
 * 3. `npm create` into the now non-empty default folder exits 1 and changes nothing.
 *
 * Usage: node scripts/create-check.ts [--keep]
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registryEnv, runNpm } from "../packages/cli/src/index.ts";
import { registryInstallProblems, registryLeaks } from "./eject-build-check.ts";
import {
  CREATE_PACKAGE,
  createTarballProblems,
  createdAppProblems,
  stepsProblems,
  templateVersionProblems,
  waitFor200,
  withoutCloudflareLogin,
} from "./lib/create-check.ts";
import type { TemplateList } from "./lib/create-check.ts";
import { isInside, metafileProblems, readTarball } from "./lib/registry-tracer.ts";
import { NPM_CACHE_DIR, npmEnv, publishLocally } from "./registry-check.ts";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** The apps created, each with the arguments after `npm create @tangebricks@latest`. */
const CASES = [
  { dir: "my-app", preset: "reference-ai-saas", args: [] as string[] },
  { dir: "b2b-app", preset: "b2b-workspace-app", args: ["--", "--preset", "b2b-workspace-app"] },
];

function fail(problems: string[], what: string): void {
  if (problems.length === 0) return;
  throw new Error(`${what}:\n  ${problems.join("\n  ")}`);
}

function run(command: "npm" | "npx", args: string[], cwd: string, env: NodeJS.ProcessEnv): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  const { status, error } = runNpm(command, args, cwd, "inherit", env);
  if (error || status !== 0) throw new Error(`${command} ${args.join(" ")} ${error ? `could not run (${error.message})` : `exited ${status}`}`);
}

/** `npm create @tangebricks@latest ...` in `cwd`, with no terminal; its status and output (shown too). */
export function npmCreate(cwd: string, args: string[], env: NodeJS.ProcessEnv): { status: number | null; out: string } {
  const all = ["create", "@tangebricks@latest", ...args];
  console.log(`$ npm ${all.join(" ")}`);
  const options = { cwd, env, encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] };
  const result = process.platform === "win32" ? spawnSync(`npm ${all.join(" ")}`, { ...options, shell: true }) : spawnSync("npm", all, options);
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? result.error.message : ""}`;
  console.log(out.trim());
  return { status: result.status, out };
}

async function freePort(): Promise<number> {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

/** Stops a process and everything it started (npm -> shell -> wrangler -> workerd). */
async function stopTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((done) => child.once("exit", () => done()));
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
}

/** `npm run dev` on a free port: GET /readyz must answer 200 and GET / the landing page, then it is stopped. */
async function devCheck(folder: string, env: NodeJS.ProcessEnv): Promise<string> {
  const port = await freePort();
  const args = ["run", "dev", "--", "--port", String(port), "--ip", "127.0.0.1"];
  console.log(`$ npm ${args.join(" ")}`);
  const child =
    process.platform === "win32"
      ? spawn(`npm ${args.join(" ")}`, { cwd: folder, env, shell: true, stdio: ["ignore", "pipe", "pipe"] })
      : spawn("npm", args, { cwd: folder, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (c: Buffer) => (out += c.toString("utf8")));
  child.stderr!.on("data", (c: Buffer) => (out += c.toString("utf8")));
  const base = `http://127.0.0.1:${port}`;
  try {
    const ready = await waitFor200(`${base}/readyz`, {
      fetch: (url) => fetch(url, { signal: AbortSignal.timeout(10_000) }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      timeoutMs: 240_000,
      intervalMs: 2_000,
      alive: () => child.exitCode === null,
    });
    if (ready !== 200)
      throw new Error(
        `npm run dev: GET /readyz answered ${ready}, not 200${child.exitCode !== null ? ` (it exited ${child.exitCode})` : ""}:\n${out.slice(-3000)}`,
      );
    const body = (await (await fetch(`${base}/readyz`)).json()) as { ok?: boolean };
    if (body.ok !== true) throw new Error(`npm run dev: /readyz is not ok: ${JSON.stringify(body)}`);
    // A preset with static assets (public/: reference-ai-saas) serves its landing page; one without has none.
    const hasLanding = existsSync(join(folder, "public", "index.html"));
    if (hasLanding) {
      const landing = await fetch(`${base}/`);
      const html = await landing.text();
      if (landing.status !== 200 || !/<html/i.test(html)) throw new Error(`npm run dev: GET / answered ${landing.status}, not the landing page`);
    }
    if (!out.includes("Migrations to be applied") && !out.includes("No migrations to apply") && !/applied|✅/i.test(out))
      throw new Error(`npm run dev did not apply the local migrations first:\n${out.slice(-2000)}`);
    return `npm run dev: local migrations applied, GET /readyz 200${hasLanding ? " and GET / the landing page" : ""} on port ${port}`;
  } finally {
    await stopTree(child);
  }
}

export async function main(argv: string[]): Promise<number> {
  const keep = argv.includes("--keep");
  const work = realpathSync(mkdtempSync(join(tmpdir(), "px-create-")));
  const passed: string[] = [];
  try {
    if (isInside(work, repoRoot) || isInside(repoRoot, work)) throw new Error(`${work} must be outside the repository (${repoRoot})`);
    // 1. The publish list, with @tangebricks/create, on a local registry.
    const { registry, packages } = await publishLocally(join(work, "registry-work"), repoRoot);
    try {
      const create = packages.find((p) => p.name === CREATE_PACKAGE);
      if (!create) throw new Error(`${CREATE_PACKAGE} is not on the publish list`);
      const tarball = readTarball(readFileSync(create.tarball));
      fail(createTarballProblems(tarball), "the create tarball");
      const published = Object.fromEntries(packages.map((p) => [p.name, p.version]));
      const templates = JSON.parse(readFileSync(join(create.stage, "dist", "templates", "presets.json"), "utf8")) as TemplateList;
      fail(templateVersionProblems(templates, published), "the templates' versions");
      fail(
        CASES.filter((c) => !templates.presets.some((p) => p.name === c.preset)).map((c) => `${c.preset} is not offered`),
        "the offered presets",
      );
      passed.push(
        `${CREATE_PACKAGE}@${create.version}: ${tarball.size} files, dist/ and the papers only; ${templates.presets.length} templates on the published versions`,
      );

      // 2. npm create, outside the repository, with the registry in the environment only, no terminal and no Cloudflare
      //    login (an empty home and wrangler config, no CLOUDFLARE_*), as on a CI runner.
      const home = join(work, "home");
      mkdirSync(home, { recursive: true });
      const env = withoutCloudflareLogin({ ...npmEnv(work, registryEnv(registry.url)), npm_config_yes: "true" }, home);
      const apps = join(work, "apps");
      mkdirSync(apps, { recursive: true });
      for (const c of CASES) {
        const created = npmCreate(apps, [c.dir, ...c.args], env);
        if (created.status !== 0) throw new Error(`npm create @tangebricks@latest ${c.dir} exited ${created.status}`);
        fail(stepsProblems(created.out), `npm create ${c.dir}`);
        const folder = join(apps, c.dir);
        if (!existsSync(join(folder, "node_modules")) || !existsSync(join(folder, "package-lock.json")))
          throw new Error(`npm create ${c.dir} did not run npm install`);
        const preset = templates.presets.find((p) => p.name === c.preset)!;
        const direct = Object.keys(preset.packages);
        fail(createdAppProblems(folder, { name: c.dir, published, generatedSecrets: preset.generatedSecrets }), `the app npm create wrote (${c.dir})`);
        fail(
          registryInstallProblems(
            folder,
            repoRoot,
            packages.map((p) => p.name),
            direct,
          ),
          `the install (${c.dir})`,
        );
        fail(registryLeaks(folder, registry.url), `the registry address is only for installing (${c.dir})`);
        run("npm", ["run", "typecheck"], folder, env);
        run("npm", ["run", "build", "--", "--metafile", "dist/meta.json"], folder, env);
        const meta = JSON.parse(readFileSync(join(folder, "dist", "meta.json"), "utf8")) as { inputs?: Record<string, unknown> };
        fail(metafileProblems(meta, folder, repoRoot, direct), `the build (${c.dir})`);
        const dev = await devCheck(folder, env);
        passed.push(
          `${c.dir} (${c.preset}): written and installed by npm create, ${direct.length} @tangebricks packages from the registry, type-checked, built; ${dev}`,
        );
      }

      // 3. A folder that is not empty is refused, and nothing in it changes.
      const before = readFileSync(join(apps, CASES[0]!.dir, "package.json"), "utf8");
      const again = npmCreate(apps, [CASES[0]!.dir], env);
      if (again.status !== 1 || !again.out.includes("is not empty")) throw new Error(`npm create into a non-empty folder exited ${again.status}`);
      if (readFileSync(join(apps, CASES[0]!.dir, "package.json"), "utf8") !== before) throw new Error("npm create changed a non-empty folder");
      passed.push("npm create into a non-empty folder: exit 1, nothing written");
    } finally {
      await registry.stop();
    }
    console.log(`create check PASS (local registry, outside the repository, nothing deployed):\n  ${passed.join("\n  ")}`);
    return 0;
  } catch (error) {
    console.error(`create check failed: ${(error as Error).message}`);
    return 1;
  } finally {
    // npm's throwaway caches go even with --keep: only the apps are worth keeping.
    for (const cache of [join(work, NPM_CACHE_DIR), join(work, "registry-work", NPM_CACHE_DIR)]) rmSync(cache, { recursive: true, force: true });
    if (keep) console.log(`kept ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
