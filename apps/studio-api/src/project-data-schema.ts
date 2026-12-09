import { splitStatements } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";

// Story 11.25: the one path that applies a project's data schema (its entity tables and its bricks' migrations, as
// describeProjectEnvironmentData lists them) to one of the project's own data stores: the preview sandbox's database
// (applied by Studio) and the test store (applied inside its Durable Object). Each schema entry runs once per store and is
// recorded there by its content hash, so a migration that is not idempotent (a column rename, a data update) never runs
// twice; a failure is an error with a code, never swallowed.

/** The table in a project data store that records which schema entries have been applied. */
export const SCHEMA_APPLIED_TABLE = "_px_schema_applied";

export class ProjectDataSchemaError extends Error {
  readonly code = "DATA_SCHEMA_APPLY_FAILED";
  constructor(message: string) {
    super(message);
    this.name = "ProjectDataSchemaError";
  }
  /** Studio's app.onError answers it as 422 with its code. */
  getResponse(): Response {
    return Response.json({ error: { code: this.code, message: `The project's data tables could not be created. ${this.message}` } }, { status: 422 });
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A hash of the whole schema, in order: the test store is rebuilt when it changes. */
export async function projectDataSchemaHash(schemaSql: readonly string[]): Promise<string> {
  return sha256Hex(JSON.stringify(schemaSql));
}

const CREATED_TABLE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)/gi;

function tablesCreatedBy(schemaSql: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const sqlText of schemaSql) for (const match of sqlText.matchAll(CREATED_TABLE)) names.add(match[1]!.toLowerCase());
  return names;
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error && error.cause !== undefined ? ` (${String((error.cause as { message?: unknown })?.message ?? error.cause)})` : "";
  return `${message}${cause}`.slice(0, 500);
}

function withoutComments(statement: string): string {
  return statement
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ")
    .trim();
}

/** An entry that only creates what is missing (CREATE ... IF NOT EXISTS): running it again changes nothing. */
function isCreateOnly(sqlText: string): boolean {
  return splitStatements(sqlText)
    .map(withoutComments)
    .filter((statement) => statement !== "")
    .every((statement) => /^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\s+IF\s+NOT\s+EXISTS\b/i.test(statement));
}

/**
 * Applies the schema entries the store has not recorded yet, in order, each statement by statement; the first failure
 * throws ProjectDataSchemaError and leaves that entry unrecorded. A store whose tables were created before this record
 * existed (a preview sandbox's deploy has just applied the same migrations) is adopted once: a create-only entry is run
 * (it only adds what is missing; an error is logged), any other entry (a rename, a data copy, an update) is recorded
 * without running, because the store already ran it and running it twice would change data.
 */
export async function applyProjectDataSchema(db: D1Like, schemaSql: readonly string[]): Promise<{ applied: number; adopted: boolean }> {
  const tracked = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").bind(SCHEMA_APPLIED_TABLE).first<{ name: string }>();
  let adopt = false;
  if (!tracked) {
    const wanted = tablesCreatedBy(schemaSql);
    const existing = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
    adopt = (existing.results ?? []).some((row) => wanted.has(String(row.name).toLowerCase()));
    await db.prepare(`CREATE TABLE IF NOT EXISTS ${SCHEMA_APPLIED_TABLE} (hash TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`).run();
  }
  const done = new Set(((await db.prepare(`SELECT hash FROM ${SCHEMA_APPLIED_TABLE}`).all<{ hash: string }>()).results ?? []).map((r) => r.hash));
  let applied = 0;
  for (const [index, sqlText] of schemaSql.entries()) {
    const hash = await sha256Hex(sqlText);
    if (done.has(hash)) continue;
    if (!adopt || isCreateOnly(sqlText)) {
      try {
        for (const statement of splitStatements(sqlText)) await db.prepare(statement).run();
      } catch (error) {
        if (!adopt) throw new ProjectDataSchemaError(`Schema entry ${index + 1} of ${schemaSql.length} failed: ${describeError(error)}`);
        console.warn(JSON.stringify({ event: "data_schema.adopt_failed", entry: index + 1, error: describeError(error) }));
      }
    }
    await db.prepare(`INSERT OR IGNORE INTO ${SCHEMA_APPLIED_TABLE} (hash, applied_at) VALUES (?, ?)`).bind(hash, new Date().toISOString()).run();
    done.add(hash);
    applied += 1;
  }
  if (adopt) console.log(JSON.stringify({ event: "data_schema.adopted", entries: schemaSql.length }));
  return { applied, adopted: adopt };
}
