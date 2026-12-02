// Story 4.4: what `pnpm create:check` (scripts/create-check.ts) checks, as plain functions the offline tests call.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tarballProblems } from "./registry-tracer.ts";

/** The package whose `npm create @tangebricks` this story publishes. */
export const CREATE_PACKAGE = "@tangebricks/create";

/** The only top-level entries the create tarball may have: its built code and templates, and the package's papers. */
const CREATE_TARBALL_ENTRIES = new Set(["package.json", "README.md", "LICENSE", "NOTICE", "CHANGELOG.md"]);

/** Problems with the create tarball: tarballProblems, plus anything outside dist/ that is not one of the package's papers. */
export function createTarballProblems(files: Map<string, Buffer>): string[] {
  const problems = tarballProblems(CREATE_PACKAGE, files);
  for (const path of files.keys())
    if (!path.startsWith("dist/") && !CREATE_TARBALL_ENTRIES.has(path))
      problems.push(`${CREATE_PACKAGE}: ${path} must not be in the tarball (only dist/ and the papers)`);
  if (!files.has("dist/templates/presets.json"))
    problems.push(`${CREATE_PACKAGE}: the tarball has no dist/templates/presets.json (the templates were not built)`);
  for (const path of ["CHANGELOG.md", "dist/bin.js", "dist/index.js"]) if (!files.has(path)) problems.push(`${CREATE_PACKAGE}: the tarball has no ${path}`);
  return problems;
}

export interface TemplateList {
  presets: Array<{ name: string; packages: Record<string, string>; generatedSecrets: string[] }>;
}

/** Every @tangebricks package a template depends on must be published, at the version published. */
export function templateVersionProblems(templates: TemplateList, published: Record<string, string>): string[] {
  const problems: string[] = [];
  if (templates.presets.length === 0) problems.push("the create package offers no template");
  for (const preset of templates.presets)
    for (const [name, version] of Object.entries(preset.packages)) {
      if (!(name in published)) problems.push(`${preset.name}: ${name} is not on the publish list`);
      else if (published[name] !== version) problems.push(`${preset.name}: ${name}@${version}, but ${published[name]} is published`);
    }
  return problems;
}

/** Problems with the output of `npm create`: the next steps must name `npm run dev` and `npm run deploy`. */
export function stepsProblems(output: string): string[] {
  return ["npm run dev", "npm run deploy"].filter((step) => !output.includes(step)).map((step) => `the printed next steps do not name ${step}`);
}

/**
 * Problems with an app `npm create` wrote: named after its folder (the Worker and its D1 database), depending on the
 * published @tangebricks/* versions (no file: or vendor/), `npm run dev` and `npm run deploy` wired, a random value in
 * .dev.vars for each generated secret, and .gitignore covering .dev.vars.
 */
export function createdAppProblems(folder: string, expected: { name: string; published: Record<string, string>; generatedSecrets: string[] }): string[] {
  const problems: string[] = [];
  const read = (path: string) => (existsSync(join(folder, path)) ? readFileSync(join(folder, path), "utf8") : undefined);
  if (existsSync(join(folder, "vendor"))) problems.push("the app has a vendor/ folder");
  if (existsSync(join(folder, ".tangebricks-eject.json"))) problems.push("the app has eject's marker file");
  const pkg = JSON.parse(read("package.json") ?? "{}") as { name?: string; scripts?: Record<string, string>; dependencies?: Record<string, string> };
  if (pkg.name !== expected.name) problems.push(`package.json is named ${String(pkg.name)}, not ${expected.name}`);
  if (!/^wrangler d1 migrations apply \S+ --local && wrangler dev --local$/.test(pkg.scripts?.dev ?? "")) problems.push(`npm run dev is "${pkg.scripts?.dev}"`);
  if (pkg.scripts?.deploy !== "node scripts/deploy.mjs" || !read("scripts/deploy.mjs"))
    problems.push(`npm run deploy is "${pkg.scripts?.deploy}" or scripts/deploy.mjs is missing`);
  const first = Object.entries(pkg.dependencies ?? {}).filter(([name]) => name.startsWith("@tangebricks/"));
  if (first.length === 0) problems.push("package.json depends on no @tangebricks package");
  for (const [name, version] of first)
    if (expected.published[name] !== version)
      problems.push(`package.json: ${name}@${version}, not the published ${expected.published[name] ?? "(not published)"}`);
  const wrangler = JSON.parse((read("wrangler.jsonc") ?? "{}").replace(/^\s*\/\/.*$/gm, "")) as {
    name?: string;
    d1_databases?: Array<{ database_name?: string; database_id?: string }>;
  };
  if (wrangler.name !== expected.name) problems.push(`wrangler.jsonc names the Worker ${String(wrangler.name)}, not ${expected.name}`);
  if (wrangler.d1_databases?.[0]?.database_name !== expected.name)
    problems.push(`wrangler.jsonc names the database ${String(wrangler.d1_databases?.[0]?.database_name)}`);
  const vars = read(".dev.vars") ?? "";
  for (const name of expected.generatedSecrets)
    if (!new RegExp(`^${name}=[0-9a-f]{64}$`, "m").test(vars)) problems.push(`.dev.vars has no generated value for ${name}`);
  if (!(read(".gitignore") ?? "").split(/\r?\n/).includes(".dev.vars")) problems.push(".gitignore does not list .dev.vars");
  return problems;
}

/** Polls `url` until it answers 200 or the time is up; returns the last status (0 when nothing answered). */
export async function waitFor200(
  url: string,
  deps: {
    fetch: (url: string) => Promise<{ status: number }>;
    sleep: (ms: number) => Promise<void>;
    timeoutMs: number;
    intervalMs: number;
    alive?: () => boolean;
  },
): Promise<number> {
  let status = 0;
  for (const started = Date.now(); Date.now() - started < deps.timeoutMs; await deps.sleep(deps.intervalMs)) {
    if (deps.alive && !deps.alive()) break;
    status = await deps
      .fetch(url)
      .then((r) => r.status)
      .catch(() => 0);
    if (status === 200) break;
  }
  return status;
}

/**
 * `env` with no Cloudflare login wrangler could find: its config (where `wrangler login` keeps the token) and the home
 * directory (the legacy ~/.wrangler) point at `emptyHome`, and every CLOUDFLARE_* and WRANGLER_* setting is dropped.
 * The created apps are checked so, as on a CI runner, never with the login of the machine that runs the check.
 */
export function withoutCloudflareLogin(env: NodeJS.ProcessEnv, emptyHome: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) if (!/^(CLOUDFLARE|CF|WRANGLER)_/i.test(key)) out[key] = value;
  return { ...out, HOME: emptyHome, USERPROFILE: emptyHome, XDG_CONFIG_HOME: join(emptyHome, ".config"), WRANGLER_SEND_METRICS: "false" };
}
