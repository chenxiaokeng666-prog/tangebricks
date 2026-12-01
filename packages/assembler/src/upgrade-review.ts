// Story 6.3: the upgrade review. Before a builder previews an upgrade, Studio (and MCP's deploy_plan) shows, for every
// brick whose version moves between the environment's upgrade baseline and the next build: the move and whether it
// needs (or has) an acknowledgement, what the brick's changelog says for the versions it gains, the migrations it adds,
// and the settings that change or need a value. Pure functions over the catalog, two locks and two builds' files: no
// file, clock or network, and no brick known by name.
import { lintMigration } from "../../deploy/src/migration-lint.ts";
import { checkBrickConfig, checkSettingsUpgrade } from "./assemble.ts";
import { compare, parse } from "./semver.ts";
import type { Catalog, ProjectLock } from "./schemas.ts";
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
 * count ("Unreleased", prereleases and other headings are skipped); the text is the heading's title and the section body
 * as written (markdown, which Studio shows as text, never renders), cut to `max` characters. The first section wins.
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
      // a prerelease (`1.2.3-beta`) or build (`1.2.3+x`) heading is not release 1.2.3: skipped
      const m = /^\[?(\d+\.\d+\.\d+)(?![-+.\w])\]?(.*)$/.exec(heading[1]!.trim());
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
  /** The file name the next build runs it as (`NNNN_<brick>__<file>.sql`), or `<brick>__<file>` before a build exists. */
  name: string;
  /** Why it is destructive (dropped data); a destructive migration stays blocked until confirmed, as any other. */
  destructive?: string;
}

export interface UpgradeReviewSetting {
  setting: string;
  /**
   * added / removed / changed (the value the build runs differs) / default-changed (the blueprint leaves it to a default
   * that moved) / needs-value (no valid value: the default is refused and none is set) / invalid (the value set is refused).
   */
  change: "added" | "removed" | "changed" | "default-changed" | "needs-value" | "invalid";
  from?: unknown;
  to?: unknown;
  /** The setting has no valid value: the new version's default is not accepted and the blueprint sets none. */
  needsValue?: true;
  /** Why the new version refuses the value (invalid, needs-value). */
  problem?: string;
  /**
   * Story 6.17: an added setting the upgraded app gets with a value other than what new apps get (the setting's
   * upgradeDefault keeps the old behaviour): this is the new apps' default.
   */
  newAppsDefault?: unknown;
}

export interface UpgradeReviewBrick {
  id: string;
  from: string;
  to: string;
  kind: "patch" | "minor" | "major";
  /** A major's acknowledgement (`<id>@<major>`) and whether it was given; null for a patch or minor. */
  acknowledgement: { key: string; acknowledged: boolean } | null;
  changelog: ChangelogExcerptEntry[];
  /**
   * Migrations the brick adds that have not run in the environment, or null when that cannot be told (the catalog does not
   * serve `to` and no build of it is given).
   */
  migrations: UpgradeReviewMigration[] | null;
  settings: UpgradeReviewSetting[];
  /** True when the settings cannot be told: the catalog does not serve `to` and the build's lock is not given. */
  settingsUnknown?: true;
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
  /**
   * The environment's applied migrations (its ledger, full names as recorded). Compared by name without the assembler's
   * counter, as the deploy plan does: a migration that only moved to a new counter, or that a removed-and-re-added brick
   * already ran, is not new. Without it, the deployed build's migration files stand in.
   */
  appliedMigrations?: Iterable<string> | null;
  /** The SQL of everything already applied (brick, entity and custom migrations): what the destructive check knows. */
  appliedSql?: readonly string[] | null;
  /** The deployed build's files (its migrations stand in for the ledger when none is given). */
  previousFiles?: Readonly<Record<string, string>> | null;
  /** The next build's files, when it was assembled: its migrations are the ones listed (as it names them). */
  nextFiles?: Readonly<Record<string, string>> | null;
  /**
   * The settings the next build runs, per brick (its lock's resolved `settings`). Given, the settings part compares these
   * with the baseline's; otherwise it is derived from the catalog's definitions and `blueprintConfig`.
   */
  nextSettings?: ReadonlyMap<string, Readonly<Record<string, unknown>>> | null;
  /** Each brick's settings as the blueprint sets them. */
  blueprintConfig?: Readonly<Record<string, Readonly<Record<string, SettingValue>>>>;
  acknowledgeUpgrades?: readonly string[];
  /**
   * Why a migration (name, SQL, the SQL already applied) is destructive, or null. Default: the migration linter. Studio
   * passes the analysis its deploy plan blocks on, so the review flags exactly what the plan blocks.
   */
  destructive?: (name: string, sql: string, priorSql: readonly string[]) => string | null;
  /** Cut each changelog text further (MCP's compact form). */
  notesMax?: number;
  /**
   * Each brick's release notes by version, when the catalog entries carry none (Studio passes changelogs.generated.ts:
   * the notes are kept out of the catalog module, which the MCP Worker bundles).
   */
  changelogs?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const MIGRATION_FILE = /^migrations\/(\d+_)?(.+?)__(.+)$/;

/** A migration's identity without the assembler's counter (as the deploy package's migrationKey). */
function keyOf(name: string): string {
  return name.replace(/^migrations\//, "").replace(/^\d+_/, "");
}

/** The migrations of an assembled project that belong to `id`: their name (without `migrations/`), key and SQL. */
function brickMigrations(files: Readonly<Record<string, string>>, id: string): Array<{ name: string; key: string; sql: string }> {
  const out: Array<{ name: string; key: string; sql: string }> = [];
  for (const [path, sql] of Object.entries(files)) {
    const m = MIGRATION_FILE.exec(path);
    if (!m || m[2] !== id) continue;
    const name = path.slice("migrations/".length);
    out.push({ name, key: keyOf(name), sql });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Every problem the version's settings check finds under `config`, by setting name. */
function settingProblems(id: string, config: Readonly<Record<string, SettingValue>>, catalog: Catalog): Map<string, string> {
  const out = new Map<string, string>();
  for (const problem of checkBrickConfig(id, { ...config }, catalog)) {
    const m = /setting "([^"]+)"/.exec(problem);
    if (m && !out.has(m[1]!)) out.set(m[1]!, problem.replace(`${id}: `, ""));
  }
  return out;
}

function sortSettings(list: UpgradeReviewSetting[]): UpgradeReviewSetting[] {
  return list.sort((a, b) => (a.setting < b.setting ? -1 : a.setting > b.setting ? 1 : 0));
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
  const previousMigrationFiles = Object.entries(input.previousFiles ?? {}).filter(([path]) => path.startsWith("migrations/"));
  const appliedKeys = new Set(input.appliedMigrations ? [...input.appliedMigrations].map(keyOf) : previousMigrationFiles.map(([path]) => keyOf(path)));
  const knownSql = [...(input.appliedSql ?? previousMigrationFiles.map(([, sql]) => sql))];
  const destructive =
    input.destructive ??
    ((name: string, sql: string, prior: readonly string[]) => {
      const lint = lintMigration(name, sql, [...prior]);
      return lint.class === "destructive" ? lint.findings.map((f) => f.message).join("; ") || "destructive" : null;
    });
  // what the review can compare with: a ledger or the deployed build (a fresh environment has neither, and no review)
  const comparable = input.appliedMigrations != null || input.previousFiles != null;

  const bricks = moves.map((move): UpgradeReviewBrick => {
    const entry = input.catalog.bricks[move.id];
    // the catalog describes `to` only when it serves that version (a reused or promoted build may run another)
    const described = entry?.manifest.version === move.to ? entry : undefined;
    const before = baseline.bricks!.find((b) => b.id === move.id);

    // ---- migrations: the next build's own (as it runs them), else the catalog's for `to`; new = not run here yet
    let migrations: UpgradeReviewMigration[] | null = null;
    const candidates = input.nextFiles
      ? brickMigrations(input.nextFiles, move.id)
      : described
        ? described.manifest.migrations.map((path) => {
            const name = `${move.id}__${path.split("/").pop()!}`;
            return { name, key: name, sql: described.files[path] ?? "" };
          })
        : null;
    if (candidates && comparable) {
      migrations = [];
      const prior = [...knownSql];
      for (const c of candidates) {
        if (appliedKeys.has(c.key)) continue;
        const why = destructive(c.name, c.sql, prior);
        migrations.push({ name: c.name, ...(why ? { destructive: why } : {}) });
        prior.push(c.sql);
      }
    }

    // ---- settings
    const settings: UpgradeReviewSetting[] = [];
    let settingsUnknown = false;
    const saved = before?.settings;
    const nextSettings = input.nextSettings?.get(move.id);
    if (nextSettings) {
      // the build being deployed: its resolved settings against the baseline's
      if (saved) {
        for (const [name, value] of Object.entries(nextSettings)) {
          if (!(name in saved)) {
            // Story 6.17: a value from the setting's upgradeDefault (the old behaviour) names what new apps get instead.
            const def = described?.manifest.settings?.[name];
            const kept = def?.upgradeDefault !== undefined && sameValue(value, def.upgradeDefault) && !sameValue(value, def.default);
            settings.push({ setting: name, change: "added", to: value, ...(kept ? { newAppsDefault: def.default } : {}) });
          } else if (!sameValue(saved[name], value)) settings.push({ setting: name, change: "changed", from: saved[name], to: value });
        }
        for (const [name, value] of Object.entries(saved)) if (!(name in nextSettings)) settings.push({ setting: name, change: "removed", from: value });
      }
    } else if (described) {
      const definitions = described.manifest.settings ?? {};
      const config = input.blueprintConfig?.[move.id] ?? {};
      const problems = settingProblems(move.id, config, input.catalog);
      const flag = (name: string): Partial<UpgradeReviewSetting> =>
        problems.has(name) ? (name in config ? { problem: problems.get(name)! } : { needsValue: true, problem: problems.get(name)! }) : {};
      if (saved) {
        for (const added of settingsCheck.added.filter((a) => a.brick === move.id)) {
          settings.push({
            setting: added.setting,
            change: "added",
            to: added.default,
            ...(added.newAppsDefault !== undefined ? { newAppsDefault: added.newAppsDefault } : {}),
            ...flag(added.setting),
          });
        }
        for (const [name, value] of Object.entries(saved)) if (!(name in definitions)) settings.push({ setting: name, change: "removed", from: value });
        for (const [name, def] of Object.entries(definitions)) {
          if (!(name in saved) || name in config || sameValue(saved[name], def.default)) continue;
          settings.push({ setting: name, change: "default-changed", from: saved[name], to: def.default, ...flag(name) });
        }
      }
      // every other problem of the new version's settings check: no valid value, or a value set that it refuses
      for (const [name, problem] of problems) {
        if (settings.some((s) => s.setting === name)) continue;
        settings.push(
          name in config
            ? { setting: name, change: "invalid", from: config[name], problem }
            : { setting: name, change: "needs-value", needsValue: true, problem },
        );
      }
    } else {
      settingsUnknown = true;
    }

    return {
      id: move.id,
      from: move.from,
      to: move.to,
      kind: move.kind,
      acknowledgement:
        move.kind === "major" ? { key: upgradeAckKey(move.id, move.to), acknowledged: isUpgradeAcknowledged(move, input.acknowledgeUpgrades ?? []) } : null,
      changelog: changelogExcerpt(entry?.changelog ?? input.changelogs?.[move.id], move.from, move.to, input.notesMax),
      migrations,
      settings: sortSettings(settings),
      ...(settingsUnknown ? { settingsUnknown: true as const } : {}),
      settingErrors: described || nextSettings ? settingsCheck.errors.filter((e) => e.startsWith(`setting ${move.id}.`)) : [],
    };
  });
  return { bricks };
}
