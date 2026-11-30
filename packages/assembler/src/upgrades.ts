// Story 6.1: brick upgrades of a deployed project. What a deployed lock (the project.json of the last deploy) would move
// to under the current catalog, which of those moves need an acknowledgement or are refused, and whether the change
// between two assembled projects touches only the lock and generated files (nothing a user would merge by hand).
// Pure functions: no file, clock or network, and no brick known by name.
import { compare, parse } from "./semver.ts";
import type { Catalog, ProjectLock } from "./schemas.ts";

/** How a brick's version moves: within a major (patch, minor), across one (major), or backwards (downgrade). */
export type BrickUpgradeKind = "patch" | "minor" | "major" | "downgrade";

export interface BrickUpgrade {
  id: string;
  from: string;
  to: string;
  kind: BrickUpgradeKind;
}

/** The kind of move from one exact version to another; "same" when equal, null when either is not x.y.z. */
export function versionChangeKind(from: string, to: string): BrickUpgradeKind | "same" | null {
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return null;
  const cmp = compare(b, a);
  if (cmp === 0) return "same";
  if (cmp < 0) return "downgrade";
  if (b.major !== a.major) return "major";
  if (b.minor !== a.minor) return "minor";
  return "patch";
}

/** The acknowledgement a major move needs, as the assembler (`acknowledgeUpgrades`) and Studio's API take it: `<id>@<major>`. */
export function upgradeAckKey(id: string, to: string): string {
  return `${id}@${parse(to)?.major ?? to}`;
}

/** Whether `acks` acknowledges this major move (`<id>@<major>` or the exact `<id>@<x.y.z>`). */
export function isUpgradeAcknowledged(upgrade: Pick<BrickUpgrade, "id" | "to">, acks: readonly string[] = []): boolean {
  return acks.includes(upgradeAckKey(upgrade.id, upgrade.to)) || acks.includes(`${upgrade.id}@${upgrade.to}`);
}

export interface UpgradeReport {
  /** Every brick of the lock whose catalog version differs, in lock order. */
  bricks: BrickUpgrade[];
  /** True when at least one brick moves forward (patch, minor or major). */
  upgradeAvailable: boolean;
  /** The largest forward move ("patch" < "minor" < "major"), or null when nothing moves forward. */
  highest: Exclude<BrickUpgradeKind, "downgrade"> | null;
  /** The acknowledgement each major move needs (`<id>@<major>`). */
  requiresAcknowledgement: string[];
  /** Bricks the lock has at a newer version than the catalog: a deploy would downgrade them, and is refused. */
  downgrades: BrickUpgrade[];
  /** Bricks of the lock the catalog no longer has. */
  missing: string[];
}

const RANK: Record<Exclude<BrickUpgradeKind, "downgrade">, number> = { patch: 1, minor: 2, major: 3 };

/** Compares two brick version lists: what moves from `before` to `after` (bricks in only one of them are not moves). */
export function compareBrickVersions(
  before: ReadonlyArray<{ id: string; version: string }>,
  after: ReadonlyMap<string, string>,
): Pick<UpgradeReport, "bricks" | "missing"> {
  const bricks: BrickUpgrade[] = [];
  const missing: string[] = [];
  for (const b of before) {
    const to = after.get(b.id);
    if (to === undefined) {
      missing.push(b.id);
      continue;
    }
    const kind = versionChangeKind(b.version, to);
    if (kind === null || kind === "same") continue;
    bricks.push({ id: b.id, from: b.version, to, kind });
  }
  return { bricks, missing };
}

function report(parts: Pick<UpgradeReport, "bricks" | "missing">): UpgradeReport {
  const forward = parts.bricks.filter((b): b is BrickUpgrade & { kind: Exclude<BrickUpgradeKind, "downgrade"> } => b.kind !== "downgrade");
  const highest = forward.reduce<UpgradeReport["highest"]>((top, b) => (top === null || RANK[b.kind] > RANK[top] ? b.kind : top), null);
  return {
    bricks: parts.bricks,
    upgradeAvailable: forward.length > 0,
    highest,
    requiresAcknowledgement: forward.filter((b) => b.kind === "major").map((b) => upgradeAckKey(b.id, b.to)),
    downgrades: parts.bricks.filter((b) => b.kind === "downgrade"),
    missing: parts.missing,
  };
}

/** What the deployed lock would move to under `catalog`: per brick its from and to version and the kind of move. */
export function availableUpgrades(lock: ProjectLock | null | undefined, catalog: Catalog): UpgradeReport {
  const current = new Map(Object.entries(catalog.bricks).map(([id, entry]) => [id, entry.manifest.version]));
  return report(compareBrickVersions(lock?.bricks ?? [], current));
}

/** What moves between two locks (the deployed one and the one about to be deployed). */
export function lockUpgrades(previous: ProjectLock | null | undefined, next: ProjectLock | null | undefined): UpgradeReport {
  return report(compareBrickVersions(previous?.bricks ?? [], new Map((next?.bricks ?? []).map((b) => [b.id, b.version]))));
}

export interface UpgradeRefusal {
  code: "UPGRADE_MAJOR_REQUIRES_ACK" | "BRICK_DOWNGRADE_REFUSED";
  brick: string;
  from: string;
  to: string;
  /** For a major: the acknowledgement that allows it. */
  acknowledge?: string;
  message: string;
}

/**
 * Why deploying `next` over the deployed `previous` is refused: a major move nobody acknowledged, or a downgrade. A fresh
 * deploy (no previous lock) is never refused here.
 */
export function upgradeRefusals(
  previous: ProjectLock | null | undefined,
  next: ProjectLock | null | undefined,
  acknowledgeUpgrades: readonly string[] = [],
): UpgradeRefusal[] {
  if (!previous) return [];
  const out: UpgradeRefusal[] = [];
  for (const b of lockUpgrades(previous, next).bricks) {
    if (b.kind === "downgrade") {
      out.push({
        code: "BRICK_DOWNGRADE_REFUSED",
        brick: b.id,
        from: b.from,
        to: b.to,
        message: `brick "${b.id}" would move back from ${b.from} to ${b.to}; a deploy never downgrades a brick (roll the environment back instead)`,
      });
    } else if (b.kind === "major" && !isUpgradeAcknowledged(b, acknowledgeUpgrades)) {
      const acknowledge = upgradeAckKey(b.id, b.to);
      out.push({
        code: "UPGRADE_MAJOR_REQUIRES_ACK",
        brick: b.id,
        from: b.from,
        to: b.to,
        acknowledge,
        message: `brick "${b.id}" major upgrade from ${b.from} to ${b.to} requires explicit acknowledgement ("${acknowledge}")`,
      });
    }
  }
  return out;
}

/** The first line of every source file the assembler writes in full (see assemble.ts and its renderers). */
export const GENERATED_FILE_HEADERS: readonly string[] = [
  "// Assembled by @tangebricks/assembler",
  "// Emitted by @tangebricks/assembler",
  "// STUB IDENTITY.",
];
/**
 * Story 6.15 migration note: the headers the assembler wrote before the packages were renamed from @poc/* to
 * @tangebricks/*. A project assembled before the rename still carries them, so an upgrade still sees those files as generated.
 */
const PRE_RENAME_GENERATED_FILE_HEADERS: readonly string[] = ["// Assembled by @poc/assembler", "// Emitted by @poc/assembler"];
/** The project's lock: which brick versions and capabilities a build was assembled from. */
export const LOCK_FILE = "project.json";
/**
 * Files the assembler derives entirely from the catalog and the blueprint that cannot carry a comment header (JSON), or
 * that it renders without one. A user never writes them; the blueprint is what a user authors.
 */
const GENERATED_WITHOUT_HEADER = new Set(["package.json", "openapi.json", "mcp-tools.json", "src/entities.json", "src/workflows.json", "tail/src/index.ts"]);

/** "lock" (project.json), "generated" (written by the assembler in full) or "authored" (anything else, such as public/ assets). */
export function classifyAssembledFile(path: string, text: string | undefined): "lock" | "generated" | "authored" {
  if (path === LOCK_FILE) return "lock";
  // The project's static assets are the user's own page, carried through unchanged.
  if (path.startsWith("public/")) return "authored";
  if (text !== undefined && [...GENERATED_FILE_HEADERS, ...PRE_RENAME_GENERATED_FILE_HEADERS].some((h) => text.startsWith(h))) return "generated";
  if (GENERATED_WITHOUT_HEADER.has(path) || /^migrations\/[^/]+\.sql$/.test(path)) return "generated";
  return "authored";
}

export interface AssembledDiffEntry {
  path: string;
  change: "added" | "removed" | "modified";
  class: "lock" | "generated" | "authored";
}

export interface AssembledDiff {
  changed: AssembledDiffEntry[];
  lockChanged: boolean;
  /** Changed files that are neither the lock nor generated: a user would have to merge these by hand. */
  handMerged: string[];
  /** True when nothing but the lock and generated files changed. */
  ok: boolean;
}

/** The files that differ between two assembled projects, each classified; `ok` when none of them is hand-authored. */
export function diffAssembledProjects(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): AssembledDiff {
  const changed: AssembledDiffEntry[] = [];
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const was = before[path];
    const now = after[path];
    if (was === now) continue;
    const change = was === undefined ? "added" : now === undefined ? "removed" : "modified";
    // A file is generated only when both its versions are (a removed file is judged by what it was).
    const classes = [was, now].filter((t): t is string => t !== undefined).map((t) => classifyAssembledFile(path, t));
    const cls = classes.includes("authored") ? "authored" : classes[0]!;
    changed.push({ path, change, class: cls });
  }
  const handMerged = changed.filter((c) => c.class === "authored").map((c) => c.path);
  return { changed, lockChanged: changed.some((c) => c.class === "lock"), handMerged, ok: handMerged.length === 0 };
}

/** The lock an assembled project carries (its project.json), or null when it has none or it does not parse. */
export function lockOfFiles(files: Readonly<Record<string, string>> | null | undefined): ProjectLock | null {
  const text = files?.[LOCK_FILE];
  if (typeof text !== "string") return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ProjectLock) : null;
  } catch {
    return null;
  }
}

/** Whether a parsed project.json is a readable lock: `bricks` is an array of `{ id, version }` (x.y.z) entries. */
export function isReadableLock(value: unknown): value is ProjectLock {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const bricks = (value as { bricks?: unknown }).bricks;
  return (
    Array.isArray(bricks) &&
    bricks.every(
      (b) =>
        b !== null &&
        typeof b === "object" &&
        typeof (b as { id?: unknown }).id === "string" &&
        typeof (b as { version?: unknown }).version === "string" &&
        parse((b as { version: string }).version) !== null,
    )
  );
}

/**
 * The lock a new build is checked against: the live lock, plus, for each brick in `ids` the live lock does not have (it
 * was removed and is being added back), the highest version of it any earlier deploy of the environment ran (version
 * only). So removing a brick and adding it back at the next major still needs the acknowledgement, and adding it back
 * older is still a downgrade.
 */
export function withHighWaterMarks(live: ProjectLock, history: ReadonlyArray<ProjectLock>, ids: Iterable<string>): ProjectLock {
  const present = new Set((live.bricks ?? []).map((b) => b.id));
  const highest = new Map<string, string>();
  for (const lock of history) {
    for (const b of lock.bricks ?? []) {
      if (!parse(b.version)) continue;
      const top = highest.get(b.id);
      if (top === undefined || compare(b.version, top) > 0) highest.set(b.id, b.version);
    }
  }
  const added = [...new Set(ids)].filter((id) => !present.has(id) && highest.has(id)).map((id) => ({ id, version: highest.get(id)! }));
  return added.length === 0 ? live : { ...live, bricks: [...(live.bricks ?? []), ...added] };
}
