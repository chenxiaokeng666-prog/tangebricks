// Story 6.3: the upgrade review. Before a builder previews an upgrade, Studio (and MCP's deploy_plan) shows, for every
// brick whose version moves between the environment's upgrade baseline and the next build: the move and whether it
// needs (or has) an acknowledgement, what the brick's changelog says for the versions it gains, the migrations it adds,
// and the settings that change or need a value. Pure functions over the catalog, two locks and two builds' files: no
// file, clock or network, and no brick known by name.
import { lintMigration } from "../../deploy/src/migration-lint.ts";
import { checkBrickConfig, checkSettingsUpgrade } from "./assemble.ts";
import { compare, parse } from "./semver.ts";
import type { Catalog, ProjectLock, SettingDefinition } from "./schemas.ts";
import { compareBrickVersions, isUpgradeAcknowledged, upgradeAckKey } from "./upgrades.ts";

/** The longest a version's changelog text is kept in the catalog (characters); a longer section is cut and marked. */
export const CHANGELOG_SECTION_MAX = 2000;
const CUT = " […]";

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  // never split a surrogate pair
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - CUT.length))
    .join("")
    .trimEnd()}${CUT}`;
}

/**
 * A brick's CHANGELOG.md as `{ "<x.y.z>": "<title and notes>" }`, newest version first. Only `## <x.y.z> ...` sections
 * count ("Unreleased" and other headings are skipped); the text is the heading's title and the section body, plain text,
 * cut to `max` characters. The first section for a version wins.
 */
export function parseChangelog(markdown: string, max = CHANGELOG_SECTION_MAX): Record<string, string> {
  const sections = new Map<string, string>();
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let current: { version: string; lines: string[] } | null = null;
  const flush = () => {
    if (current && !sections.has(current.version)) {
      const text = current.lines.join("\n").trim();
      sections.set(current.version, truncate(text, max));
    }
  };
  for (const line of lines) {
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const m = /^\[?(\d+\.\d+\.\d+)\]?(.*)$/.exec(heading[1]!.trim());
      current = m && parse(m[1]!) ? { version: m[1]!, lines: [m[2]!.replace(/^\s*[—–:-]\s*/, "").trim()] } : null;
      continue;
    }
    current?.lines.push(line);
  }
  flush();
  return Object.fromEntries([...sections.entries()].sort(([a], [b]) => compare(b, a)));
}

export interface ChangelogExcerptEntry {
  version: string;
  /** The version's changelog text, or null when the changelog has no section for it ("no notes for x.y.z"). */
  notes: string | null;
}

/**
 * The changelog sections for the versions after `from` up to and including `to`, oldest first. `to` is always listed
 * (with null notes when the changelog lacks it); other versions only when the changelog has them. `max` cuts each text.
 */
export function changelogExcerpt(changelog: Readonly<Record<string, string>> | undefined, from: string, to: string, max?: number): ChangelogExcerptEntry[] {
  const out: ChangelogExcerptEntry[] = [];
  for (const [version, notes] of Object.entries(changelog ?? {})) {
    if (!parse(version) || compare(version, from) <= 0 || compare(version, to) > 0) continue;
    out.push({ version, notes: max === undefined ? notes : truncate(notes, max) });
  }
  if (!out.some((e) => e.version === to)) out.push({ version: to, notes: null });
  return out.sort((a, b) => compare(a.version, b.version));
}

export interface UpgradeReviewMigration {
  /** The file name the next build runs it as (`NNNN_<brick>__<file>.sql`), or the brick's own file name without a build. */
  name: string;
  /** Why it is destructive (dropped data); a destructive migration stays blocked until confirmed, as any other. */
  destructive?: string;
}

export interface UpgradeReviewSetting {
  setting: string;
  change: "added" | "removed" | "default-changed" | "needs-value";
  /** The value before (removed, default-changed). */
  from?: unknown;
  /** The value after: the new default (added, default-changed). */
  to?: unknown;
  /** The setting has no valid value: the new version's default is not accepted and the blueprint sets none. */
  needsValue?: true;
}

export interface UpgradeReviewBrick {
  id: string;
  from: string;
  to: string;
  kind: "patch" | "minor" | "major";
  /** A major's acknowledgement (`<id>@<major>`) and whether it was given; null for a patch or minor. */
  acknowledgement: { key: string; acknowledged: boolean } | null;
  changelog: ChangelogExcerptEntry[];
  /** Migrations the brick adds, or null when the deployed build is unknown (nothing to compare with). */
  migrations: UpgradeReviewMigration[] | null;
  settings: UpgradeReviewSetting[];
  /** Saved settings the new version refuses (the deploy is refused with UPGRADE_REFUSED). */
  settingErrors: string[];
}

export interface UpgradeReview {
  bricks: UpgradeReviewBrick[];
}

type SettingValue = number | string | boolean;

export interface UpgradeReviewInput {
  /** What the upgrade gate compares with: the deployed lock (plus high-water marks of re-added bricks). Null: nothing deployed. */
  baseline: ProjectLock | null | undefined;
  /** The brick versions the next build runs (its lock's, or the catalog's for the blueprint's bricks). */
  next: ReadonlyMap<string, string>;
  catalog: Catalog;
  /** The deployed build's files (its migrations are compared with the next ones). */
  previousFiles?: Readonly<Record<string, string>> | null;
  /** The next build's files, when it was assembled (names the migrations as it runs them). */
  nextFiles?: Readonly<Record<string, string>> | null;
  /** Each brick's settings as the blueprint sets them. */
  blueprintConfig?: Readonly<Record<string, Readonly<Record<string, SettingValue>>>>;
  acknowledgeUpgrades?: readonly string[];
  /**
   * Why a migration (name, SQL) is destructive, or null. Default: the migration linter, against the deployed build's
   * migrations; Studio passes the analysis its deploy plan blocks on, so the review flags exactly what the plan blocks.
   */
  destructive?: (name: string, sql: string) => string | null;
  /** Cut each changelog text further (MCP's compact form). */
  notesMax?: number;
}

const MIGRATION_FILE = /^migrations\/\d+_(.+?)__(.+)$/;

/** The migration files of an assembled project by brick: brick id to its file names (as the brick names them). */
function migrationsByBrick(files: Readonly<Record<string, string>>): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const path of Object.keys(files)) {
    const m = MIGRATION_FILE.exec(path);
    if (!m) continue;
    const byFile = out.get(m[1]!) ?? new Map<string, string>();
    byFile.set(m[2]!, path.slice("migrations/".length));
    out.set(m[1]!, byFile);
  }
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Settings of `id` that have no valid value under `config` (the version's default is refused and none is set). */
function settingsNeedingValue(id: string, definitions: Record<string, SettingDefinition>, config: Readonly<Record<string, SettingValue>>, catalog: Catalog) {
  const problems = checkBrickConfig(id, { ...config }, catalog);
  return new Set(Object.keys(definitions).filter((name) => !(name in config) && problems.some((p) => p.startsWith(`${id}: setting "${name}"`))));
}

/** The upgrade review: per brick that moves forward from `baseline` to `next`, the four parts (see the file header). */
export function buildUpgradeReview(input: UpgradeReviewInput): UpgradeReview {
  const baseline = input.baseline;
  if (!baseline?.bricks?.length) return { bricks: [] };
  const moves = compareBrickVersions(baseline.bricks, input.next).bricks.filter(
    (b): b is typeof b & { kind: "patch" | "minor" | "major" } => b.kind !== "downgrade",
  );
  if (moves.length === 0) return { bricks: [] };
  const settingsCheck = checkSettingsUpgrade({ bricks: baseline.bricks.filter((b) => moves.some((m) => m.id === b.id)) }, input.catalog);
  const previousMigrations = input.previousFiles ? migrationsByBrick(input.previousFiles) : null;
  const nextMigrations = input.nextFiles ? migrationsByBrick(input.nextFiles) : null;
  const priorSql = Object.entries(input.previousFiles ?? {})
    .filter(([path]) => path.startsWith("migrations/"))
    .map(([, sql]) => sql);
  const destructive =
    input.destructive ??
    ((name: string, sql: string) => {
      const lint = lintMigration(name, sql, priorSql);
      return lint.class === "destructive" ? lint.findings.map((f) => f.message).join("; ") || "destructive" : null;
    });

  const bricks = moves.map((move): UpgradeReviewBrick => {
    const entry = input.catalog.bricks[move.id];
    const manifest = entry?.manifest;
    // the catalog describes `to` only when it serves that version (a reused build may run another)
    const described = manifest?.version === move.to ? entry : undefined;
    const config = input.blueprintConfig?.[move.id] ?? {};
    const before = baseline.bricks!.find((b) => b.id === move.id);

    let migrations: UpgradeReviewMigration[] | null = null;
    if (previousMigrations && described) {
      const had = previousMigrations.get(move.id) ?? new Map<string, string>();
      const nextNames = nextMigrations?.get(move.id);
      migrations = [];
      for (const path of described.manifest.migrations) {
        const file = path.split("/").pop()!;
        if (had.has(file)) continue;
        const name = nextNames?.get(file) ?? file;
        const why = destructive(name, described.files[path] ?? "");
        migrations.push({ name, ...(why ? { destructive: why } : {}) });
      }
    }

    const settings: UpgradeReviewSetting[] = [];
    if (described) {
      const definitions = described.manifest.settings ?? {};
      const needing = settingsNeedingValue(move.id, definitions, config, input.catalog);
      const saved = before?.settings;
      if (saved) {
        for (const added of settingsCheck.added.filter((a) => a.brick === move.id)) {
          settings.push({ setting: added.setting, change: "added", to: added.default, ...(needing.has(added.setting) ? { needsValue: true as const } : {}) });
        }
        for (const [name, value] of Object.entries(saved)) {
          if (!(name in definitions)) settings.push({ setting: name, change: "removed", from: value });
        }
        for (const [name, def] of Object.entries(definitions)) {
          if (!(name in saved) || name in config || sameValue(saved[name], def.default)) continue;
          settings.push({
            setting: name,
            change: "default-changed",
            from: saved[name],
            to: def.default,
            ...(needing.has(name) ? { needsValue: true as const } : {}),
          });
        }
      }
      for (const name of needing) {
        if (!settings.some((s) => s.setting === name)) settings.push({ setting: name, change: "needs-value", needsValue: true });
      }
    }

    return {
      id: move.id,
      from: move.from,
      to: move.to,
      kind: move.kind,
      acknowledgement:
        move.kind === "major" ? { key: upgradeAckKey(move.id, move.to), acknowledged: isUpgradeAcknowledged(move, input.acknowledgeUpgrades ?? []) } : null,
      changelog: changelogExcerpt(entry?.changelog, move.from, move.to, input.notesMax),
      migrations,
      settings: settings.sort((a, b) => (a.setting < b.setting ? -1 : a.setting > b.setting ? 1 : 0)),
      settingErrors: settingsCheck.errors.filter((e) => e.startsWith(`setting ${move.id}.`)),
    };
  });
  return { bricks };
}
