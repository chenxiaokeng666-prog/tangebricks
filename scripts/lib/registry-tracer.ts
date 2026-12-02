// Story 4.1: what `pnpm registry:check` (scripts/registry-check.ts) checks, as plain functions the offline tests call. The
// three packages are packed with pnpm (their prepack builds dist/), each tarball is read and checked, a staged copy with
// `private: false` is published to a local Verdaccio, and an app outside the repository installs them with npm.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseLockImporters } from "../../packages/cli/src/lockfile.ts";

/** The packages the tracer publishes, in publish order: telemetry and credit-wallet depend on the sdk by version. */
export const TRACER_PACKAGES = [
  { name: "@tangebricks/sdk", dir: "packages/sdk" },
  { name: "@tangebricks/telemetry", dir: "packages/telemetry" },
  { name: "@tangebricks/credit-wallet", dir: "bricks/credit-wallet" },
] as const;
export type TracerPackage = (typeof TRACER_PACKAGES)[number]["name"];

/** The tracer app's Worker name in a dry run (the live drill renames it to this run's prefix). */
const TRACER_WORKER = "tangebricks-registry-tracer";
/** Its D1 binding's database name and the placeholder id a local run keys the database on. */
export const TRACER_DATABASE = "tangebricks-registry-tracer";
export const TRACER_LOCAL_DATABASE_ID = "00000000-0000-4000-8000-000000000041";
const TRACER_COMPATIBILITY_DATE = "2026-10-01";
/** The Worker secret the tracer app's bearer check compares against. */
export const TRACER_SECRET_NAME = "TRACER_SECRET";

/** Whether `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * The files of a gzipped tarball (as `pnpm pack` writes it), by path with the leading `package/` removed. Reads ustar
 * headers (name and prefix) and pax `path` records; directories and links are skipped (a package tarball has neither).
 */
export function readTarball(gz: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(gz);
  const files = new Map<string, Buffer>();
  const text = (from: number, length: number) => {
    const raw = tar.subarray(from, from + length);
    const end = raw.indexOf(0);
    return raw.subarray(0, end === -1 ? raw.length : end).toString("utf8");
  };
  let offset = 0;
  let paxPath: string | undefined;
  while (offset + 512 <= tar.length) {
    if (tar.subarray(offset, offset + 512).every((b) => b === 0)) break;
    const size = parseInt(text(offset + 124, 12).trim() || "0", 8);
    const type = text(offset + 156, 1) || "0";
    const prefix = text(offset + 345, 155);
    const name = prefix ? `${prefix}/${text(offset, 100)}` : text(offset, 100);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (type === "x") {
      const match = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
      paxPath = match?.[1];
    } else if (type === "0" || type === "\0") {
      const path = (paxPath ?? name).replace(/^package\//, "");
      files.set(path, Buffer.from(body));
      paxPath = undefined;
    } else paxPath = undefined;
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

export interface PackedManifest {
  name?: string;
  version?: string;
  private?: boolean;
  exports?: unknown;
  types?: string;
  main?: string;
  module?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/** Every file path a manifest's entry points name (exports at any depth, types, main, module), as written. */
function entryTargets(manifest: PackedManifest): string[] {
  const out: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (value && typeof value === "object") for (const inner of Object.values(value)) visit(inner);
  };
  visit(manifest.exports);
  for (const key of ["types", "main", "module"] as const) if (typeof manifest[key] === "string") out.push(manifest[key]);
  return out;
}

const RAW_TS = /\.[cm]?tsx?$/;
const DECLARATION = /\.d\.[cm]?ts$/;
/** A relative import or export of a `.ts` file left in emitted JavaScript (the build did not rewrite it). */
const TS_SPECIFIER_IN_JS = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']\.{1,2}\/[^"']+\.[cm]?tsx?["']/;

/**
 * Problems with one packed tarball: it must be the named package, still `private: true` (the repo copy never becomes
 * publishable), free of `workspace:` versions, and every entry point must be a file in the tarball under dist/ that is
 * built output, never TypeScript source (RAW_TS_LEAK). dist/index.js must be there (MISSING_DIST), and no built file may
 * import a `.ts` file.
 */
export function tarballProblems(name: string, files: Map<string, Buffer>): string[] {
  const raw = files.get("package.json");
  if (!raw) return [`${name}: the tarball has no package.json`];
  const manifest = JSON.parse(raw.toString("utf8")) as PackedManifest;
  const problems: string[] = [];
  if (manifest.name !== name) problems.push(`${name}: the tarball is ${String(manifest.name)}`);
  if (manifest.private !== true) problems.push(`${name}: the packed package.json is not "private": true (the repository copy must stay private)`);
  if (JSON.stringify(manifest.dependencies ?? {}).includes("workspace:")) problems.push(`${name}: a dependency still says workspace:`);
  if (!files.has("dist/index.js")) problems.push(`${name}: the tarball has no dist/index.js (dist/ was not built before pack)`);
  if (!files.has("dist/index.d.ts")) problems.push(`${name}: the tarball has no dist/index.d.ts`);
  const root = (manifest.exports as Record<string, unknown> | undefined)?.["."];
  const rootDefault = root && typeof root === "object" ? (root as Record<string, unknown>).default : undefined;
  if (!root || typeof root !== "object" || typeof (root as Record<string, unknown>).types !== "string" || typeof rootDefault !== "string")
    problems.push(`${name}: exports["."] is not { types, default } (the tarball's exports come from publishConfig)`);
  if (typeof rootDefault === "string" && !/^(\.\/)?dist\/.+\.js$/.test(rootDefault))
    problems.push(`${name}: exports["."].default (${rootDefault}) is not a dist/*.js file`);
  for (const target of entryTargets(manifest)) {
    const path = target.replace(/^\.\//, "");
    if (RAW_TS.test(path) && !DECLARATION.test(path)) problems.push(`${name}: exports point at TypeScript source (${target}), not built output`);
    else if (!path.startsWith("dist/")) problems.push(`${name}: the entry point ${target} is outside dist/`);
    else if (!files.has(path)) problems.push(`${name}: the entry point ${target} is not in the tarball`);
  }
  for (const [path, bytes] of files)
    if (path.startsWith("dist/") && path.endsWith(".js") && TS_SPECIFIER_IN_JS.test(bytes.toString("utf8")))
      problems.push(`${name}: ${path} imports a .ts file (the build did not rewrite its import specifiers)`);
  return problems;
}

/** The staged copy's manifest: the packed one with `private: false`, the only change (the repo's own stays private). */
export function stagedManifest(manifest: PackedManifest): PackedManifest {
  return { ...manifest, private: false };
}

/** Refuses any registry that is not this machine's loopback address: the tracer never publishes anywhere else. */
export function assertLocalRegistry(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port)
    throw new Error(`refusing to publish to ${url}: only the local registry (http://127.0.0.1:<port>/) is allowed`);
}

/**
 * Verdaccio's configuration (JSON is valid YAML): storage in the run's temp folder, `@tangebricks/*` served only from what
 * is published to it (no uplink, so the real registry is never consulted for that scope), everything else proxied to
 * npmjs. Publishing needs the run's own user; the web UI is off.
 */
export function verdaccioConfig(paths: { storage: string; htpasswd: string }): Record<string, unknown> {
  const slash = (p: string) => p.split("\\").join("/");
  return {
    storage: slash(paths.storage),
    auth: { htpasswd: { file: slash(paths.htpasswd), max_users: 1 } },
    uplinks: { npmjs: { url: "https://registry.npmjs.org/", timeout: "60s", max_fails: 4 } },
    packages: {
      "@tangebricks/*": { access: "$all", publish: "$authenticated", unpublish: "$authenticated" },
      "**": { access: "$all", publish: "$authenticated", proxy: "npmjs" },
    },
    web: { enable: false },
    log: { type: "stdout", format: "pretty", level: "warn" },
  };
}

/** The exact third-party versions the tracer app pins, read from pnpm-lock.yaml (the repo root's own resolutions). */
export function lockPins(lockText: string, deps: readonly string[]): { pins: Record<string, string>; problems: string[] } {
  const root = parseLockImporters(lockText).get(".") ?? new Map<string, string>();
  const pins: Record<string, string> = {};
  const problems: string[] = [];
  for (const dep of deps) {
    const version = root.get(dep);
    if (version) pins[dep] = version;
    else problems.push(`no exact version of "${dep}" at the root of pnpm-lock.yaml`);
  }
  return { pins, problems };
}

/** The tracer app's src/index.ts: telemetry, sdk and credit-wallet, every route behind the run's bearer secret. */
export const TRACER_APP_SOURCE = `// Story 4.1's registry tracer: a Worker outside the Tangebricks repository using three packages installed from a
// registry. Every route sits behind a bearer secret (the ${TRACER_SECRET_NAME} Worker secret); with no secret set, every
// request is refused.
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { createFakeGateway, createWalletRoutes } from "@tangebricks/credit-wallet";
import type { WalletEnv } from "@tangebricks/credit-wallet";
import { fromMilli } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import { REDACTED_PLACEHOLDER, redactTelemetryString } from "@tangebricks/telemetry";

interface TracerEnv {
  Bindings: { DB: D1Like; ${TRACER_SECRET_NAME}?: string };
  Variables: WalletEnv["Variables"];
}

/** Equal-length comparison that does not stop at the first difference. */
function sameSecret(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

const bearerSecret: MiddlewareHandler<TracerEnv> = async (c, next) => {
  const expected = c.env.${TRACER_SECRET_NAME} ?? "";
  const header = c.req.header("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (expected.length < 32 || !sameSecret(given, expected)) return c.json({ error: "Unauthorized" }, 401);
  c.set("user", { uid: "registry-tracer" });
  c.set("workspace", { id: "registry-tracer", role: "owner", suspended: false });
  await next();
};

const app = new Hono<TracerEnv>();
app.use("*", bearerSecret);
// One value from each package's built JavaScript, so a broken dist/ fails here.
app.get("/v1/tracer", (c) =>
  c.json({ sdk: fromMilli(1500), telemetry: redactTelemetryString("Authorization: Bearer abcdefghijklmnop"), placeholder: REDACTED_PLACEHOLDER }),
);
// No payment is ever made: the payment routes have no currency, so they answer NOT_CONFIGURED.
app.route("/v1", createWalletRoutes({ gateway: createFakeGateway() }));

export default app;
`;

/** The tracer app's files (no .npmrc: it names the run's registry port). `versions` are the published packages' versions. */
export function tracerAppFiles(input: {
  versions: Record<TracerPackage, string>;
  pins: { hono: string; typescript: string };
  wrangler: string;
  workersTypes: string;
}): Record<string, string> {
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  return {
    "package.json": json({
      name: "registry-tracer-app",
      version: "0.0.0",
      private: true,
      type: "module",
      dependencies: {
        "@tangebricks/credit-wallet": input.versions["@tangebricks/credit-wallet"],
        "@tangebricks/sdk": input.versions["@tangebricks/sdk"],
        "@tangebricks/telemetry": input.versions["@tangebricks/telemetry"],
        hono: input.pins.hono,
      },
      devDependencies: {
        "@cloudflare/workers-types": input.workersTypes,
        typescript: input.pins.typescript,
        wrangler: input.wrangler,
      },
    }),
    "tsconfig.json": json({
      compilerOptions: {
        target: "ES2023",
        lib: ["ES2023"],
        module: "ESNext",
        moduleResolution: "Bundler",
        types: ["@cloudflare/workers-types"],
        strict: true,
        noUncheckedIndexedAccess: true,
        verbatimModuleSyntax: true,
        // The installed packages' .d.ts files are checked too: they are what this tracer is about.
        skipLibCheck: false,
        noEmit: true,
      },
      include: ["src"],
    }),
    "wrangler.jsonc": wranglerConfig({ worker: TRACER_WORKER, databaseName: TRACER_DATABASE, databaseId: TRACER_LOCAL_DATABASE_ID }),
    "src/index.ts": TRACER_APP_SOURCE,
  };
}

/** The tracer app's wrangler.jsonc: one D1 binding (DB) with the credit-wallet migrations, a workers.dev address. */
export function wranglerConfig(target: { worker: string; databaseName: string; databaseId: string }): string {
  return `${JSON.stringify(
    {
      name: target.worker,
      main: "src/index.ts",
      compatibility_date: TRACER_COMPATIBILITY_DATE,
      workers_dev: true,
      d1_databases: [{ binding: "DB", database_name: target.databaseName, database_id: target.databaseId, migrations_dir: "migrations" }],
    },
    null,
    2,
  )}\n`;
}

/** Every package folder under a node_modules folder, at any depth (scoped ones as `@scope/name`). */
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

/**
 * Problems with what npm installed: any package resolving into the repository, a @tangebricks/* package that is not a
 * real folder in the app's own node_modules, one that is not among the published three, a second copy of one, or an
 * installed manifest whose entry points are TypeScript source.
 */
export function installProblems(folder: string, repo: string): string[] {
  const modules = join(folder, "node_modules");
  if (!existsSync(modules)) return ["npm left no node_modules"];
  const problems: string[] = [];
  const expected = new Set<string>(TRACER_PACKAGES.map((p) => p.name));
  const seen = new Map<string, number>();
  for (const { name, path } of installedPackages(modules)) {
    const real = realpathSync(path);
    const shown = relative(folder, path).split("\\").join("/");
    if (isInside(real, repo)) problems.push(`${shown} resolves into the repository (${real})`);
    if (!name.startsWith("@tangebricks/")) continue;
    seen.set(name, (seen.get(name) ?? 0) + 1);
    if (!expected.has(name)) problems.push(`${shown}: ${name} is not one of the published packages`);
    if (lstatSync(path).isSymbolicLink() || !isInside(real, modules)) problems.push(`${shown} is a link, not an installed copy (${real})`);
    const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8")) as PackedManifest;
    if (manifest.private !== false) problems.push(`${shown}: the installed package.json is not the staged copy (private is ${String(manifest.private)})`);
    for (const target of entryTargets(manifest))
      if (RAW_TS.test(target) && !DECLARATION.test(target)) problems.push(`${shown}: exports point at TypeScript source (${target})`);
  }
  for (const name of expected) if (!seen.has(name)) problems.push(`${name} was not installed`);
  for (const [name, count] of seen) if (count > 1) problems.push(`${name} is installed ${count} times`);
  return problems;
}

/**
 * Problems with wrangler's metafile: an input outside the app folder or inside the repository, or a @tangebricks input
 * that is not built JavaScript under node_modules/@tangebricks/<name>/dist/. Each published package must be among the inputs.
 */
export function metafileProblems(meta: { inputs?: Record<string, unknown> }, folder: string, repo: string): string[] {
  const problems: string[] = [];
  const bundled = new Set<string>();
  for (const input of Object.keys(meta.inputs ?? {})) {
    const abs = resolve(folder, input);
    const shown = input.split("\\").join("/");
    if (!isInside(abs, folder)) problems.push(`the build read ${shown}, outside the app folder`);
    else if (isInside(abs, repo)) problems.push(`the build read ${shown}, inside the repository`);
    const first = /(?:^|\/)node_modules\/(@tangebricks\/[^/]+)\/(.*)$/.exec(shown);
    if (!first) continue;
    if (!/^dist\/.+\.js$/.test(first[2]!)) problems.push(`the build read ${shown}, not a dist/*.js file`);
    else bundled.add(first[1]!);
  }
  for (const { name } of TRACER_PACKAGES) if (!bundled.has(name)) problems.push(`the build read nothing of ${name}'s dist/`);
  return problems;
}

/** Reads the credit-wallet migrations the installed package ships, by file name in order. */
export function shippedMigrations(folder: string): Array<{ name: string; sql: string }> {
  const dir = join(folder, "node_modules", "@tangebricks", "credit-wallet", "migrations");
  const manifest = JSON.parse(readFileSync(join(folder, "node_modules", "@tangebricks", "credit-wallet", "brick.manifest.json"), "utf8")) as {
    migrations?: string[];
  };
  return (manifest.migrations ?? []).map((rel) => {
    const name = rel.split("/").pop()!;
    return { name, sql: readFileSync(join(dir, name), "utf8") };
  });
}
