// release:check (story 0.12, R54): fails when live evidence is stale for a release and the README's generated "What
// works today" section does not label it so. Story 0.13 runs it when tagging a release.
//
// A run is stale for a release when it started before the release's day (the `## [x.y.z] - YYYY-MM-DD` heading of
// CHANGELOG.md, start of that day, UTC): the same predicate (`isStale`) the README generator labels with, so a run from
// the release day itself is current in both (story 6.7).
//
// Usage: node scripts/release-check.ts [--root <dir>] [--ref <revision>]
//   --ref  the commit being released (default HEAD); the newest release in its CHANGELOG.md is the cut-off
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractWhatWorks } from "./generate-readme.ts";
import { isStale, latestReleaseFromChangelog, loadLiveRuns, staleLabel } from "./lib/live-evidence.ts";
import type { LiveRunInfo, ReleaseRef } from "./lib/live-evidence.ts";

const repoRoot = resolve(import.meta.dirname, "..");

export const LIVE_EVIDENCE_HEADING = "### Live evidence";

/** Lines of the generated section's "Live evidence" subsection only (up to the next heading), never the hypotheses table. */
export function liveEvidenceLines(readme: string): string[] {
  const section = extractWhatWorks(readme.replace(/\r\n/g, "\n"));
  if (!section) return [];
  const lines = section.split("\n");
  const start = lines.findIndex((l) => l.trim() === LIVE_EVIDENCE_HEADING);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,6}\s/.test(l) || l.startsWith("<!--"));
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * Live runs that are stale for a release of day `releaseDay` (`isStale`: started before that day, or with no run
 * timestamp) and are not labelled "stale (run YYYY-MM-DD)" on their row of the README's generated section. A missing row
 * or section counts as unlabelled. Without a release day, only runs with no timestamp are stale.
 */
export function findUnlabelledLiveEvidence(readme: string, runs: readonly LiveRunInfo[], releaseDay: string | undefined): string[] {
  const liveTable = liveEvidenceLines(readme);
  const problems: string[] = [];
  for (const run of runs) {
    if (!isStale(run.runTimestamp, releaseDay)) continue;
    const row = liveTable.find((line) => line.startsWith(`| ${run.key} |`));
    if (!row || !row.includes(staleLabel(run.runDate))) {
      problems.push(
        `${run.key} (${run.file}) ran ${run.runTimestamp ?? "at an unknown time"}, before the release (${releaseDay ?? "no release"}), and the README does not label it "${staleLabel(run.runDate)}"`,
      );
    }
  }
  return problems;
}

/** The newest release in CHANGELOG.md at `ref` (git show), or undefined when the file or a release heading is missing. */
function releaseAt(root: string, ref: string): ReleaseRef | undefined | null {
  try {
    const text = execFileSync("git", ["show", `${ref}:CHANGELOG.md`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return latestReleaseFromChangelog(text);
  } catch {
    return null;
  }
}

export function runReleaseCheckCli(argv: string[] = process.argv.slice(2)): number {
  let targetRoot = repoRoot;
  let ref = "HEAD";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--root" && argv[i + 1]) {
      targetRoot = resolve(argv[i + 1]!);
      i += 1;
    } else if (argv[i] === "--ref" && argv[i + 1]) {
      ref = argv[i + 1]!;
      i += 1;
    }
  }
  let release = releaseAt(targetRoot, ref);
  if (release === null) release = releaseAt(repoRoot, ref);
  if (release === null) {
    console.error(`release:check FAILED: cannot read CHANGELOG.md at ${ref}`);
    return 2;
  }
  const readmePath = join(targetRoot, "README.md");
  if (!existsSync(readmePath)) {
    console.error(`release:check FAILED: README.md does not exist at ${readmePath}`);
    return 2;
  }
  const problems = findUnlabelledLiveEvidence(readFileSync(readmePath, "utf8"), loadLiveRuns(targetRoot), release?.date);
  const which = release ? `${release.version} (${release.date}, the newest release in CHANGELOG.md at ${ref})` : `${ref} (its CHANGELOG.md has no release)`;
  if (problems.length > 0) {
    console.error(`release:check FAILED: live evidence older than release ${which} is not labelled stale:`);
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }
  console.log(`release:check passed: every live run older than release ${which} is labelled stale in README.md.`);
  return 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  process.exit(runReleaseCheckCli());
}
