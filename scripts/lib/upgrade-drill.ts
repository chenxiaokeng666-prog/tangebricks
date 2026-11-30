// Story 6.1, the live upgrade drill's two releases (scripts/live-studio-deploy.ts --upgrade-check).
//
// How two versions exist in one drill: the drill clones this repository's committed HEAD into a temporary folder outside
// it, and cuts two real releases there with `pnpm release`'s own code (local tags only, in the clone, never pushed):
//   A = HEAD as it is (tag vA, its catalog snapshot committed);
//   B = A plus a patch release of one brick of the reference app (version, package.json and CHANGELOG; no behaviour
//       change), its catalog rebuilt, committed, tagged vB.
// Each release is checked out as its own source tree (git worktree, in the clone). Studio is booted on A's catalog, then on
// B's, over the same Studio state (a Studio release). Every build is bundled with the brick sources of the release its own
// lock names (releaseBundler), so A's code is what runs at A, B's at B, and a rollback re-uploads A's. The major the drill
// must see refused is SIMULATED: B's catalog with that brick at the next major, served by Studio but never released,
// bundled or deployed (it is refused before any build). The clone and its tags are removed at the end.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Catalog } from "../../packages/assembler/src/index.ts";
import { lockOfFiles } from "../../packages/assembler/src/index.ts";
import { buildCatalog, renderCatalogSource } from "../build-catalog.ts";
import { cutRelease, diffReleaseSnapshots, nextReleaseVersion, releaseTags, runGit } from "../release.ts";
import type { GitRunner, ReleaseSnapshot } from "../release.ts";

/** The reference app's brick the drill's release B patches (version only). */
export const UPGRADE_DRILL_BRICK = "audit-trail";

export interface DrillRelease {
  tag: string;
  /** The release's source tree (a checkout of its tag). */
  root: string;
  catalog: Catalog;
  snapshot: ReleaseSnapshot;
  /** The drill brick's version in this release. */
  brickVersion: string;
}

export interface UpgradeReleases {
  brick: string;
  a: DrillRelease;
  b: DrillRelease;
  /** The simulated major: B's catalog with the drill brick at the next major. Served by Studio only; never released or built. */
  major: { catalog: Catalog; brickVersion: string; simulated: true };
  /** What moved between the two snapshots (exactly the drill brick, by a patch). */
  snapshotDiff: Array<{ id: string; from: string | null; to: string | null; sourceChanged: boolean }>;
  /** Removes the clone, its worktrees and its tags. */
  cleanup(): void;
}

/** The next version of `version` for a patch, minor or major release. */
export function bumpVersion(version: string, kind: "patch" | "minor" | "major"): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`"${version}" is not x.y.z`);
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return kind === "major" ? `${a + 1}.0.0` : kind === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

/** Replaces the first `"version": "<x.y.z>"` of a JSON file's text, keeping its formatting. */
function setJsonVersion(path: string, from: string, to: string): void {
  const text = readFileSync(path, "utf8");
  const pattern = new RegExp(`("version"\\s*:\\s*")${from.replace(/\./g, "\\.")}(")`);
  if (!pattern.test(text)) throw new Error(`${path} does not hold version ${from}`);
  writeFileSync(path, text.replace(pattern, `$1${to}$2`));
}

/**
 * A release of one brick in a source tree: its manifest and package.json at the next `kind` version, a CHANGELOG entry
 * naming it, and the tree's generated catalog rebuilt. Returns the new version.
 */
export function bumpBrickRelease(tree: string, id: string, kind: "patch" | "minor" | "major", note: string): string {
  const dir = join(tree, "bricks", id);
  const manifest = JSON.parse(readFileSync(join(dir, "brick.manifest.json"), "utf8")) as { version: string };
  const next = bumpVersion(manifest.version, kind);
  setJsonVersion(join(dir, "brick.manifest.json"), manifest.version, next);
  setJsonVersion(join(dir, "package.json"), manifest.version, next);
  const changelogPath = join(dir, "CHANGELOG.md");
  const changelog = readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
  const entry = `## ${next} — ${note}\n\n- Version only: no route, schema or behaviour change.\n\n`;
  writeFileSync(changelogPath, changelog.startsWith("# Changelog\n\n") ? changelog.replace("# Changelog\n\n", `# Changelog\n\n${entry}`) : entry + changelog);
  writeFileSync(join(tree, "packages", "assembler", "catalog.generated.ts"), renderCatalogSource(buildCatalog(tree)));
  return next;
}

/** A copy of a catalog with one brick at another version (and a catalogVersion of its own). */
export function catalogWithVersion(base: Catalog, id: string, version: string): Catalog {
  const copy = structuredClone(base);
  const entry = copy.bricks[id];
  if (!entry) throw new Error(`the catalog has no brick "${id}"`);
  entry.manifest.version = version;
  copy.catalogVersion = createHash("sha256")
    .update(
      `${base.catalogVersion ?? ""}
${id}@${version}`,
    )
    .digest("hex");
  return copy;
}

/**
 * Cuts releases A and B of `repoRoot`'s committed HEAD in a temporary clone (see the header). Nothing is written to
 * `repoRoot`: no tag, no file. `workDir` defaults to a new folder under the OS temp folder.
 */
export function prepareUpgradeReleases(options: {
  repoRoot: string;
  brick?: string;
  workDir?: string;
  git?: GitRunner;
  log?: (line: string) => void;
}): UpgradeReleases {
  const git = options.git ?? runGit;
  const brick = options.brick ?? UPGRADE_DRILL_BRICK;
  const work = options.workDir ?? mkdtempSync(join(tmpdir(), "px-upgrade-drill-"));
  const clone = join(work, "repo");
  const cleanup = () => rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  try {
    git(["clone", "--quiet", "--no-hardlinks", resolve(options.repoRoot), clone], work);
    // The clone's own identity and settings: its commits and tags never leave it.
    git(["config", "user.name", "tangebricks upgrade drill"], clone);
    git(["config", "user.email", "upgrade-drill@tangebricks.test"], clone);
    git(["config", "core.hooksPath", join(work, "no-hooks")], clone);
    git(["remote", "remove", "origin"], clone);
    if (!readFileSync(join(clone, "bricks", brick, "brick.manifest.json"), "utf8")) throw new Error(`no brick "${brick}"`);

    // The clone is on whatever branch HEAD is; its releases are local and thrown away, so any branch is allowed here.
    const tagA = nextReleaseVersion(releaseTags(clone, git), "minor");
    const a = cutRelease({ root: clone, version: tagA, allowBranch: true, git });
    options.log?.(`release A ${a.release} cut in the drill's clone`);
    const next = bumpBrickRelease(clone, brick, "patch", `upgrade drill patch release (story 6.1, release B of the live drill)`);
    git(["add", "-A"], clone);
    git(["commit", "-s", "-q", "-m", `${brick} ${next}: upgrade drill patch release`], clone);
    const b = cutRelease({ root: clone, bump: "patch", allowBranch: true, git });
    options.log?.(`release B ${b.release} (${brick} ${next}) cut in the drill's clone`);

    const checkout = (tag: string) => {
      const tree = join(work, tag);
      git(["worktree", "add", "--quiet", "--detach", tree, tag], clone);
      return tree;
    };
    const release = (tag: string, snapshot: ReleaseSnapshot): DrillRelease => {
      const root = checkout(tag);
      const catalog = buildCatalog(root);
      return { tag, root, catalog, snapshot, brickVersion: catalog.bricks[brick]!.manifest.version };
    };
    const relA = release(a.release, a.snapshot);
    const relB = release(b.release, b.snapshot);
    const majorVersion = bumpVersion(relB.brickVersion, "major");
    return {
      brick,
      a: relA,
      b: relB,
      major: { catalog: catalogWithVersion(relB.catalog, brick, majorVersion), brickVersion: majorVersion, simulated: true },
      snapshotDiff: diffReleaseSnapshots(a.snapshot, b.snapshot),
      cleanup,
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

type Bundle = (input: {
  project: string;
  envName: string;
  files: Record<string, string>;
}) => Promise<{ code: string; sha256?: string; compatibilityFlags?: string[] }>;

/**
 * The bundler of the drill: each build is bundled with the source tree of the release whose catalog holds exactly the
 * brick versions of the build's own lock. A lock no release holds (the simulated major, a stray build) is refused: the
 * drill never bundles a build with brick sources other than its own.
 */
/** The release whose catalog holds exactly the brick versions of a build's lock, or undefined. */
function releaseOfFiles<R extends Pick<DrillRelease, "catalog">>(releases: ReadonlyArray<R>, files: Record<string, string>): R | undefined {
  const bricks = lockOfFiles(files)?.bricks ?? [];
  return releases.find((r) => bricks.length > 0 && bricks.every((b) => r.catalog.bricks[b.id]?.manifest.version === b.version));
}

/**
 * What releaseBundler would put into the Worker for these files (Studio's `bundleSources`): the brick versions of the
 * release it would bundle from, or null when no release holds the build (Studio then refuses with BUILD_SOURCE_MISMATCH).
 */
export function releaseBundleSources(
  releases: ReadonlyArray<Pick<DrillRelease, "catalog">>,
): (input: { files: Record<string, string> }) => Record<string, string> | null {
  return (input) => {
    const match = releaseOfFiles(releases, input.files);
    return match ? Object.fromEntries(Object.entries(match.catalog.bricks).map(([id, b]) => [id, b.manifest.version])) : null;
  };
}

export function releaseBundler(
  releases: ReadonlyArray<Pick<DrillRelease, "tag" | "root" | "catalog">>,
  bundleFrom: (input: Parameters<Bundle>[0], brickSourceRoot: string) => ReturnType<Bundle>,
  onBundle?: (tag: string, envName: string) => void,
): Bundle {
  return async (input) => {
    const bricks = lockOfFiles(input.files)?.bricks ?? [];
    const match = releaseOfFiles(releases, input.files);
    if (!match)
      throw new Error(
        `no release of the drill holds this build's brick versions (${bricks.map((b) => `${b.id}@${b.version}`).join(", ") || "no lock"}); nothing was bundled`,
      );
    onBundle?.(match.tag, input.envName);
    return bundleFrom(input, match.root);
  };
}
