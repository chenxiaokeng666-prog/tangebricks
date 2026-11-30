// `projectx eject`: an assembled app as a self-contained folder its owner can keep, edit, build and deploy with plain
// tooling, with no dependency on this repository. Generic: it knows no brick by name. What it vendors is what the app's
// code reaches, followed import by import from the generated sources into this repository's first-party packages.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GENERATED_FILE_HEADERS, assemble, secretDeclarations } from "@poc/assembler";
import type { Catalog } from "@poc/assembler";
import { SOURCE_FILE, escapes, exportTarget, importSpecifiers, isRelative, isRuntimeModule, packageNameOf, resolveRelative } from "./imports.ts";
import { isExactVersion, parseLockImporters } from "./lockfile.ts";
import type { LockVersions } from "./lockfile.ts";
import { FIRST_PARTY_SCOPE, VENDOR_DIR, checkEjectedFiles, checkEjectedFolder } from "./self-check.ts";

/** The wrangler the ejected app builds and deploys with. Not in this repository's lockfile (the repo deploys through its own client), so pinned here. */
export const WRANGLER_VERSION = "4.162.0";
/** The file that marks a folder as written by eject; `--force` overwrites only such a folder. */
export const EJECT_MARKER = ".tangebricks-eject.json";
/** Where workspace packages that may be vendored live (apps are never vendored). */
const PACKAGE_FOLDERS = ["packages", "bricks"];
/** A package's own notices and docs, copied with its sources when present. */
const PACKAGE_META = ["README.md", "CHANGELOG.md", "LICENSE", "NOTICE"];
/** Browser assets of the app, served as they are: never followed as Worker code. */
const ASSET_DIR = "public/";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The placeholder the assembler leaves for the D1 database id; the owner fills it in. */
const DATABASE_ID_PLACEHOLDER = "REPLACE_AT_DEPLOY";

interface PackageJson {
  name: string;
  version?: string;
  license?: string;
  exports?: unknown;
  main?: unknown;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

interface WorkspacePackage {
  name: string;
  dir: string;
  /** Repo-relative folder with forward slashes, as the lockfile names it. */
  rel: string;
  json: PackageJson;
}

export interface EjectOptions {
  /** The blueprint (a parsed blueprint or preset file). */
  blueprint: unknown;
  catalog: Catalog;
  /** The root of this repository: where the first-party packages and the lockfile are read from. */
  repoRoot: string;
  /** The date written in the headers (YYYY-MM-DD); tests pin it. */
  date: string;
  /** Eject a project whose identity is the header-trusting test stub (refused by default). */
  allowStubIdentity?: boolean;
}

export type EjectPlan =
  | {
      ok: true;
      project: string;
      /** Folder-relative path (forward slashes) -> text, keys sorted. */
      files: Record<string, string>;
      /** The first-party packages copied into vendor/, by name. */
      vendored: string[];
      warnings: string[];
    }
  | { ok: false; errors: string[] };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const sortKeys = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const slash = (path: string) => path.split(sep).join("/");
const shortName = (name: string) => name.slice(FIRST_PARTY_SCOPE.length);

/** Every first-party package of the repository that may be vendored, by name. */
function workspacePackages(repoRoot: string): Map<string, WorkspacePackage> {
  const out = new Map<string, WorkspacePackage>();
  for (const folder of PACKAGE_FOLDERS) {
    const base = join(repoRoot, folder);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base).sort()) {
      const file = join(base, entry, "package.json");
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, "utf8")) as PackageJson;
      if (typeof pkg.name === "string" && pkg.name.startsWith(FIRST_PARTY_SCOPE))
        out.set(pkg.name, { name: pkg.name, dir: join(base, entry), rel: `${folder}/${entry}`, json: pkg });
    }
  }
  return out;
}

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** The first line a generated file starts with when it is one the assembler wrote in full ("Assembled by" / "Emitted by"). */
function generatedHeader(text: string): boolean {
  return GENERATED_FILE_HEADERS.some((h) => h.includes("@poc/assembler") && text.startsWith(h));
}

export function ejectedHeader(catalogVersion: string, date: string): string {
  return `// Ejected from Tangebricks ${catalogVersion} on ${date}. This code is yours to edit.`;
}

/** The "yours to edit" header in place of a generated file's first line; other files unchanged. */
function rewriteHeader(path: string, text: string, header: string): string {
  if (!generatedHeader(text)) return text;
  const rest = text.slice(text.indexOf("\n") + 1);
  const isWrangler = path === "wrangler.jsonc" || path.endsWith("/wrangler.jsonc");
  const note =
    isWrangler && text.includes(DATABASE_ID_PLACEHOLDER)
      ? `// Set database_id to your D1 database's id (npx wrangler d1 create <name> prints it) before deploying.\n`
      : "";
  return `${header}\n${note}${rest}`;
}

/** Plans an eject: assembles the blueprint, follows its imports and returns the folder's files. Writes nothing. */
export function planEject(options: EjectOptions): EjectPlan {
  const { catalog, repoRoot } = options;
  if (!DATE.test(options.date)) return { ok: false, errors: [`date "${options.date}" is not YYYY-MM-DD`] };
  const assembled = assemble(options.blueprint, catalog);
  if (!assembled.ok) return { ok: false, errors: assembled.errors };
  const errors: string[] = [];
  const warnings = [...(assembled.warnings ?? [])];
  const lock = JSON.parse(assembled.files["project.json"] ?? "{}") as {
    identity?: string;
    bricks?: Array<{ id: string }>;
    secretRefs?: Array<{ secretName?: string }>;
  };
  if ((lock.identity ?? "stub") === "stub" && !options.allowStubIdentity) {
    return {
      ok: false,
      errors: [
        'identity "stub" trusts a request header, so anyone can claim to be anyone; an ejected app has no access-key gate in front of it. Choose a brick that provides user identity, or pass --allow-stub-identity for a local experiment',
      ],
    };
  }

  // 1. Follow every import from the generated sources into first-party packages, file by file.
  const index = workspacePackages(repoRoot);
  const appFiles = assembled.files;
  const kept = new Map<string, Set<string>>();
  const firstPartyOf = new Map<string, Set<string>>([["", new Set()]]);
  const thirdPartyOf = new Map<string, Set<string>>([["", new Set()]]);
  const queue: Array<{ pkg: WorkspacePackage; file: string }> = [];
  const undeclared = new Set<string>();
  const reach = (owner: string, spec: string, from: string) => {
    const { name, subpath } = packageNameOf(spec);
    const pkg = index.get(name);
    if (!pkg) return errors.push(`${from}: imports "${spec}", which is not a first-party package of this repository`);
    const target = exportTarget(pkg.json, subpath);
    if (!target || escapes(target) || !isFile(join(pkg.dir, target))) return errors.push(`${from}: "${spec}" is not exported by ${name}`);
    if (owner !== name) firstPartyOf.get(owner)!.add(name);
    queue.push({ pkg, file: target });
    return undefined;
  };
  for (const [path, text] of Object.entries(appFiles)) {
    if (!SOURCE_FILE.test(path) || path.startsWith(ASSET_DIR)) continue;
    for (const spec of importSpecifiers(text)) {
      if (isRuntimeModule(spec)) continue;
      if (isRelative(spec)) {
        const found = resolveRelative(path, spec, (p) => Object.hasOwn(appFiles, p));
        if (found === undefined || escapes(found)) errors.push(`${path}: "${spec}" does not resolve inside the app`);
      } else if (spec.startsWith(FIRST_PARTY_SCOPE)) reach("", spec, path);
      else thirdPartyOf.get("")!.add(packageNameOf(spec).name);
    }
  }
  while (queue.length > 0) {
    const { pkg, file } = queue.pop()!;
    const files = kept.get(pkg.name) ?? new Set<string>();
    kept.set(pkg.name, files);
    if (files.has(file)) continue;
    files.add(file);
    if (!firstPartyOf.has(pkg.name)) firstPartyOf.set(pkg.name, new Set());
    if (!thirdPartyOf.has(pkg.name)) thirdPartyOf.set(pkg.name, new Set());
    if (!SOURCE_FILE.test(file)) continue;
    const from = `${pkg.rel}/${file}`;
    for (const spec of importSpecifiers(readFileSync(join(pkg.dir, file), "utf8"))) {
      if (isRuntimeModule(spec)) continue;
      if (isRelative(spec)) {
        const found = resolveRelative(file, spec, (p) => !escapes(p) && isFile(join(pkg.dir, p)));
        if (found === undefined) errors.push(`${from}: "${spec}" does not resolve`);
        else if (escapes(found)) errors.push(`${from}: "${spec}" reaches outside ${pkg.name}`);
        else queue.push({ pkg, file: found });
        continue;
      }
      const { name } = packageNameOf(spec);
      if (name === pkg.name) {
        reach(pkg.name, spec, from);
        continue;
      }
      const declared = Boolean(pkg.json.dependencies?.[name] ?? pkg.json.peerDependencies?.[name]);
      if (name.startsWith(FIRST_PARTY_SCOPE)) {
        if (declared) reach(pkg.name, spec, from);
        else errors.push(`${from}: imports "${name}", which ${pkg.rel}/package.json does not declare in dependencies`);
        continue;
      }
      thirdPartyOf.get(pkg.name)!.add(name);
      // The repository resolves it through the workspace; the vendored copy declares it (at the locked version, below).
      if (!declared) undeclared.add(`${pkg.name} imports ${name} without declaring it; its vendored package.json declares it`);
    }
  }
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)].sort() };

  warnings.push(...[...undeclared].sort());

  // 2. Exact third-party versions, from the repository's lockfile.
  const lockPath = join(repoRoot, "pnpm-lock.yaml");
  const lockVersions: LockVersions = existsSync(lockPath) ? parseLockImporters(readFileSync(lockPath, "utf8")) : new Map();
  const anywhereInLock = (dep: string) => new Set([...lockVersions.values()].flatMap((deps) => (deps.has(dep) ? [deps.get(dep)!] : [])));
  const versionOf = (pkg: WorkspacePackage, dep: string): string | undefined => {
    const locked = lockVersions.get(pkg.rel)?.get(dep);
    if (locked) return locked;
    const declared = pkg.json.dependencies?.[dep] ?? pkg.json.peerDependencies?.[dep];
    if (declared && isExactVersion(declared)) return declared;
    const anywhere = anywhereInLock(dep);
    if (!declared && anywhere.size === 1) return [...anywhere][0];
    errors.push(`${pkg.rel}: no exact version of "${dep}" in pnpm-lock.yaml`);
    return undefined;
  };

  // 3. The vendored packages: the files the app reaches, their notices, and a package.json pointing into vendor/.
  const vendored = [...kept.keys()].sort();
  const files: Record<string, string> = {};
  const rootLicense = readFileSync(join(repoRoot, "LICENSE"), "utf8");
  const rootNotice = existsSync(join(repoRoot, "NOTICE")) ? readFileSync(join(repoRoot, "NOTICE"), "utf8") : undefined;
  const rootThirdParty = new Map<string, Set<string>>();
  for (const name of vendored) {
    const pkg = index.get(name)!;
    const dir = `${VENDOR_DIR}/${shortName(name)}`;
    const reached = kept.get(name)!;
    for (const file of [...reached].sort()) files[`${dir}/${file}`] = readFileSync(join(pkg.dir, file), "utf8");
    for (const meta of PACKAGE_META) {
      if (isFile(join(pkg.dir, meta))) files[`${dir}/${meta}`] = readFileSync(join(pkg.dir, meta), "utf8");
    }
    if (!files[`${dir}/LICENSE`]) files[`${dir}/LICENSE`] = rootLicense;
    if (!files[`${dir}/NOTICE`] && rootNotice) files[`${dir}/NOTICE`] = rootNotice;
    const exportsField = pkg.json.exports;
    const exportsKept =
      exportsField && typeof exportsField === "object"
        ? Object.fromEntries(
            Object.entries(exportsField as Record<string, unknown>).filter(([subpath]) => {
              const target = exportTarget(pkg.json, subpath);
              return target !== undefined && reached.has(target);
            }),
          )
        : exportsField;
    const dependencies: Record<string, string> = {};
    for (const dep of firstPartyOf.get(name) ?? []) dependencies[dep] = `file:../${shortName(dep)}`;
    for (const dep of thirdPartyOf.get(name) ?? []) {
      const version = versionOf(pkg, dep);
      if (!version) continue;
      dependencies[dep] = version;
      rootThirdParty.set(dep, (rootThirdParty.get(dep) ?? new Set()).add(version));
    }
    files[`${dir}/package.json`] = json({
      name,
      version: pkg.json.version ?? "0.0.0",
      private: true,
      license: pkg.json.license ?? "Apache-2.0",
      type: "module",
      ...(exportsKept !== undefined ? { exports: exportsKept } : {}),
      ...(Object.keys(dependencies).length > 0 ? { dependencies: sortKeys(dependencies) } : {}),
    });
  }

  // 4. The app's package.json: every vendored package from vendor/, third-party packages at their locked versions.
  const emitted = JSON.parse(appFiles["package.json"] ?? "{}") as { dependencies?: Record<string, string> };
  const appDependencies: Record<string, string> = {};
  for (const name of vendored) appDependencies[name] = `file:./${VENDOR_DIR}/${shortName(name)}`;
  const thirdParty = new Set([
    ...Object.keys(emitted.dependencies ?? {}).filter((d) => !d.startsWith(FIRST_PARTY_SCOPE)),
    ...thirdPartyOf.get("")!,
    ...rootThirdParty.keys(),
  ]);
  for (const dep of [...thirdParty].sort()) {
    const locked = anywhereInLock(dep);
    const spec = emitted.dependencies?.[dep];
    const fromVendored = [...(rootThirdParty.get(dep) ?? [])];
    let version: string | undefined;
    if (spec && isExactVersion(spec) && locked.has(spec)) version = spec;
    else if (fromVendored.length === 1) version = fromVendored[0];
    else if (locked.size === 1) version = [...locked][0];
    if (!version) errors.push(`package.json: no single locked version of "${dep}" in pnpm-lock.yaml`);
    else appDependencies[dep] = version;
  }
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)].sort() };

  // 5. The app's own files: "yours to edit" headers, the lock marked ejected, and what a plain checkout needs.
  const catalogVersion = (catalog.catalogVersion ?? "").slice(0, 12) || "unknown";
  const header = ejectedHeader(catalogVersion, options.date);
  for (const [path, text] of Object.entries(appFiles)) {
    if (path === "package.json" || path === "project.json") continue;
    files[path] = path.startsWith(ASSET_DIR) ? text : rewriteHeader(path, text, header);
  }
  files["project.json"] = json({
    ...(JSON.parse(appFiles["project.json"]!) as Record<string, unknown>),
    ejected: { from: "Tangebricks", catalogVersion: catalog.catalogVersion ?? null, date: options.date },
  });
  files["package.json"] = json({
    name: assembled.project,
    version: "0.0.0",
    private: true,
    license: "Apache-2.0",
    type: "module",
    scripts: { dev: "wrangler dev", build: "wrangler deploy --dry-run --outdir dist", deploy: "wrangler deploy" },
    dependencies: sortKeys(appDependencies),
    devDependencies: { wrangler: WRANGLER_VERSION },
  });
  files["LICENSE"] = rootLicense;
  if (rootNotice) files["NOTICE"] = rootNotice;
  files[".gitignore"] = ["node_modules/", "dist/", ".wrangler/", ".dev.vars", ""].join("\n");
  files[".dev.vars.example"] = devVarsExample(assembled.order, catalog, lock.secretRefs ?? []);
  files["README.md"] = readme(assembled.project, vendored, Boolean(appFiles["src/workflows.json"]));
  files[EJECT_MARKER] = json({ ejectedFrom: "Tangebricks", project: assembled.project, catalogVersion: catalog.catalogVersion ?? null, date: options.date });

  const sorted = sortKeys(files);
  const problems = checkEjectedFiles(sorted, { forbiddenPaths: forbiddenPaths(repoRoot) });
  if (problems.length > 0) return { ok: false, errors: problems.map((p) => `self-check: ${p}`) };
  return { ok: true, project: assembled.project, files: sorted, vendored, warnings };
}

/** The repository's own location, in the spellings a file could carry it; none may appear in an ejected folder. */
function forbiddenPaths(repoRoot: string): string[] {
  const root = resolve(repoRoot);
  return [...new Set([root, slash(root)])];
}

/** Placeholders for every secret the app's bricks declare (and the blueprint's secret references). Never a value. */
function devVarsExample(order: string[], catalog: Catalog, secretRefs: Array<{ secretName?: string }>): string {
  const lines = [
    "# Copy to .dev.vars for `wrangler dev`, and set each one in production with `npx wrangler secret put <NAME>`.",
    "# Never commit .dev.vars. Values are left empty on purpose.",
  ];
  const seen = new Set<string>();
  for (const id of order) {
    const manifest = catalog.bricks[id]?.manifest;
    if (!manifest) continue;
    for (const secret of secretDeclarations(manifest)) {
      if (seen.has(secret.name)) continue;
      seen.add(secret.name);
      const note = secret.generate ? "required; generate one: openssl rand -hex 32" : secret.optional ? "optional" : "required";
      lines.push("", `# ${id}: ${note}`, `${secret.name}=`);
    }
  }
  for (const ref of secretRefs) {
    if (!ref.secretName || seen.has(ref.secretName)) continue;
    seen.add(ref.secretName);
    lines.push("", "# from the blueprint's secret references", `${ref.secretName}=`);
  }
  return `${lines.join("\n")}\n`;
}

function readme(project: string, vendored: string[], hasWorkflows: boolean): string {
  return [
    `# ${project}`,
    "",
    "This app was ejected from Tangebricks. It builds and deploys with plain npm and wrangler, and it needs nothing",
    "from the Tangebricks repository. The code is yours to edit.",
    "",
    "## What is here",
    "",
    "- `src/`: the app's Worker (a Hono app). `src/index.ts` mounts every route and the scheduled handler.",
    "- `migrations/`: the D1 migrations, in the order they run.",
    `- \`${VENDOR_DIR}/\`: the Tangebricks packages the app uses (${vendored.join(", ")}), copied as TypeScript source.`,
    "  Only the files the app reaches are copied. Each keeps its licence.",
    "- `project.json`: a record of what was assembled (bricks, versions, settings), marked `ejected`. Nothing reads it.",
    "- `wrangler.jsonc`: the Worker's configuration.",
    "- `.dev.vars.example`: the secrets the app reads, with no values.",
    "",
    "## Install",
    "",
    "```sh",
    "npm install",
    "```",
    "",
    "## Run locally",
    "",
    "```sh",
    "cp .dev.vars.example .dev.vars   # then fill in the values",
    `npx wrangler d1 migrations apply ${project} --local`,
    "npx wrangler dev",
    "```",
    "",
    "## Deploy",
    "",
    "```sh",
    `npx wrangler d1 create ${project}         # put the database id it prints in wrangler.jsonc (database_id)`,
    `npx wrangler d1 migrations apply ${project} --remote`,
    "npx wrangler secret put <NAME>             # once per secret in .dev.vars.example",
    "npx wrangler deploy",
    "```",
    "",
    "`npm run build` bundles the Worker into `dist/` without deploying (`wrangler deploy --dry-run`).",
    "",
    "## Differences from a Tangebricks deploy",
    "",
    "- There is no access-key gate in front of the app: every route is public, behind the app's own identity guard.",
    ...(hasWorkflows
      ? ["- `src/workflows.json` is kept as a record. The Tangebricks graph runner that ran these workflows is not part of", "  the ejected app."]
      : []),
    "- Upgrades are yours: the vendored packages no longer follow Tangebricks releases.",
    "",
    "## Licence",
    "",
    "Apache-2.0. See `LICENSE` and `NOTICE`, and each vendored package's own `LICENSE`.",
    "",
  ].join("\n");
}

export interface WriteOptions {
  /** Overwrite a non-empty folder, but only one an earlier eject wrote (it holds the marker file). */
  force?: boolean;
  /** The repository root: never written to or above. */
  repoRoot?: string;
}

/** Writes a planned eject to `outDir`, then runs the self-check on what is on disk. Returns the problems ([] when written and clean). */
export function writeEject(outDir: string, files: Record<string, string>, options: WriteOptions = {}): string[] {
  const out = resolve(outDir);
  if (options.repoRoot) {
    const root = resolve(options.repoRoot);
    const rel = relative(out, root);
    if (!rel.startsWith("..") && !isAbsolute(rel)) return [`${out} is the repository or a folder above it; choose another --out`];
  }
  if (existsSync(out)) {
    if (!statSync(out).isDirectory()) return [`${out} is a file, not a folder`];
    if (readdirSync(out).length > 0) {
      if (!options.force) return [`${out} is not empty; pass --force to replace an app ejected there earlier`];
      if (!existsSync(join(out, EJECT_MARKER)))
        return [`${out} is not empty and was not written by eject (no ${EJECT_MARKER}); --force only replaces an earlier eject`];
      for (const entry of readdirSync(out)) rmSync(join(out, entry), { recursive: true, force: true });
    }
  }
  for (const [path, text] of Object.entries(files)) {
    const target = resolve(out, path);
    if (!target.startsWith(out + sep)) return [`${path} would be written outside ${out}`];
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return checkEjectedFolder(out, options.repoRoot ? { forbiddenPaths: forbiddenPaths(options.repoRoot) } : {});
}
