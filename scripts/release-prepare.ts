// pnpm release:prepare (story 6.7): the step before `pnpm release`. It writes a release's notes and evidence snapshot for
// the owner to review, and commits nothing:
//
// - CHANGELOG.md: the Unreleased content moves into a new `## [0.x.y] - YYYY-MM-DD` section, with a "Bricks" subsection
//   (each brick whose version changed since the previous release, quoting the brick's own CHANGELOG.md for the versions it
//   gained), and a fresh, empty Unreleased is left above it;
// - README.md: its generated "What works today" section, regenerated (its staleness reference is the newest release in
//   CHANGELOG.md, now this one);
// - releases/v0.x.y.evidence.json: the verdicts and inputsHash of evidence/verdicts.json, the live evidence index of
//   evidence/deployed/integrity.json and the release:check freshness result now, stale runs listed.
//
// `pnpm release` then commits these with the catalog snapshot and tags, and refuses when they are missing or stale. See
// scripts/lib/release-notes.ts and "Cutting a release" in CONTRIBUTING.md. Nothing is ever pushed or published.
//
//   pnpm release:prepare -- 0.4.0          the version to prepare (must be newer than every v0.x.y tag)
//   pnpm release:prepare -- --bump patch   or: the next patch (or minor, the default) after the newest v0.x.y tag
//   pnpm release:prepare -- --dry-run      print the notes and the evidence snapshot; nothing is written
//   pnpm release:prepare -- --allow-branch prepare on a branch other than main (refused by default)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ReleaseRefusal, assertCatalogBuilt, assertReleaseBranch, changedPaths, releaseTags, resolveRelease, runGit } from "./release.ts";
import type { GitRunner } from "./release.ts";
import {
  CHANGELOG_FILE,
  README_FILE,
  brickVersions,
  buildEvidenceSnapshot,
  evidenceSnapshotFile,
  moveUnreleased,
  previousReleaseVersions,
  releaseReadme,
  renderBricksSection,
  renderEvidenceSnapshot,
} from "./lib/release-notes.ts";
import type { EvidenceSnapshot } from "./lib/release-notes.ts";

const repoRoot = resolve(import.meta.dirname, "..");

export interface PrepareReleaseOptions {
  root?: string;
  version?: string;
  bump?: "minor" | "patch";
  dryRun?: boolean;
  allowBranch?: boolean;
  /** YYYY-MM-DD of the release (default: today, UTC). */
  date?: string;
  git?: GitRunner;
}

export interface PrepareReleaseResult {
  release: string;
  /** The new `## [0.x.y] - date` section of CHANGELOG.md. */
  notes: string;
  changelog: string;
  /** The regenerated README text, or undefined when the repository has no README with a generated section. */
  readme: string | undefined;
  readmeChanged: boolean;
  evidence: EvidenceSnapshot;
  written: string[];
}

/** Prepares `release` in `root`: the notes, the README section and the evidence snapshot. Nothing is committed. */
export function prepareRelease(options: PrepareReleaseOptions = {}): PrepareReleaseResult {
  const root = resolve(options.root ?? repoRoot);
  const git = options.git ?? runGit;
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ReleaseRefusal(`"${date}" is not a date (YYYY-MM-DD)`);
  const release = resolveRelease(root, options, git);
  if (!options.dryRun) {
    assertReleaseBranch(root, options.allowBranch, git);
    const dirty = changedPaths(root, git);
    if (dirty.length > 0) {
      const prepared = [CHANGELOG_FILE, README_FILE, evidenceSnapshotFile(release)].filter((f) => dirty.includes(f));
      const again =
        prepared.length > 0
          ? `\n${prepared.join(", ")} ${prepared.length === 1 ? "is a file" : "are files"} release:prepare writes (an earlier or interrupted run?); to prepare ${release} again, discard the prepared files first: git checkout -- ${CHANGELOG_FILE} ${README_FILE} and delete ${evidenceSnapshotFile(release)}`
          : "";
      throw new ReleaseRefusal(`release:prepare runs on a clean tree, and it has uncommitted changes:\n${dirty.join("\n")}${again}`);
    }
  }
  if (existsSync(join(root, evidenceSnapshotFile(release)))) throw new ReleaseRefusal(`${evidenceSnapshotFile(release)} already exists`);
  assertCatalogBuilt(root);
  const changelogPath = join(root, CHANGELOG_FILE);
  if (!existsSync(changelogPath)) throw new ReleaseRefusal(`${CHANGELOG_FILE} does not exist: the release notes are its Unreleased section`);

  const previousTag = releaseTags(root, git).at(-1);
  const previous = previousTag ? previousReleaseVersions(root, previousTag, git) : undefined;
  const bricks = renderBricksSection(root, previous, brickVersions(root));
  let moved: { text: string; section: string };
  try {
    moved = moveUnreleased(readFileSync(changelogPath, "utf8"), release, date, bricks);
  } catch (error) {
    throw new ReleaseRefusal((error as Error).message);
  }
  const readme = releaseReadme(root, moved.text);
  const readmePath = join(root, README_FILE);
  const readmeChanged = readme !== undefined && readme !== readFileSync(readmePath, "utf8").replace(/\r\n/g, "\n");
  const evidence = buildEvidenceSnapshot(root, release, date, readme, git);
  const result = { release, notes: moved.section, changelog: moved.text, readme, readmeChanged, evidence, written: [] as string[] };
  if (options.dryRun) return result;

  // Everything is built above. The evidence snapshot is written first, so an interrupted run always leaves it behind, and
  // release:prepare (dirty tree) and release (missing or stale notes) then say how to discard the files and start over.
  const evidencePath = join(root, evidenceSnapshotFile(release));
  mkdirSync(dirname(evidencePath), { recursive: true });
  writeFileSync(evidencePath, renderEvidenceSnapshot(evidence));
  result.written.push(evidenceSnapshotFile(release));
  writeFileSync(changelogPath, moved.text);
  result.written.push(CHANGELOG_FILE);
  if (readme !== undefined && readmeChanged) {
    writeFileSync(readmePath, readme);
    result.written.push(README_FILE);
  }
  return result;
}

function main(argv: string[]): number {
  const bumpAt = argv.indexOf("--bump");
  const bump = bumpAt >= 0 ? argv[bumpAt + 1] : undefined;
  if (bump !== undefined && bump !== "minor" && bump !== "patch") {
    console.error("--bump must be minor or patch");
    return 2;
  }
  const version = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--bump");
  try {
    const res = prepareRelease({
      ...(version ? { version } : {}),
      ...(bump ? { bump } : {}),
      dryRun: argv.includes("--dry-run"),
      allowBranch: argv.includes("--allow-branch"),
    });
    const fresh = res.evidence.freshness;
    const freshness = fresh.passed
      ? "release:check passes"
      : `release:check FAILS now (${fresh.problems.length} live run(s) predate ${fresh.cutoff} without a stale label; listed in the evidence snapshot)`;
    if (res.written.length === 0) {
      process.stdout.write(`${res.notes}\n\n`);
      process.stdout.write(renderEvidenceSnapshot(res.evidence));
      console.log(
        `dry run: ${res.release} would be prepared (${CHANGELOG_FILE}${res.readmeChanged ? `, ${README_FILE}` : ""}, ${evidenceSnapshotFile(res.release)}); nothing was written. ${freshness}.`,
      );
    } else {
      console.log(`${res.release} prepared: wrote ${res.written.join(", ")}. Nothing was committed. ${freshness}.`);
      console.log(`Review them, then cut the release: pnpm release -- ${res.release}`);
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
