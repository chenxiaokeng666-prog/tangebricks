import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { buildCatalog, renderCatalogSource } from "../build-catalog.ts";
import { releaseTags, runGit } from "../release.ts";
import {
  UPGRADE_DRILL_BRICK,
  bumpBrickRelease,
  bumpVersion,
  catalogWithMigration,
  catalogWithVersion,
  prepareUpgradeReleases,
  releaseBundler,
  rollbackDrillMigration,
} from "../lib/upgrade-drill.ts";
import { catalog } from "../../packages/assembler/catalog.generated.ts";

// Story 6.1: how the live upgrade drill gets two versions. Its releases are cut in a temporary clone of a repository (here a
// throwaway fixture repository standing in for this one): the source keeps no tag and no file from it, and the clone is
// removed afterwards.

const repoRoot = resolve(import.meta.dirname, "..", "..");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixtureSource(): string {
  const root = mkdtempSync(join(tmpdir(), "px-drill-source-"));
  dirs.push(root);
  for (const id of [UPGRADE_DRILL_BRICK, "feature-flags"]) {
    cpSync(join(repoRoot, "bricks", id), join(root, "bricks", id), {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|dist|coverage)([\\/]|$)/.test(src),
    });
  }
  mkdirSync(join(root, "packages", "assembler"), { recursive: true });
  writeFileSync(join(root, "packages", "assembler", "catalog.generated.ts"), renderCatalogSource(buildCatalog(root)));
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
  mkdirSync(join(root, "evidence"), { recursive: true });
  cpSync(join(repoRoot, "evidence", "verdicts.json"), join(root, "evidence", "verdicts.json"));
  runGit(["init", "-q", "-b", "main"], root);
  runGit(["config", "user.name", "Fixture"], root);
  runGit(["config", "user.email", "fixture@tangebricks.test"], root);
  runGit(["add", "-A"], root);
  runGit(["commit", "-q", "-m", "fixture"], root);
  runGit(["tag", "-a", "v0.3.0", "-m", "an older release"], root);
  return root;
}

describe("prepareUpgradeReleases", () => {
  test("cuts A (HEAD) and B (a patch of the drill brick) in a temporary clone, each its own source tree; the source keeps no tag", () => {
    const source = fixtureSource();
    const work = mkdtempSync(join(tmpdir(), "px-drill-work-"));
    dirs.push(work);
    const headBefore = runGit(["rev-parse", "HEAD"], source).trim();
    const releases = prepareUpgradeReleases({ repoRoot: source, workDir: work });
    try {
      const from = catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version;
      expect(releases.a).toMatchObject({ tag: "v0.4.0", brickVersion: from });
      expect(releases.b).toMatchObject({ tag: "v0.4.1", brickVersion: bumpVersion(from, "patch") });
      expect(releases.major).toMatchObject({ brickVersion: bumpVersion(bumpVersion(from, "patch"), "major"), simulated: true });
      expect(releases.snapshotDiff).toEqual([{ id: UPGRADE_DRILL_BRICK, from, to: bumpVersion(from, "patch"), sourceChanged: true }]);
      // each tree is its release: its manifest, its catalog
      const manifestIn = (root: string) =>
        JSON.parse(readFileSync(join(root, "bricks", UPGRADE_DRILL_BRICK, "brick.manifest.json"), "utf8")) as { version: string };
      expect(manifestIn(releases.a.root).version).toBe(from);
      expect(manifestIn(releases.b.root).version).toBe(bumpVersion(from, "patch"));
      expect(releases.b.catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version).toBe(bumpVersion(from, "patch"));
      expect(readFileSync(join(releases.b.root, "bricks", UPGRADE_DRILL_BRICK, "CHANGELOG.md"), "utf8")).toContain(`## ${bumpVersion(from, "patch")} — `);
      expect(existsSync(join(releases.b.root, "releases", "v0.4.1.json"))).toBe(true);
      expect(releases.b.catalog.catalogVersion).not.toBe(releases.a.catalog.catalogVersion);
      expect(releases.major.catalog.catalogVersion).not.toBe(releases.b.catalog.catalogVersion);
      // the source is untouched: no new tag, no new commit, no new file
      expect(releaseTags(source)).toEqual(["v0.3.0"]);
      expect(runGit(["rev-parse", "HEAD"], source).trim()).toBe(headBefore);
      expect(runGit(["status", "--porcelain"], source).trim()).toBe("");
      // the clone has no remote to push to
      expect(runGit(["remote"], join(work, "repo")).trim()).toBe("");
    } finally {
      releases.cleanup();
    }
    expect(existsSync(work)).toBe(false);
  });

  test("story 6.4: with a migration, B is a minor release of the drill brick that adds exactly that additive migration (in the clone only)", () => {
    const source = fixtureSource();
    const work = mkdtempSync(join(tmpdir(), "px-drill-work-"));
    dirs.push(work);
    const releases = prepareUpgradeReleases({ repoRoot: source, workDir: work, migration: rollbackDrillMigration });
    try {
      const from = catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version;
      const aMigrations = releases.a.catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.migrations;
      const expected = rollbackDrillMigration(aMigrations.length + 1);
      expect(releases.migration).toEqual(expected);
      expect(releases.b.brickVersion).toBe(bumpVersion(from, "minor"));
      expect(releases.snapshotDiff).toEqual([{ id: UPGRADE_DRILL_BRICK, from, to: bumpVersion(from, "minor"), sourceChanged: true }]);
      // B's catalog lists the migration after the brick's own and carries its SQL; A's does not
      expect(releases.b.catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.migrations).toEqual([...aMigrations, expected.file]);
      expect(releases.b.catalog.bricks[UPGRADE_DRILL_BRICK]!.files[expected.file]).toBe(expected.sql);
      expect(aMigrations).not.toContain(expected.file);
      expect(existsSync(join(releases.a.root, "bricks", UPGRADE_DRILL_BRICK, expected.file))).toBe(false);
      // (a checkout may turn line endings into CRLF; the catalog normalises them)
      expect(readFileSync(join(releases.b.root, "bricks", UPGRADE_DRILL_BRICK, expected.file), "utf8").replace(/\r\n/g, "\n")).toBe(expected.sql);
      // the in-memory catalog the offline drill uses is the same brick entry the clone's release builds
      const inMemory = catalogWithMigration(releases.a.catalog, UPGRADE_DRILL_BRICK, releases.b.brickVersion, expected).bricks[UPGRADE_DRILL_BRICK]!;
      expect(inMemory.manifest.migrations).toEqual(releases.b.catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.migrations);
      expect(inMemory.files).toEqual(releases.b.catalog.bricks[UPGRADE_DRILL_BRICK]!.files);
      expect(expected.sql).toMatch(/ADD COLUMN rollback_drill_note TEXT;/);
      expect(releaseTags(source)).toEqual(["v0.3.0"]);
    } finally {
      releases.cleanup();
    }
  });

  test("a failure while cutting removes the clone", () => {
    const source = fixtureSource();
    const work = mkdtempSync(join(tmpdir(), "px-drill-work-"));
    dirs.push(work);
    expect(() => prepareUpgradeReleases({ repoRoot: source, workDir: work, brick: "no-such-brick" })).toThrow();
    expect(existsSync(work)).toBe(false);
  });
});

describe("bumpBrickRelease and catalogWithVersion", () => {
  test("a patch release changes the manifest, package.json and CHANGELOG, and rebuilds the tree's catalog", () => {
    const source = fixtureSource();
    const before = buildCatalog(source).catalogVersion;
    const next = bumpBrickRelease(source, "feature-flags", "patch", "a test patch");
    const pkg = JSON.parse(readFileSync(join(source, "bricks", "feature-flags", "package.json"), "utf8")) as { version: string };
    expect(pkg.version).toBe(next);
    const built = readFileSync(join(source, "packages", "assembler", "catalog.generated.ts"), "utf8");
    expect(built).toBe(renderCatalogSource(buildCatalog(source)));
    expect(buildCatalog(source).catalogVersion).not.toBe(before);
  });

  test("catalogWithVersion copies; the base catalog is unchanged", () => {
    const original = catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version;
    const copy = catalogWithVersion(catalog, UPGRADE_DRILL_BRICK, "9.0.0");
    expect(copy.bricks[UPGRADE_DRILL_BRICK]!.manifest.version).toBe("9.0.0");
    expect(catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version).toBe(original);
    expect(() => catalogWithVersion(catalog, "no-such-brick", "1.0.0")).toThrow();
  });
});

describe("releaseBundler", () => {
  const lockFiles = (version: string) => ({
    "project.json": JSON.stringify({
      bricks: [
        { id: UPGRADE_DRILL_BRICK, version },
        { id: "core-auth", version: catalog.bricks["core-auth"]!.manifest.version },
      ],
    }),
  });
  const a = { tag: "vA", root: "/trees/a", catalog };
  const b = { tag: "vB", root: "/trees/b", catalog: catalogWithVersion(catalog, UPGRADE_DRILL_BRICK, "9.9.9") };

  test("bundles each build from the release whose catalog holds its lock's versions", async () => {
    const used: string[] = [];
    const bundle = releaseBundler([a, b], async (_input, root) => {
      used.push(root);
      return { code: root };
    });
    await bundle({ project: "p", envName: "preview", files: lockFiles(catalog.bricks[UPGRADE_DRILL_BRICK]!.manifest.version) });
    await bundle({ project: "p", envName: "production", files: lockFiles("9.9.9") });
    expect(used).toEqual(["/trees/a", "/trees/b"]);
  });

  test("refuses a build no release holds (the simulated major, a stray build): nothing is bundled", async () => {
    let called = false;
    const bundle = releaseBundler([a, b], async () => {
      called = true;
      return { code: "" };
    });
    await expect(bundle({ project: "p", envName: "preview", files: lockFiles("10.0.0") })).rejects.toThrow(/no release of the drill/);
    await expect(bundle({ project: "p", envName: "preview", files: {} })).rejects.toThrow(/no lock/);
    expect(called).toBe(false);
  });
});
