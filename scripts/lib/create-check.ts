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

/** `.dev.vars` text with `name=value` set: an existing line for `name` is replaced, else the line is appended. */
export function withDevVar(text: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  if (pattern.test(text)) return text.replace(pattern, line);
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
}

/**
 * Story 1.34: what the agent-access probe of a created app saw, step by step. A user signs in by emailed code, creates a
 * workspace and mints an API key; an outside agent with nothing but that key creates a row through the app's MCP server
 * (/mcp), lists the entity over REST with the key, and reads its own audit (`actor=self`) with the key. No key value is
 * kept here: only whether one was minted.
 */
export interface AgentAccessSteps {
  template: string;
  signIn: { status: number; mailFound: boolean };
  workspace: { status: number };
  /** POST /api/api-keys: its status, whether the answer held an `sk_live_` key, and the key's id. */
  key: { status: number; minted: boolean; keyId: string | null };
  /** The agent over /mcp: whether it connected, why not, and the create tool it called with the route's status. */
  mcp: { connected: boolean; error: string | null; tool: string | null; status: number | null; id: string | null };
  /** GET <collection> with the key: its status and whether the created row is listed. */
  rest: { path: string; status: number; listed: boolean } | null;
  /** The key's own audit (scripts/app-audit.ts auditApiKey): the paired mcp.tool_call calls, or why it could not be read. */
  audit:
    | { ok: true; actor: string | null; calls: Array<{ tool: string; status: number | null; result: string }> }
    | { ok: false; status: number | null; error: string }
    | null;
}

/**
 * Problems with the agent-access probe (empty when it passed): the key was minted, the agent created a row over /mcp with
 * it, the row is listed over REST with the key, and the key's audit holds the `mcp.tool_call` outcome of that create, as
 * actor `apikey:<keyId>`. A step that failed stops the judging (later steps depend on it). Every `secrets` value is cut
 * out of the messages.
 */
export function agentAccessProblems(steps: AgentAccessSteps, secrets: string[] = []): string[] {
  const t = steps.template;
  const problems: string[] = [];
  const out = () => problems.map((p) => secrets.filter((s) => s.length > 0).reduce((text, s) => text.split(s).join("[secret]"), p));
  if (steps.signIn.status !== 200) {
    problems.push(`${t}: signing in by emailed code answered ${steps.signIn.status}${steps.signIn.mailFound ? "" : " (no code mail in the outbox)"}`);
    return out();
  }
  if (steps.workspace.status !== 201) {
    problems.push(`${t}: creating a workspace (POST /api/workspaces) answered ${steps.workspace.status}, not 201`);
    return out();
  }
  if (steps.key.status !== 201 || !steps.key.minted) {
    problems.push(
      `${t}: minting an API key (POST /api/api-keys) answered ${steps.key.status}${steps.key.status === 201 ? " with no sk_live_ key" : ", not 201"}`,
    );
    return out();
  }
  if (!steps.mcp.connected || !steps.mcp.tool) {
    problems.push(`${t}: the agent over /mcp with the key: ${steps.mcp.error ?? "no entity create tool listed"}`);
    return out();
  }
  const tool = steps.mcp.tool;
  if (steps.mcp.status !== 201 || !steps.mcp.id) {
    problems.push(`${t}: ${tool} over /mcp with the key answered ${steps.mcp.status ?? "nothing"}, not 201${steps.mcp.error ? ` (${steps.mcp.error})` : ""}`);
    return out();
  }
  if (steps.mcp.error) {
    problems.push(`${t}: the agent over /mcp with the key: ${tool} answered 201, then: ${steps.mcp.error}`);
    return out();
  }
  if (!steps.rest) problems.push(`${t}: the entity route of ${tool} was not read over REST with the key`);
  else if (steps.rest.status !== 200) problems.push(`${t}: GET ${steps.rest.path} with the key answered ${steps.rest.status}, not 200`);
  else if (!steps.rest.listed) problems.push(`${t}: GET ${steps.rest.path} with the key does not list the row ${tool} created`);
  const audit = steps.audit;
  if (!audit) problems.push(`${t}: the key's audit was not read`);
  else if (!audit.ok)
    problems.push(`${t}: reading the key's audit (GET /api/audit/events?actor=self) failed${audit.status ? ` (${audit.status})` : ""}: ${audit.error}`);
  else {
    if (!audit.calls.some((c) => c.tool === tool && c.result === "answered" && c.status === 201))
      problems.push(`${t}: no audit row for ${tool} (an mcp.tool_call outcome with status 201 in the key's own audit)`);
    else if (!steps.key.keyId) problems.push(`${t}: the minted API key's answer has no key id, so the audit actor cannot be checked`);
    else if (audit.actor !== `apikey:${steps.key.keyId}`)
      problems.push(`${t}: the audit rows name the actor ${audit.actor ?? "(none)"}, not apikey:${steps.key.keyId}`);
  }
  return out();
}
