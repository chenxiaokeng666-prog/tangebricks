import { splitStatements } from "@tangebricks/sdk";
import { GRAPH_TABLE, LATENCY_TABLE, TELEMETRY_MIGRATION } from "./worker/graph-run.ts";

// Story 11.26: the SQL a Studio deploy sends to the environment's D1 database over the REST /query endpoint, built as whole
// statement lists so one deploy sends few batches: every pending migration in one, and the stored graphs, schedule rows and
// deploy-state record in one more. A batch is one /query call (one subrequest), however many statements it holds.
//
// Atomicity. Cloudflare documents the Workers binding's db.batch() as one transaction (none of it applies when a statement
// fails); the REST /query page only says a batch is "executed as a batch" and does not promise a transaction. So each batch is
// ordered to be safe either way: each migration's ledger row follows that migration's own statements, and the deploy-state
// record comes last. As one transaction, a failing statement leaves nothing applied. If the REST batch ever stopped at the
// failing statement without rolling back, what is left is the migrations before it, each with its ledger row, which is what the
// old one-call-per-migration loop left; the deploy-state record is then not written, so the next deploy writes again.

export const MIGRATIONS_TABLE = "_projectx_migrations"; // same as provisioner/deploy.ts (not imported: that module is Node-side)
export const STUDIO_STATE_TABLE = "_projectx_studio_state";

const BOOKKEEPING_SQL = [
  `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ${STUDIO_STATE_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];
/** The deploy's own tables (the graph rows the deployed GraphRunner reads, its scratch table, the runtime's telemetry tables). Not project migrations, so not recorded as such. */
const PLATFORM_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS ${GRAPH_TABLE} (workspace_id TEXT NOT NULL, id TEXT NOT NULL, graph TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, id))`,
  `CREATE TABLE IF NOT EXISTS ${LATENCY_TABLE} (id TEXT PRIMARY KEY, body TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  ...splitStatements(TELEMETRY_MIGRATION.sql),
];
export const LIST_TABLES_SQL = "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name";

export interface D1Statement {
  sql: string;
  params?: unknown[];
}

export interface DeployMigration {
  name: string;
  sql: string;
  sha256: string;
}

export interface DeployRecords {
  /** Stored graph rows: [workspaceId, graphId, graphJson]. */
  graphs?: ReadonlyArray<{ workspaceId: string; graphId: string; graphJson: string }>;
  schedules?: Array<Record<string, unknown>>;
  /** The deploy-state record (the hashes the next plan reads). */
  state?: { buildHash?: string; codeHash?: string; graphHash?: string };
}

const sql = (statements: readonly string[]): D1Statement[] => statements.map((s) => ({ sql: s }));

const upsertState = (key: string, value: string, at: string): D1Statement => ({
  sql: `INSERT INTO ${STUDIO_STATE_TABLE} (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  params: [key, value, at],
});

const upsertGraph = (workspaceId: string, graphId: string, graphJson: string, at: string): D1Statement => ({
  sql: `INSERT INTO ${GRAPH_TABLE} (workspace_id, id, graph, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, id) DO UPDATE SET graph = excluded.graph, updated_at = excluded.updated_at`,
  params: [workspaceId, graphId, graphJson, at],
});

/** A new database's tables, then the table list (read in the same call, so creating a database costs one /query). */
export const bootstrapBatch = (): D1Statement[] => [...sql([...BOOKKEEPING_SQL, ...PLATFORM_TABLES_SQL]), { sql: LIST_TABLES_SQL }];

/** Every pending migration in one batch, each followed by its ledger row. */
export function migrationsBatch(migrations: readonly DeployMigration[], at: string): D1Statement[] {
  if (migrations.length === 0) return [];
  return [
    ...sql(BOOKKEEPING_SQL),
    ...migrations.flatMap((m) => [
      ...sql(splitStatements(m.sql)),
      { sql: `INSERT INTO ${MIGRATIONS_TABLE} (name, sha256, applied_at) VALUES (?, ?, ?)`, params: [m.name, m.sha256, at] },
    ]),
  ];
}

/** The stored graphs, the schedule rows and the deploy-state record in one batch, the deploy-state record last. */
export function deployRecordsBatch(records: DeployRecords, at: string): D1Statement[] {
  const graphs = records.graphs ?? [];
  const state = records.state ?? {};
  const stateWrites = (["buildHash", "codeHash", "graphHash"] as const)
    .filter((k) => state[k] !== undefined)
    .map((k) => upsertState(k === "buildHash" ? "build_hash" : k === "codeHash" ? "code_hash" : "graph_hash", state[k]!, at));
  const writes = [
    ...graphs.map((g) => upsertGraph(g.workspaceId, g.graphId, g.graphJson, at)),
    ...(records.schedules ? [upsertState("schedules", JSON.stringify(records.schedules), at)] : []),
    ...stateWrites,
  ];
  if (writes.length === 0) return [];
  return [
    ...(graphs.length > 0 ? sql([PLATFORM_TABLES_SQL[0]!]) : []),
    ...(records.schedules || stateWrites.length > 0 ? sql(BOOKKEEPING_SQL) : []),
    ...writes,
  ];
}

/** The batched writes a control plane may offer (the HTTP client does); without them a deploy writes item by item. */
export interface D1BatchWriter {
  /** Every pending migration in one /query call (see migrationsBatch). */
  applyDatabaseMigrations(accountId: string, token: string, databaseId: string, migrations: readonly DeployMigration[]): Promise<void>;
  /** The stored graphs, schedule rows and deploy-state record in one /query call (see deployRecordsBatch). */
  writeDeployRecords(accountId: string, token: string, databaseId: string, records: DeployRecords): Promise<void>;
}
