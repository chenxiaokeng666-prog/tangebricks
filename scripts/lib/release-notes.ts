/**
 * Release notes and the evidence snapshot of a release (story 6.7). `pnpm release:prepare` (scripts/release-prepare.ts)
 * writes them; `pnpm release` (scripts/release.ts) refuses a release whose prepared files are missing or stale, and
 * commits them with the catalog snapshot.
 *
 * - Notes: the root CHANGELOG.md's `## [Unreleased]` content moves into a new `## [x.y.z] - YYYY-MM-DD` section (the
 *   heading form the README's staleness reference reads, `latestReleaseFromChangelog`), with a "Bricks" subsection: each
 *   brick whose version changed since the previous release, quoting the brick's own CHANGELOG.md for the versions it
 *   gained (parsed by `parseChangelog`, the same parser `pnpm catalog:build` uses). A fresh, empty Unreleased is left.
 * - README: the generated "What works today" section judges staleness against the newest release in CHANGELOG.md, so a
 *   new release heading changes it; it is regenerated with the generator (`renderWhatWorks`), never by hand.
 * - Evidence snapshot `releases/v0.x.y.evidence.json`: evidence/verdicts.json's verdicts and inputsHash, the live
 *   evidence index of evidence/deployed/integrity.json (each live result file, its sha256 and its commandStartedAt) and
 *   the release:check freshness result at preparation time, stale runs listed. Deterministic apart from its date: the
 *   same commit and tree give the same file.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { changelogExcerpt, parseChangelog } from "../../packages/assembler/src/upgrade-review.ts";
import { compare as compareVersions } from "../../packages/assembler/src/semver.ts";
import { applyWhatWorks, extractWhatWorks, loadReadmeInputs, renderWhatWorks } from "../generate-readme.ts";
import { findUnlabelledLiveEvidence, liveEvidenceLines } from "../release-check.ts";
import type { GitRunner } from "../release.ts";
import { INTEGRITY_REL, checkLiveIntegrity, isStale, latestReleaseFromChangelog, loadLiveRuns, readIntegrity, staleLabel } from "./live-evidence.ts";

export const CHANGELOG_FILE = "CHANGELOG.md";
export const README_FILE = "README.md";
const VERDICTS_REL = "evidence/verdicts.json";
const UNRELEASED = /^##\s*\[?Unreleased\]?\s*$/i;

/** The evidence snapshot of a release, relative to the repository root. */
export const evidenceSnapshotFile = (release: string) => `releases/${release}.evidence.json`;

const lf = (text: string) => text.replace(/\r\n/g, "\n");
const bare = (release: string) => release.replace(/^v/, "");

/** Brick id to version and folder, from the manifests under bricks/ in the working tree. */
export function brickVersions(root: string): Map<string, { version: string; dir: string }> {
  const out = new Map<string, { version: string; dir: string }>();
  const bricksDir = join(root, "bricks");
  if (!existsSync(bricksDir)) return out;
  for (const dir of readdirSync(bricksDir).sort()) {
    const path = join(bricksDir, dir, "brick.manifest.json");
    if (!existsSync(path)) continue;
    const manifest = JSON.parse(readFileSync(path, "utf8")) as { id: string; version: string };
    out.set(manifest.id, { version: manifest.version, dir });
  }
  return out;
}

export interface PreviousRelease {
  tag: string;
  /**
   * Where the versions were read: the tag's release snapshot; or its brick manifests, because the tag has no snapshot (cut
   * before `pnpm release` existed) or because its snapshot cannot be read.
   */
  source: "snapshot" | "tree" | "unreadable-snapshot";
  versions: Map<string, string>;
}

/** The brick versions of release `tag`: its releases/<tag>.json at the tag, else the brick manifests in the tag's tree. */
export function previousReleaseVersions(root: string, tag: string, git: GitRunner): PreviousRelease {
  let text: string | undefined;
  try {
    text = git(["show", `${tag}:releases/${tag}.json`], root);
  } catch {
    // no snapshot in that tag: read its manifests below
  }
  let source: PreviousRelease["source"] = "tree";
  if (text !== undefined) {
    try {
      const snapshot = JSON.parse(text) as { bricks?: Array<{ id?: unknown; version?: unknown }> };
      const bricks = snapshot.bricks;
      if (Array.isArray(bricks) && bricks.every((b) => typeof b?.id === "string" && typeof b.version === "string"))
        return { tag, source: "snapshot", versions: new Map(bricks.map((b) => [b.id as string, b.version as string])) };
    } catch {
      // not JSON: an unreadable snapshot, below
    }
    source = "unreadable-snapshot";
  }
  const versions = new Map<string, string>();
  const manifests = git(["ls-tree", "-r", "--name-only", tag, "--", "bricks"], root)
    .split(/\r?\n/)
    .filter((p) => /^bricks\/[^/]+\/brick\.manifest\.json$/.test(p));
  for (const path of manifests) {
    const manifest = JSON.parse(git(["show", `${tag}:${path}`], root)) as { id: string; version: string };
    versions.set(manifest.id, manifest.version);
  }
  return { tag, source, versions };
}

interface BrickChange {
  id: string;
  from: string | null;
  to: string | null;
}

/** Bricks whose version differs between the previous release and now (added and removed bricks included), by id. */
function brickChanges(previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, { version: string }>): BrickChange[] {
  const ids = [...new Set([...previous.keys(), ...current.keys()])].sort();
  return ids.flatMap((id) => {
    const from = previous.get(id) ?? null;
    const to = current.get(id)?.version ?? null;
    return from === to ? [] : [{ id, from, to }];
  });
}

/**
 * A brick's changelog text as a blockquote. Two kinds of line could change the root CHANGELOG outside the quote, so
 * their first character is escaped: a link reference definition (`[x]: url`, which would define or override a link of
 * the whole file) and a line starting with `<` (an HTML block). Other raw HTML is left as written.
 */
const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => {
      if (!line.trim()) return ">";
      const safe = /^\s*\[[^\]]+\]:/.test(line) ? line.replace("[", "\\[") : /^\s*</.test(line) ? line.replace("<", "\\<") : line;
      return `> ${safe}`;
    })
    .join("\n");

/** The "### Bricks" subsection of a release's notes. */
export function renderBricksSection(
  root: string,
  previous: PreviousRelease | undefined,
  current: ReadonlyMap<string, { version: string; dir: string }>,
): string {
  const L: string[] = ["### Bricks", ""];
  if (!previous) {
    L.push("The first release: every brick at its version.", "");
    for (const [id, b] of [...current.entries()].sort(([a], [b2]) => (a < b2 ? -1 : 1))) L.push(`- ${id} ${b.version}`);
    return L.join("\n");
  }
  const from =
    previous.source === "snapshot"
      ? `${previous.tag} (its release snapshot, releases/${previous.tag}.json)`
      : previous.source === "unreadable-snapshot"
        ? `${previous.tag} (the brick manifests at that tag: its release snapshot, releases/${previous.tag}.json, is unreadable)`
        : `${previous.tag} (the brick manifests at that tag, which has no release snapshot)`;
  const changes = brickChanges(previous.versions, current);
  if (changes.length === 0) {
    L.push(`No brick changed its version since ${from}.`);
    return L.join("\n");
  }
  L.push(
    `${changes.length} brick${changes.length === 1 ? "" : "s"} changed version since ${from}. Each quotes its own CHANGELOG.md for the versions it gained.`,
  );
  for (const change of changes) {
    L.push("");
    if (change.to === null) {
      L.push(`#### ${change.id} ${change.from} → removed`);
      continue;
    }
    L.push(change.from === null ? `#### ${change.id} ${change.to} (new)` : `#### ${change.id} ${change.from} → ${change.to}`);
    const dir = current.get(change.id)!.dir;
    const changelogPath = join(root, "bricks", dir, "CHANGELOG.md");
    const changelog = existsSync(changelogPath) ? parseChangelog(readFileSync(changelogPath, "utf8"), Number.POSITIVE_INFINITY) : {};
    const downgrade = change.from !== null && compareVersions(change.to, change.from) < 0;
    const entries = downgrade ? [{ version: change.to, notes: changelog[change.to] ?? null }] : changelogExcerpt(changelog, change.from ?? "0.0.0", change.to);
    for (const entry of entries) {
      L.push("");
      const notes = entry.notes ?? `no notes for ${entry.version} in bricks/${dir}/CHANGELOG.md`;
      const [first = "", ...rest] = notes.split("\n");
      // a section whose heading has no title starts with its body (often a "### Added" heading): keep that in the body
      const lines = first && !first.startsWith("#") ? [`**${entry.version}** — ${first}`, ...rest] : [`**${entry.version}**`, "", first, ...rest];
      L.push(quote(lines.join("\n")));
    }
  }
  return L.join("\n");
}

/** The index in `lines` of the first `## ` heading outside a fenced code block, or -1. */
function nextLevelTwoHeading(lines: readonly string[]): number {
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]!)?.[1];
    if (marker) {
      if (fence === undefined) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence === undefined && /^##\s/.test(lines[i]!)) return i;
  }
  return -1;
}

const UNRELEASED_LINK = /^\[Unreleased\]:\s*(\S*?)compare\/(v?)[^\s/]+\.\.\.HEAD\s*$/i;

/**
 * CHANGELOG.md text with the Unreleased content moved into `## [x.y.z] - date` (followed by `bricksSection`) and a fresh,
 * empty Unreleased above it. A `[Unreleased]: <base>compare/vOLD...HEAD` link reference moves on to the new tag, and a
 * `[x.y.z]: <base>releases/tag/vx.y.z` reference is added below it. Throws when there is no Unreleased section, or the
 * release already has one.
 */
export function moveUnreleased(changelog: string, release: string, date: string, bricksSection: string): { text: string; section: string } {
  const lines = lf(changelog).split("\n");
  const start = lines.findIndex((l) => UNRELEASED.test(l));
  if (start < 0) throw new Error(`${CHANGELOG_FILE} has no "## [Unreleased]" section`);
  const version = bare(release);
  const versionHeading = new RegExp(`^##\\s*\\[?${version.replace(/\./g, "\\.")}\\]?(\\s|$)`);
  if (lines.some((l) => versionHeading.test(l))) throw new Error(`${CHANGELOG_FILE} already has a section for ${version}`);
  const rest = lines.slice(start + 1);
  const next = nextLevelTwoHeading(rest);
  const body = (next < 0 ? rest : rest.slice(0, next)).join("\n").trim();
  const after = next < 0 ? [] : rest.slice(next);
  const section = [`## [${version}] - ${date}`, "", ...(body ? [body, ""] : []), bricksSection].join("\n");
  const moved = [...lines.slice(0, start), "## [Unreleased]", "", section, "", ...after].join("\n");
  // the link references (usually at the end of the file); quoted brick text cannot hold one, its "[" is escaped
  const text = moved
    .split("\n")
    .flatMap((line) => {
      const link = UNRELEASED_LINK.exec(line);
      if (!link) return [line];
      const [, base, v] = link;
      return [`[Unreleased]: ${base}compare/${v}${version}...HEAD`, `[${version}]: ${base}releases/tag/${v}${version}`];
    })
    .join("\n");
  return { text: after.length > 0 ? text : `${text.trimEnd()}\n`, section };
}

/** The README text with its generated section rendered for `changelog`'s newest release, or undefined when it has none. */
export function releaseReadme(root: string, changelog: string): string | undefined {
  const path = join(root, README_FILE);
  if (!existsSync(path)) return undefined;
  const current = lf(readFileSync(path, "utf8"));
  if (extractWhatWorks(current) === undefined) return undefined;
  return applyWhatWorks(current, renderWhatWorks({ ...loadReadmeInputs(root), release: latestReleaseFromChangelog(changelog) }));
}

export interface EvidenceSnapshot {
  release: string;
  /** YYYY-MM-DD: the only part that is not derived from the commit and tree. */
  date: string;
  /** The commit the release was prepared on; `pnpm release` commits on top of it. */
  preparedOn: { commit: string; commitDate: string };
  verdicts: { file: string; inputsHash: string | null; verdicts: Record<string, unknown> | null };
  liveEvidence: {
    file: string;
    results: Array<{ file: string; sha256: string; commandStartedAt: string; status: string; note?: string }>;
    /** proof:check's integrity errors at preparation time (empty when every result file matches its entry). */
    integrityErrors: string[];
  };
  freshness: {
    check: "release:check";
    /**
     * The release's day (YYYY-MM-DD). A live run that started before it (or has no run timestamp) is stale and must be
     * labelled so in the README: `isStale`, the predicate both the README generator and release:check use.
     */
    cutoff: string;
    passed: boolean;
    runs: Array<{ key: string; file: string; commandStartedAt: string | null; predatesCutoff: boolean; labelledStale: boolean }>;
    /** release:check's failures: runs that predate the cut-off without a stale label in the README. */
    problems: string[];
  };
}

/**
 * The evidence snapshot of `release` for the tree in `root` at HEAD. `readme` is the README text the release will ship
 * (after regeneration); the freshness check reads its live-evidence table, with the release's day `date` as the cut-off.
 */
export function buildEvidenceSnapshot(root: string, release: string, date: string, readme: string | undefined, git: GitRunner): EvidenceSnapshot {
  const commit = git(["rev-parse", "HEAD"], root).trim();
  const commitDate = git(["log", "-1", "--format=%cI", "HEAD"], root).trim();
  const verdictsPath = join(root, VERDICTS_REL);
  const verdicts = existsSync(verdictsPath)
    ? (JSON.parse(readFileSync(verdictsPath, "utf8")) as { inputsHash?: string; verdicts?: Record<string, unknown> })
    : undefined;
  const integrity = readIntegrity(root);
  const results = Object.entries(integrity?.files ?? {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, e]) => ({ file, sha256: e.sha256, commandStartedAt: e.runTimestamp, status: e.status, ...(e.note ? { note: e.note } : {}) }));
  const runs = loadLiveRuns(root);
  const table = readme === undefined ? [] : liveEvidenceLines(readme);
  return {
    release,
    date,
    preparedOn: { commit, commitDate },
    verdicts: { file: VERDICTS_REL, inputsHash: verdicts?.inputsHash ?? null, verdicts: verdicts?.verdicts ?? null },
    liveEvidence: { file: INTEGRITY_REL, results, integrityErrors: checkLiveIntegrity(root) },
    freshness: (() => {
      const problems = findUnlabelledLiveEvidence(readme ?? "", runs, date);
      return {
        check: "release:check" as const,
        cutoff: date,
        passed: problems.length === 0,
        runs: runs.map((run) => {
          const row = table.find((line) => line.startsWith(`| ${run.key} |`));
          return {
            key: run.key,
            file: run.file,
            commandStartedAt: run.runTimestamp ?? null,
            predatesCutoff: isStale(run.runTimestamp, date),
            labelledStale: row !== undefined && row.includes(staleLabel(run.runDate)),
          };
        }),
        problems,
      };
    })(),
  };
}

export function renderEvidenceSnapshot(snapshot: EvidenceSnapshot): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

/**
 * Why the prepared files of `release` cannot be released (empty when they can): missing (release:prepare was not run
 * for this version), or stale (HEAD, the evidence or the README changed since, or a prepared file was edited).
 */
export function checkPreparedRelease(root: string, release: string, git: GitRunner): string[] {
  const rerun = `run pnpm release:prepare -- ${release} first`;
  const evidencePath = join(root, evidenceSnapshotFile(release));
  if (!existsSync(evidencePath)) return [`${evidenceSnapshotFile(release)} does not exist: release:prepare was not run for ${release}; ${rerun}`];
  const changelogPath = join(root, CHANGELOG_FILE);
  const changelog = existsSync(changelogPath) ? lf(readFileSync(changelogPath, "utf8")) : "";
  const version = bare(release).replace(/\./g, "\\.");
  const heading = new RegExp(`^##\\s*\\[${version}\\]\\s*-\\s*(\\d{4}-\\d{2}-\\d{2})\\s*$`, "m").exec(changelog);
  if (!heading) return [`${CHANGELOG_FILE} has no "## [${bare(release)}] - <date>" section: release:prepare was not run for ${release}; ${rerun}`];
  let prepared: EvidenceSnapshot;
  const text = lf(readFileSync(evidencePath, "utf8"));
  try {
    prepared = JSON.parse(text) as EvidenceSnapshot;
  } catch {
    return [`${evidenceSnapshotFile(release)} is not valid JSON; discard it and ${rerun}`];
  }
  if (prepared.release !== release || typeof prepared.date !== "string")
    return [`${evidenceSnapshotFile(release)} is not the evidence snapshot of ${release}; discard it and ${rerun}`];
  const problems: string[] = [];
  if (prepared.date !== heading[1])
    problems.push(`${evidenceSnapshotFile(release)} is dated ${prepared.date}, but ${CHANGELOG_FILE}'s section for ${bare(release)} is dated ${heading[1]}`);
  const readme = releaseReadme(root, changelog);
  const readmeOnDisk = existsSync(join(root, README_FILE)) ? lf(readFileSync(join(root, README_FILE), "utf8")) : undefined;
  if (readme !== undefined && readme !== readmeOnDisk)
    problems.push(`${README_FILE}'s generated section does not match the evidence and ${CHANGELOG_FILE}: it changed since release:prepare`);
  const expected = buildEvidenceSnapshot(root, release, prepared.date, readmeOnDisk, git);
  if (renderEvidenceSnapshot(expected) !== text) {
    const keys = (Object.keys(expected) as Array<keyof EvidenceSnapshot>).filter((k) => JSON.stringify(expected[k]) !== JSON.stringify(prepared[k]));
    const moved =
      prepared.preparedOn?.commit !== expected.preparedOn.commit
        ? ` (prepared on ${prepared.preparedOn?.commit ?? "an unknown commit"}, HEAD is now ${expected.preparedOn.commit})`
        : "";
    problems.push(
      `${evidenceSnapshotFile(release)} is stale: ${keys.join(", ") || "its text"} differ${keys.length === 1 ? "s" : ""} from what the tree gives now${moved}`,
    );
  }
  if (problems.length === 0) {
    // Up to date, but evidence that cannot be trusted is not released.
    if (prepared.liveEvidence.integrityErrors.length > 0)
      problems.push(
        `the live evidence fails its integrity check, so it is not released:\n${prepared.liveEvidence.integrityErrors.map((e) => `      ${e}`).join("\n")}`,
      );
    if (prepared.verdicts.verdicts === null)
      problems.push(`there are no verdicts (${prepared.verdicts.file} is missing), so there is nothing to release evidence of`);
    return problems;
  }
  let committedByHand = false;
  try {
    git(["cat-file", "-e", `HEAD:${evidenceSnapshotFile(release)}`], root);
    committedByHand = true;
  } catch {
    // not committed: the usual case
  }
  if (committedByHand)
    problems.push(
      `${evidenceSnapshotFile(release)} is committed (HEAD holds it): pnpm release commits the prepared files itself. If HEAD is a commit of only the prepared files, git reset HEAD~1 leaves them uncommitted again, as release:prepare wrote them; then run pnpm release again`,
    );
  problems.push(`discard the prepared files (git checkout -- ${CHANGELOG_FILE} ${README_FILE}; delete ${evidenceSnapshotFile(release)}) and ${rerun}`);
  return problems;
}

/** What `pnpm release` warns about, without refusing: the prepared freshness check failed (the evidence snapshot lists why). */
export function preparedReleaseWarnings(root: string, release: string): string[] {
  const path = join(root, evidenceSnapshotFile(release));
  if (!existsSync(path)) return [];
  const { freshness } = JSON.parse(readFileSync(path, "utf8")) as EvidenceSnapshot;
  if (freshness.passed) return [];
  return [
    `release:check FAILS for ${release}: ${freshness.problems.length} live run(s) older than ${freshness.cutoff} are not labelled stale in ${README_FILE}:`,
    ...freshness.problems.map((p) => `  - ${p}`),
  ];
}
