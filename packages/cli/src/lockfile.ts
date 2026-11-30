// The exact versions the repository's lockfile (pnpm-lock.yaml) resolved for each workspace package's dependencies. Only
// the `importers:` section is read: per workspace folder, per dependency, the resolved `version:` line. A peer suffix such
// as `1.7.27(react@19.3.1)` is dropped, since npm resolves peers itself.

/** Workspace folder (repo-relative, forward slashes, "." for the root) -> dependency name -> exact resolved version. */
export type LockVersions = Map<string, Map<string, string>>;

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Whether a version is one exact release (`4.13.20`, `5.20261019.0-beta`), not a range, tag, link or path. */
export function isExactVersion(version: string): boolean {
  return EXACT.test(version);
}

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^'(.*)'$/, "$1")
    .replace(/^"(.*)"$/, "$1");

/** Reads the importers section of a pnpm lockfile (v9 layout). Links (`link:../x`) are skipped: they are workspace packages. */
export function parseLockImporters(text: string): LockVersions {
  const out: LockVersions = new Map();
  let inImporters = false;
  let importer: Map<string, string> | undefined;
  let section = false;
  let dep: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      inImporters = line === "importers:";
      importer = undefined;
      continue;
    }
    if (!inImporters) continue;
    if (indent === 2 && line.endsWith(":")) {
      importer = new Map();
      out.set(unquote(line.slice(0, -1)), importer);
      section = false;
      dep = undefined;
    } else if (indent === 4) {
      section = ["dependencies:", "devDependencies:", "optionalDependencies:"].includes(line);
      dep = undefined;
    } else if (indent === 6 && section && line.endsWith(":")) {
      dep = unquote(line.slice(0, -1));
    } else if (indent === 8 && section && dep && importer && line.startsWith("version:")) {
      const version = unquote(line.slice("version:".length)).replace(/\(.*$/, "");
      if (isExactVersion(version)) importer.set(dep, version);
    }
  }
  return out;
}
