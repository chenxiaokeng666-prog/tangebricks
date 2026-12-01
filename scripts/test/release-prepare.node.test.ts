import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildCatalog, renderCatalogSource } from "../build-catalog.ts";
import { checkReadme } from "../generate-readme.ts";
import { latestReleaseFromChangelog, readIntegrity } from "../lib/live-evidence.ts";
import { checkPreparedRelease, moveUnreleased, renderEvidenceSnapshot } from "../lib/release-notes.ts";
import type { EvidenceSnapshot } from "../lib/release-notes.ts";
import { prepareRelease } from "../release-prepare.ts";
import { cutRelease, releaseTags, runGit } from "../release.ts";

// Story 6.7: `pnpm release:prepare` (notes and evidence snapshot) and `pnpm release` committing them. Every test runs in
// its own throwaway repository under the OS temp folder, never in this one; nothing is pushed (no remote).

const repoRoot = resolve(import.meta.dirname, "..", "..");
const BRICK = "audit-trail";
const OTHER = "feature-flags";
const DATE = "2026-12-01";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// No tag is ever made in this repository by these tests.
let realTags: string[] = [];
beforeAll(() => {
  realTags = releaseTags(repoRoot);
});
afterAll(() => {
  expect(releaseTags(repoRoot)).toEqual(realTags);
  expect(runGit(["tag", "--list", "v0.3.1", "v0.4.0"], repoRoot).trim()).toBe("");
});

const CHANGELOG = `# Changelog

All notable changes.

## [Unreleased]

### Story 9.9: a fixture story

- something the owner wrote.

## [0.3.0] - 2026-11-24

- the older release.
`;

/**
 * A throwaway repository: two real bricks, their catalog, a CHANGELOG.md with an Unreleased section, and (withEvidence)
 * the real README, hypotheses.json and evidence the README's generated section and the evidence snapshot read. Tagged
 * v0.3.0 without a release snapshot, as the real v0.3.0 is.
 */
function fixtureRepo(withEvidence = false): string {
  const root = mkdtempSync(join(tmpdir(), "px-release-prepare-"));
  dirs.push(root);
  for (const id of [BRICK, OTHER]) {
    cpSync(join(repoRoot, "bricks", id), join(root, "bricks", id), {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|dist|coverage)([\\/]|$)/.test(src),
    });
  }
  mkdirSync(join(root, "packages", "assembler"), { recursive: true });
  writeFileSync(join(root, "packages", "assembler", "catalog.generated.ts"), renderCatalogSource(buildCatalog(root)));
  writeFileSync(join(root, "CHANGELOG.md"), CHANGELOG);
  if (withEvidence) {
    for (const file of ["README.md", "hypotheses.json", "evidence/verdicts.json", "evidence/brick-tiers.json", "evidence/cross-tenant-fuzz.json"]) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      cpSync(join(repoRoot, file), join(root, file));
    }
    cpSync(join(repoRoot, "evidence", "deployed"), join(root, "evidence", "deployed"), { recursive: true });
  }
  runGit(["init", "-q", "-b", "main"], root);
  runGit(["config", "user.name", "Release Test"], root);
  runGit(["config", "user.email", "release-test@tangebricks.test"], root);
  runGit(["config", "core.autocrlf", "false"], root);
  runGit(["add", "-A"], root);
  runGit(["commit", "-q", "-m", "fixture"], root);
  runGit(["tag", "-a", "v0.3.0", "-m", "an older release, cut before pnpm release existed"], root);
  return root;
}

/** A new version of `id` (patch or minor) with its own CHANGELOG entry, catalog rebuilt, committed. */
function bumpBrick(root: string, id: string, kind: "patch" | "minor", title: string): { from: string; to: string } {
  const manifestPath = join(root, "bricks", id, "brick.manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { version: string };
  const [a, b, c] = manifest.version.split(".").map(Number) as [number, number, number];
  const to = kind === "patch" ? `${a}.${b}.${c + 1}` : `${a}.${b + 1}.0`;
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: to }, null, 2) + "\n");
  const changelogPath = join(root, "bricks", id, "CHANGELOG.md");
  const changelog = readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
  writeFileSync(changelogPath, changelog.replace(/^(# [^\n]*\n\n)/, `$1## ${to} — ${title}\n\n### Fixed\n\n- ${title}, in detail.\n\n`));
  writeFileSync(join(root, "packages", "assembler", "catalog.generated.ts"), renderCatalogSource(buildCatalog(root)));
  runGit(["commit", "-q", "-am", `${id} ${to}`], root);
  return { from: manifest.version, to };
}

const status = (root: string) => runGit(["status", "--porcelain", "--untracked-files=all"], root).split(/\r?\n/).filter(Boolean).sort();
const readEvidence = (root: string, release: string) =>
  JSON.parse(readFileSync(join(root, "releases", `${release}.evidence.json`), "utf8")) as EvidenceSnapshot;

describe("release:prepare then release (in a throwaway repository)", () => {
  test("a patch release: Unreleased moves into the release, the Bricks section quotes the changed brick, nothing is committed", () => {
    const root = fixtureRepo();
    const head = runGit(["rev-parse", "HEAD"], root).trim();
    const { from, to } = bumpBrick(root, BRICK, "patch", "a patch fix");
    const headAfterBump = runGit(["rev-parse", "HEAD"], root).trim();
    expect(headAfterBump).not.toBe(head);

    const res = prepareRelease({ root, bump: "patch", date: DATE });
    expect(res.release).toBe("v0.3.1");
    expect(res.written).toEqual(["CHANGELOG.md", "releases/v0.3.1.evidence.json"]);
    // nothing committed or tagged: the owner reviews the files first
    expect(runGit(["rev-parse", "HEAD"], root).trim()).toBe(headAfterBump);
    expect(releaseTags(root)).toEqual(["v0.3.0"]);
    expect(status(root)).toEqual([" M CHANGELOG.md", "?? releases/v0.3.1.evidence.json"]);

    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    // a fresh, empty Unreleased, then the release with the moved content, then the older release
    expect(changelog).toContain("## [Unreleased]\n\n## [0.3.1] - 2026-12-01\n\n### Story 9.9: a fixture story\n\n- something the owner wrote.\n\n### Bricks\n");
    expect(changelog.indexOf("## [0.3.1]")).toBeLessThan(changelog.indexOf("## [0.3.0] - 2026-11-24"));
    expect(changelog.match(/Story 9\.9/g)).toHaveLength(1);
    expect(latestReleaseFromChangelog(changelog)).toEqual({ version: "0.3.1", date: DATE });
    // the Bricks section: exactly the brick that moved, from the v0.3.0 tree (it has no snapshot), quoting its changelog
    const bricks = res.notes.slice(res.notes.indexOf("### Bricks"));
    expect(bricks).toContain("1 brick changed version since v0.3.0 (the brick manifests at that tag, which has no release snapshot)");
    expect(bricks).toContain(`#### ${BRICK} ${from} → ${to}`);
    expect(bricks).toContain(`> **${to}** — a patch fix\n>\n> ### Fixed\n>\n> - a patch fix, in detail.`);
    expect(bricks).not.toContain(OTHER);
    expect(bricks).not.toContain(`> **${from}**`);

    // an evidence snapshot is written (this fixture has no evidence: recorded as absent, and the freshness check fails)
    const evidence = readEvidence(root, "v0.3.1");
    expect(evidence).toMatchObject({ release: "v0.3.1", date: DATE, preparedOn: { commit: headAfterBump } });
    expect(evidence.verdicts).toEqual({ file: "evidence/verdicts.json", inputsHash: null, verdicts: null });
    expect(evidence.liveEvidence.results).toEqual([]);
    expect(evidence.freshness.passed).toBe(false);

    // release commits the catalog snapshot with the prepared files, and tags
    const cut = cutRelease({ root, bump: "patch" });
    expect(cut).toMatchObject({ release: "v0.3.1", committed: true, tagged: true });
    expect(status(root)).toEqual([]);
    expect(runGit(["show", "--name-only", "--format=", "v0.3.1^{commit}"], root).split(/\r?\n/).filter(Boolean).sort()).toEqual([
      "CHANGELOG.md",
      "releases/v0.3.1.evidence.json",
      "releases/v0.3.1.json",
    ]);
    expect(runGit(["show", "v0.3.1:releases/v0.3.1.evidence.json"], root)).toBe(renderEvidenceSnapshot(evidence));
    expect(runGit(["log", "-1", "--format=%B"], root)).toMatch(/Signed-off-by: Release Test/);
    expect(runGit(["remote"], root).trim()).toBe("");
  });

  test("a minor release after it: the Bricks section reads the previous release's snapshot; an empty Unreleased moves nothing", () => {
    const root = fixtureRepo();
    bumpBrick(root, BRICK, "patch", "a patch fix");
    prepareRelease({ root, bump: "patch", date: "2026-12-01" });
    cutRelease({ root, bump: "patch" });
    const { from, to } = bumpBrick(root, OTHER, "minor", "a new setting");

    const res = prepareRelease({ root, date: "2026-12-02" });
    expect(res.release).toBe("v0.4.0");
    expect(res.notes).toBe(
      [
        "## [0.4.0] - 2026-12-02",
        "",
        "### Bricks",
        "",
        "1 brick changed version since v0.3.1 (its release snapshot, releases/v0.3.1.json). Each quotes its own CHANGELOG.md for the versions it gained.",
        "",
        `#### ${OTHER} ${from} → ${to}`,
        "",
        `> **${to}** — a new setting\n>\n> ### Fixed\n>\n> - a new setting, in detail.`,
      ].join("\n"),
    );
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## [Unreleased]\n\n## [0.4.0] - 2026-12-02\n\n### Bricks\n");
    expect(changelog.indexOf("## [0.4.0]")).toBeLessThan(changelog.indexOf("## [0.3.1] - 2026-12-01"));
    expect(cutRelease({ root })).toMatchObject({ release: "v0.4.0", tagged: true });
    expect(releaseTags(root)).toEqual(["v0.3.0", "v0.3.1", "v0.4.0"]);
    expect(status(root)).toEqual([]);
  });

  test("release refuses without prepared output, and with stale or edited prepared output", () => {
    const root = fixtureRepo();
    bumpBrick(root, BRICK, "patch", "a patch fix");
    // never prepared
    expect(() => cutRelease({ root, bump: "patch" })).toThrow(/v0\.3\.1 is not prepared:[\s\S]*release:prepare was not run for v0\.3\.1/);
    expect(() => cutRelease({ root, bump: "patch", dryRun: true })).toThrow(/release:prepare was not run/);
    // prepared for another version
    prepareRelease({ root, version: "0.5.0", date: DATE });
    expect(() => cutRelease({ root, version: "0.4.0" })).toThrow(/uncommitted changes besides/);
    runGit(["checkout", "--", "CHANGELOG.md"], root);
    rmSync(join(root, "releases"), { recursive: true });

    // prepared, then a new commit lands: stale
    prepareRelease({ root, bump: "patch", date: DATE });
    expect(() => prepareRelease({ root, bump: "patch", date: DATE })).toThrow(/looks prepared already/);
    runGit(["stash", "push", "-q", "--include-untracked"], root);
    bumpBrick(root, OTHER, "patch", "another fix");
    runGit(["stash", "pop", "-q"], root);
    expect(() => cutRelease({ root, bump: "patch" })).toThrow(
      /is stale: preparedOn.* from what the tree gives now \(prepared on [0-9a-f]{40}, HEAD is now [0-9a-f]{40}\)/,
    );

    // prepared again on the new HEAD: the evidence snapshot edited by hand is refused
    runGit(["checkout", "--", "CHANGELOG.md"], root);
    rmSync(join(root, "releases"), { recursive: true });
    prepareRelease({ root, bump: "patch", date: DATE });
    expect(checkPreparedRelease(root, "v0.3.1", runGit)).toEqual([]);
    const path = join(root, "releases", "v0.3.1.evidence.json");
    const evidence = readEvidence(root, "v0.3.1");
    writeFileSync(path, renderEvidenceSnapshot({ ...evidence, freshness: { ...evidence.freshness, passed: true, problems: [] } }));
    expect(() => cutRelease({ root, bump: "patch" })).toThrow(/is stale: freshness differs/);
    // a CHANGELOG without the release section is not prepared
    writeFileSync(path, renderEvidenceSnapshot(evidence));
    runGit(["checkout", "--", "CHANGELOG.md"], root);
    expect(() => cutRelease({ root, bump: "patch" })).toThrow(/CHANGELOG\.md has no "## \[0\.3\.1\] - <date>" section/);
    expect(releaseTags(root)).toEqual(["v0.3.0"]);
    expect(existsSync(join(root, "releases", "v0.3.1.json"))).toBe(false);
  });

  test("release:prepare refuses a dirty tree, a CHANGELOG without Unreleased, and another branch", () => {
    const root = fixtureRepo();
    writeFileSync(join(root, "stray.txt"), "x");
    expect(() => prepareRelease({ root })).toThrow(/clean tree[\s\S]*stray\.txt/);
    rmSync(join(root, "stray.txt"));
    writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## [0.3.0] - 2026-11-24\n");
    runGit(["commit", "-q", "-am", "no unreleased"], root);
    expect(() => prepareRelease({ root })).toThrow(/no "## \[Unreleased\]" section/);
    runGit(["checkout", "-q", "-b", "story/x"], root);
    expect(() => prepareRelease({ root })).toThrow(/cut from main/);
    expect(status(root)).toEqual([]);
    expect(() => moveUnreleased(CHANGELOG, "v0.3.0", DATE, "### Bricks")).toThrow(/already has a section for 0\.3\.0/);
  });

  test("a dry run writes nothing", () => {
    const root = fixtureRepo();
    const res = prepareRelease({ root, dryRun: true, date: DATE });
    expect(res.written).toEqual([]);
    expect(res.notes).toContain("## [0.4.0] - 2026-12-01");
    expect(status(root)).toEqual([]);
  });
});

describe("the evidence snapshot (with the real evidence, in a throwaway repository)", () => {
  test("holds the verdicts, the live evidence index and the freshness result; the README section is regenerated; deterministic apart from the date", () => {
    const root = fixtureRepo(true);
    const verdicts = JSON.parse(readFileSync(join(root, "evidence", "verdicts.json"), "utf8")) as { inputsHash: string; verdicts: unknown };
    const integrity = readIntegrity(root)!;

    // two dates after every run (so the README labels the same runs stale): only the date differs
    const a = prepareRelease({ root, dryRun: true, date: "2099-01-01" });
    const b = prepareRelease({ root, dryRun: true, date: "2099-02-01" });
    expect(renderEvidenceSnapshot({ ...b.evidence, date: a.evidence.date })).toBe(renderEvidenceSnapshot(a.evidence));
    expect(a.evidence.verdicts).toEqual({ file: "evidence/verdicts.json", inputsHash: verdicts.inputsHash, verdicts: verdicts.verdicts });
    expect(a.evidence.liveEvidence.results.map((r) => r.file)).toEqual(Object.keys(integrity.files).sort());
    for (const r of a.evidence.liveEvidence.results) {
      expect(r.sha256).toBe(integrity.files[r.file]!.sha256);
      expect(r.commandStartedAt).toBe(integrity.files[r.file]!.runTimestamp);
    }
    expect(a.evidence.liveEvidence.integrityErrors).toEqual([]);
    expect(a.evidence.freshness.runs.map((r) => r.key)).toEqual(["H5 (hosted)", "H9 (deployed)", "H10", "H11", "H12"]);

    // The README's staleness reference is the newest release by date. Dated before the runs of 2026-12-01, the README
    // calls those current, yet they predate the cut-off (HEAD's commit): each is listed as a problem, not hidden.
    const early = prepareRelease({ root, dryRun: true, version: "0.3.1", date: "2026-11-25" });
    const unlabelled = early.evidence.freshness.runs.filter((r) => r.predatesCutoff && !r.labelledStale);
    expect(unlabelled.length).toBeGreaterThan(0);
    expect(early.evidence.freshness.passed).toBe(false);
    expect(early.evidence.freshness.problems).toHaveLength(unlabelled.length);
    for (const run of unlabelled) expect(early.evidence.freshness.problems.some((p) => p.startsWith(`${run.key} (${run.file})`))).toBe(true);

    // A release dated after every run: the regenerated README labels each one stale, and the check passes.
    const res = prepareRelease({ root, version: "0.3.1", date: "2099-01-01" });
    expect(res.written).toEqual(["CHANGELOG.md", "README.md", "releases/v0.3.1.evidence.json"]);
    expect(res.evidence.freshness).toMatchObject({ passed: true, problems: [] });
    expect(res.evidence.freshness.runs.every((r) => r.predatesCutoff && r.labelledStale)).toBe(true);
    expect(checkReadme(root)).toEqual([]);
    expect(readFileSync(join(root, "README.md"), "utf8")).toContain("(0.3.1, 2099-01-01)");

    // a README edited after preparing is refused; regenerated, the release commits all three prepared files
    const readme = readFileSync(join(root, "README.md"), "utf8");
    writeFileSync(join(root, "README.md"), readme.replace("(0.3.1, 2099-01-01)", "(0.3.1, 2099-01-02)"));
    expect(() => cutRelease({ root, version: "0.3.1" })).toThrow(/README\.md's generated section does not match/);
    writeFileSync(join(root, "README.md"), readme);
    cutRelease({ root, version: "0.3.1" });
    expect(runGit(["show", "--name-only", "--format=", "v0.3.1^{commit}"], root).split(/\r?\n/).filter(Boolean).sort()).toEqual([
      "CHANGELOG.md",
      "README.md",
      "releases/v0.3.1.evidence.json",
      "releases/v0.3.1.json",
    ]);
    expect(status(root)).toEqual([]);
  });
});
