// Story 6.4, honest rollback: what a rollback does to the data, said before it runs.
//
// A rollback puts the previous Worker build back (code). It never runs generated "down" SQL: the database keeps every
// migration it has. Because destructive migrations are blocked at deploy, the schema only grows, so older code normally
// runs on a schema with newer, additive-only tables or columns. When a migration since the target deployment is not
// purely additive, the code-only rollback is refused: the older code would run on a schema it does not know. Restoring the
// data is opt-in: D1 Time Travel goes back to the bookmark taken before the migrations of the deployment being undone,
// and every write made since that bookmark is lost. The loss window is stated in plain words before anything runs.
import { AppliedMigrationSet } from "./migration-key.ts";
import { lintMigration } from "./migration-lint.ts";

/** One migration the live database holds that the rollback target's deployment did not. */
export interface RollbackSchemaMigration {
  name: string;
  /** True when it only adds (tables, nullable or defaulted columns, indexes): older code still runs on the schema. */
  additive: boolean;
  /** Why it is not purely additive (a destructive or rewriting statement, or its SQL is not on record). */
  reason?: string;
}

/** Whether older code can run on the current schema, and the plain sentence the plan shows. */
export interface RollbackSchemaReview {
  /** In the order they ran. */
  migrationsSinceTarget: RollbackSchemaMigration[];
  /** False when any migration since the target is not purely additive: then only a rollback with the data restore runs. */
  codeOnlyAllowed: boolean;
  /** What the code rollback does to the schema, in one or two sentences. */
  note: string;
}

export interface RollbackSchemaSide {
  appliedMigrations: string[];
  appliedMigrationSql?: Record<string, string>;
}

/**
 * Compares what the live database holds (`current`) with what the target deployment's database held (`target`). Keyed:
 * a migration renumbered by a later brick migration is the same migration, not a newer one.
 */
export function reviewRollbackSchema(current: RollbackSchemaSide, target: RollbackSchemaSide): RollbackSchemaReview {
  const targetSet = new AppliedMigrationSet(target.appliedMigrations);
  const sqlOf = (name: string) => current.appliedMigrationSql?.[name] ?? target.appliedMigrationSql?.[name];
  // what the schema looked like at the target: the SQL of every migration it held (known tables and columns)
  const prior: string[] = target.appliedMigrations.map(sqlOf).filter((s): s is string => typeof s === "string");
  const migrationsSinceTarget: RollbackSchemaMigration[] = [];
  for (const name of current.appliedMigrations) {
    if (targetSet.has(name)) continue;
    const sql = current.appliedMigrationSql?.[name];
    if (sql === undefined) {
      migrationsSinceTarget.push({ name, additive: false, reason: "its SQL is not on record, so it cannot be shown to only add" });
      continue;
    }
    const lint = lintMigration(name, sql, [...prior]);
    prior.push(sql);
    if (lint.findings.length > 0) {
      migrationsSinceTarget.push({ name, additive: false, reason: lint.findings.map((f) => f.message).join(" ") });
    } else if (lint.class !== "additive") {
      migrationsSinceTarget.push({ name, additive: false, reason: "it rewrites existing tables or rows" });
    } else {
      migrationsSinceTarget.push({ name, additive: true });
    }
  }
  const blocking = migrationsSinceTarget.filter((m) => !m.additive);
  const names = (list: RollbackSchemaMigration[]) => list.map((m) => m.name).join(", ");
  const note =
    migrationsSinceTarget.length === 0
      ? "No migration ran since the target deployment: the code goes back and the data is kept as it is."
      : blocking.length === 0
        ? `The data is kept. The older code runs on the current schema, which has ${migrationsSinceTarget.length} newer migration(s) (${names(migrationsSinceTarget)}); they only add, so the older code still works on it.`
        : `A code-only rollback is refused: ${blocking.map((m) => `${m.name} is not purely additive (${m.reason})`).join("; ")}. The older code would run on a schema it does not know. Restore the data to the snapshot taken before these migrations as well, or deploy a fix forward.`;
  return { migrationsSinceTarget, codeOnlyAllowed: blocking.length === 0, note };
}

/**
 * D1 Time Travel keeps 30 days on the Workers Paid plan and 7 days on the Workers Free plan
 * (https://developers.cloudflare.com/d1/reference/time-travel/). A bookmark older than that cannot be restored.
 */
export const D1_TIME_TRAVEL_RETENTION_DAYS = { paid: 30, free: 7 } as const;

/** The loss window of a data restore to a bookmark taken at `takenAt`. */
export interface DataRestoreWindow {
  /** When the bookmark was taken (ISO). */
  takenAt: string;
  /** Whole minutes between then and now. */
  minutesAgo: number;
  /** "about 37 minutes ago". */
  ago: string;
  /** "Restoring data loses every write made since 14:02 UTC on 2026-11-30 (about 37 minutes ago)." */
  sentence: string;
  /** Past the Workers Paid plan's retention: no plan can restore it. */
  expired: boolean;
  /** Past the Workers Free plan's retention (only a Workers Paid account still has it). */
  pastFreePlanRetention: boolean;
}

function agoText(minutes: number): string {
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 90) return `about ${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `about ${hours} hours ago`;
  return `about ${Math.round(hours / 24)} days ago`;
}

export function describeDataRestoreWindow(takenAt: string, nowMs: number): DataRestoreWindow {
  const at = new Date(takenAt);
  const takenMs = at.getTime();
  if (Number.isNaN(takenMs)) throw new Error(`"${takenAt}" is not a time`);
  const minutesAgo = Math.max(0, Math.floor((nowMs - takenMs) / 60_000));
  const ago = agoText(minutesAgo);
  const iso = at.toISOString();
  const day = 24 * 60;
  return {
    takenAt: iso,
    minutesAgo,
    ago,
    sentence: `Restoring data loses every write made since ${iso.slice(11, 16)} UTC on ${iso.slice(0, 10)} (${ago}).`,
    expired: minutesAgo > D1_TIME_TRAVEL_RETENTION_DAYS.paid * day,
    pastFreePlanRetention: minutesAgo > D1_TIME_TRAVEL_RETENTION_DAYS.free * day,
  };
}
