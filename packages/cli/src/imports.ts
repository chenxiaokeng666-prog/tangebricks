// Reading and resolving the module specifiers of a source file, shared by the eject walk (which files a project reaches)
// and its self-check (whether every import of an ejected folder resolves inside it). Type-only imports count: the
// ejected code must still type-check, not only bundle.
import { posix } from "node:path";
import ts from "typescript";

/** Files whose imports are followed (and checked). JSON and other files are carried as data. */
export const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;

/** Every module specifier a file names: static imports and re-exports (type-only included) and literal dynamic imports. */
export function importSpecifiers(source: string): string[] {
  return ts.preProcessFile(source, true, true).importedFiles.map((f) => f.fileName);
}

/** Modules the Workers runtime provides (`node:*` under nodejs_compat, `cloudflare:*`): nothing to install or vendor. */
export function isRuntimeModule(spec: string): boolean {
  return spec.startsWith("node:") || spec.startsWith("cloudflare:");
}

export function isRelative(spec: string): boolean {
  return spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../");
}

/** A bare specifier split into the package name and the `exports` subpath it asks for (`"."` for the package itself). */
export function packageNameOf(spec: string): { name: string; subpath: string } {
  const parts = spec.split("/");
  const take = spec.startsWith("@") ? 2 : 1;
  const name = parts.slice(0, take).join("/");
  const rest = parts.slice(take).join("/");
  return { name, subpath: rest ? `./${rest}` : "." };
}

/** Whether a normalised relative path climbs out of the folder it is relative to. */
export function escapes(path: string): boolean {
  return path === ".." || path.startsWith("../") || posix.isAbsolute(path) || /^[A-Za-z]:/.test(path);
}

/**
 * Resolves a relative specifier from `fromFile` (a folder-relative path with forward slashes). Tries the path as written,
 * then with a TypeScript extension, then as a folder's index. Returns the folder-relative path, or undefined when no
 * candidate exists. A result that climbs out of the folder is returned as is, so the caller can refuse it.
 */
export function resolveRelative(fromFile: string, spec: string, exists: (path: string) => boolean): string | undefined {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, ".ts"), base.replace(/\.jsx$/, ".tsx"), `${base}/index.ts`];
  for (const candidate of candidates) {
    if (escapes(candidate)) return candidate;
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

type ExportsField = string | null | { [key: string]: ExportsField } | undefined;

/** The conditions taken, in order, when an export is a conditions object (as a Workers bundler would). */
const CONDITIONS = ["workerd", "worker", "browser", "import", "module", "default"];

function pickTarget(value: ExportsField): string | undefined {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return undefined;
  for (const condition of CONDITIONS) {
    const picked = pickTarget(value[condition]);
    if (picked) return picked;
  }
  return undefined;
}

/** The file (relative to the package folder, no leading `./`) a package's `exports` maps a subpath to, if any. */
export function exportTarget(pkg: { exports?: unknown; main?: unknown }, subpath: string): string | undefined {
  const field = pkg.exports as ExportsField;
  let target: string | undefined;
  if (field === undefined) target = subpath === "." && typeof pkg.main === "string" ? pkg.main : undefined;
  else if (typeof field === "string") target = subpath === "." ? field : undefined;
  else if (field && typeof field === "object") {
    const keyed = Object.keys(field).some((k) => k.startsWith("."));
    target = keyed ? pickTarget(field[subpath]) : subpath === "." ? pickTarget(field) : undefined;
  }
  return target === undefined ? undefined : posix.normalize(target);
}
