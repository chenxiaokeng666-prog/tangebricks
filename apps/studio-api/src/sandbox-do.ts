import type { DurableObject as CfDurableObject } from "cloudflare:workers";
import { splitStatements } from "@tangebricks/sdk";
import type { D1Like, D1Result, D1Statement } from "@tangebricks/sdk";
import { SandboxDispatchPlatform, SandboxGuardrailError, extractSandboxIdFromRequest } from "../../../packages/deploy/src/sandbox-dispatcher.ts";
import type {
  GuardedSandboxD1,
  SandboxDatabaseRecord,
  SandboxPlatform,
  SandboxPlatformState,
  SandboxPutWorkerInput,
  SandboxStorageStats,
  SandboxUsage,
  SandboxWorkerRecord,
} from "../../../packages/deploy/src/sandbox-dispatcher.ts";

// Story 8.15: the hosted sandbox lives in a Durable Object, one per project sandbox, so every request of every Studio
// isolate reaches the same sandbox. The DO runs the unchanged SandboxDispatchPlatform (guardrails included: daily quota,
// storage cap, TTL, outbound rate, SSRF and the live-payment block); its records are kept in the DO's storage and its
// D1 stand-in is the DO's own SQLite database. Studio talks to it through DurableSandboxPlatform, which offers the same
// SandboxPlatform interface as the in-memory platform the unit tests use.

const DurableObjectBase = (await import("cloudflare:workers")
  .then((m) => m.DurableObject)
  .catch(
    () =>
      class {
        ctx: DurableObjectState;
        env: unknown;
        constructor(ctx: DurableObjectState, env: unknown) {
          this.ctx = ctx;
          this.env = env;
        }
      },
  )) as typeof CfDurableObject;

/** After a sandbox's 7-day expiry it answers SANDBOX_EXPIRED for one more day; then its DO deletes everything it holds. */
export const SANDBOX_EXPIRED_GRACE_MS = 24 * 60 * 60 * 1000;
const STATE_CHUNK_CHARS = 400_000;

/**
 * When a sandbox's DO deletes it: a day after its expiry, measured on the real clock (a caller's pinned clock may put
 * expiry in the past, which must not delete a sandbox at once).
 */
function sandboxExpiryAlarmAt(expiresAt: string, realNowMs: number): number {
  const expiresMs = Date.parse(expiresAt);
  return Math.max(Number.isFinite(expiresMs) ? expiresMs : 0, realNowMs) + SANDBOX_EXPIRED_GRACE_MS;
}
const PAGE_SIZE = 4096;

/** The DO name of a project's sandbox: one Durable Object per project sandbox (a project normally has exactly one). */
export function sandboxDurableObjectName(project: string, sandboxId: string): string {
  return `${project}/${sandboxId}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The sandbox's D1 stand-in: the Durable Object's SQLite, behind the D1Like shape the platform and Studio use.

interface SqlCursorLike {
  toArray(): Record<string, unknown>[];
}

interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
  readonly databaseSize?: number;
}

type SqlMode = "first" | "all" | "run";

function sqlBinding(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function isOnlyComments(statement: string): boolean {
  return (
    statement
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/--[^\r\n]*/g, " ")
      .trim() === ""
  );
}

/**
 * A D1Like over a Durable Object's SQL storage. A statement without bindings may hold several statements (migrations
 * do); `PRAGMA page_count`/`page_size` are answered from the storage's size, which is what the storage cap measures.
 */
function createSqlStorageD1(sql: SqlStorageLike): D1Like {
  function execute(query: string, params: unknown[], mode: SqlMode): D1Result {
    const trimmed = query.trim();
    if (/^PRAGMA\s+page_count\b/i.test(trimmed)) {
      return { results: [{ page_count: Math.ceil(Number(sql.databaseSize ?? 0) / PAGE_SIZE) }], success: true, meta: { changes: 0 } };
    }
    if (/^PRAGMA\s+page_size\b/i.test(trimmed)) {
      return { results: [{ page_size: PAGE_SIZE }], success: true, meta: { changes: 0 } };
    }
    const statements = params.length === 0 ? splitStatements(query).filter((s) => !isOnlyComments(s)) : [query];
    let rows: Record<string, unknown>[] = [];
    for (const statement of statements) rows = sql.exec(statement, ...params.map(sqlBinding)).toArray();
    if (mode !== "run") return { results: rows.map((r) => ({ ...r })), success: true, meta: { changes: 0 } };
    const counts = sql.exec("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").toArray()[0] ?? {};
    return {
      results: rows.map((r) => ({ ...r })),
      success: true,
      meta: { changes: Number(counts.changes ?? 0), last_row_id: Number(counts.last_row_id ?? 0) },
    };
  }
  const known = new WeakMap<D1Statement, { query: string; params: unknown[] }>();
  const statement = (query: string, params: unknown[] = []): D1Statement => {
    const stmt: D1Statement = {
      bind: (...values: unknown[]) => statement(query, values),
      async first<Row = Record<string, unknown>>() {
        return (execute(query, params, "first").results[0] as Row | undefined) ?? null;
      },
      async run() {
        return execute(query, params, "run");
      },
      async all<Row = Record<string, unknown>>() {
        return execute(query, params, "all") as D1Result<Row>;
      },
    };
    known.set(stmt, { query, params });
    return stmt;
  };
  return {
    prepare: (query) => statement(query),
    async batch(statements) {
      return statements.map((stmt) => {
        const entry = known.get(stmt);
        if (!entry) throw new Error("batch was given a statement this database did not prepare");
        return execute(entry.query, entry.params, "run");
      });
    },
    async exec(query) {
      return execute(query, [], "run");
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What crosses between Studio and the DO: plain data, and errors as data (a SandboxGuardrailError keeps its code and
// status, which RPC would not carry).

type PlainDatabase = Omit<SandboxDatabaseRecord, "d1Binding" | "rawD1">;
type PlainWorker = Omit<SandboxWorkerRecord, "customHandler">;
type SqlTarget = "raw" | "guarded";

export type SandboxDoOp =
  | { op: "getWorker"; dispatchNamespace: string; sandboxId: string }
  | { op: "getDatabase"; sandboxId: string }
  | { op: "getSandbox"; sandboxId: string }
  | { op: "getSandboxUsage"; sandboxId: string; atMs?: number }
  | { op: "ensureDatabase"; sandboxId: string }
  | { op: "applyMigration"; sandboxId: string; migration: { name: string; sql: string; sha256: string } }
  | { op: "putStoredGraph"; sandboxId: string; workspaceId: string; graphId: string; graphJson: string; graphHash?: string }
  | { op: "putScheduleRows"; sandboxId: string; schedules: Array<Record<string, unknown>> }
  | { op: "putWorker"; input: Omit<SandboxPutWorkerInput, "customHandler"> }
  | { op: "putSecret"; dispatchNamespace: string; sandboxId: string; secretName: string; secretValue: string }
  | { op: "updateWorkerHashes"; dispatchNamespace: string; sandboxId: string; hashes: { buildHash?: string; codeHash?: string; graphHash?: string } }
  | { op: "setDatabaseGraphHash"; sandboxId: string; graphHash: string }
  | { op: "destroySandbox"; dispatchNamespace: string; sandboxId: string }
  | { op: "sql"; sandboxId: string; target: SqlTarget; query: string; params: unknown[]; mode: SqlMode }
  | { op: "sqlBatch"; sandboxId: string; target: SqlTarget; statements: Array<{ query: string; params: unknown[] }> }
  | { op: "storageStats"; sandboxId: string }
  | { op: "setSimulatedStorageStats"; sandboxId: string; stats: { totalRows?: number; totalBytes?: number } };

type Envelope = { ok: true; value: unknown } | { ok: false; error: { message: string; code?: string; status?: number; guardrail: boolean } };

/** The DO's RPC surface (a DurableObjectStub for SandboxDO). */
export interface SandboxDoRpc {
  call(op: SandboxDoOp, nowMs: number): Promise<Envelope>;
  dispatch(request: Request, nowMs: number, dispatchNamespace?: string): Promise<Response>;
}

function plainWorker(record: SandboxWorkerRecord | null): PlainWorker | null {
  if (!record) return null;
  const { customHandler: _handler, ...rest } = record;
  return structuredClone(rest);
}

function plainDatabase(record: SandboxDatabaseRecord | null): PlainDatabase | null {
  if (!record) return null;
  const { d1Binding: _guarded, rawD1: _raw, ...rest } = record;
  return structuredClone(rest);
}

function errorEnvelope(error: unknown): Envelope {
  if (error instanceof SandboxGuardrailError) {
    return { ok: false, error: { message: error.message, code: error.code, status: error.status, guardrail: true } };
  }
  const code = (error as { code?: unknown } | null)?.code;
  return {
    ok: false,
    error: { message: error instanceof Error ? error.message : String(error), ...(typeof code === "string" ? { code } : {}), guardrail: false },
  };
}

function unwrapEnvelope<T>(envelope: Envelope): T {
  if (envelope.ok) return envelope.value as T;
  const { error } = envelope;
  if (error.guardrail && error.code && error.status) {
    throw new SandboxGuardrailError(error.code as SandboxGuardrailError["code"], error.status as SandboxGuardrailError["status"], error.message);
  }
  const plain = new Error(error.message);
  if (error.code) (plain as Error & { code?: string }).code = error.code;
  throw plain;
}

// ---------------------------------------------------------------------------------------------------------------------
// The Durable Object.

export class SandboxDO extends DurableObjectBase<unknown> implements SandboxDoRpc {
  private platform: SandboxDispatchPlatform;
  private readonly ready: Promise<void>;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.platform = this.freshPlatform();
    this.ready = ctx.blockConcurrencyWhile(() => this.load());
  }

  private freshPlatform(): SandboxDispatchPlatform {
    // A new D1Like object per database, over the one SQL storage this DO has (memoised schema checks are per object).
    return new SandboxDispatchPlatform({ createD1: () => createSqlStorageD1(this.ctx.storage.sql as unknown as SqlStorageLike) });
  }

  private async load(): Promise<void> {
    const count = await this.ctx.storage.get<number>("state:count");
    if (typeof count === "number" && count > 0) {
      let json = "";
      for (let i = 0; i < count; i += 1) json += (await this.ctx.storage.get<string>(`state:${i}`)) ?? "";
      this.platform.importSandboxState(JSON.parse(json) as SandboxPlatformState);
    }
    const daily = await this.ctx.storage.get<Array<[string, number]>>("daily");
    if (Array.isArray(daily)) {
      this.platform.importSandboxState({ sandboxId: "", worker: null, database: null, versionCounter: 0, dailyRequestCounts: daily });
    }
  }

  /** Writes the sandbox's records (not its SQL data, which SQLite keeps) after a change. */
  private async persist(sandboxId: string): Promise<void> {
    const state = this.platform.exportSandboxState(sandboxId);
    const previous = (await this.ctx.storage.get<number>("state:count")) ?? 0;
    if (!state) {
      for (let i = 0; i < previous; i += 1) await this.ctx.storage.delete(`state:${i}`);
      await this.ctx.storage.delete("state:count");
      return;
    }
    const json = JSON.stringify(state);
    const chunks = Math.max(1, Math.ceil(json.length / STATE_CHUNK_CHARS));
    for (let i = 0; i < chunks; i += 1) await this.ctx.storage.put(`state:${i}`, json.slice(i * STATE_CHUNK_CHARS, (i + 1) * STATE_CHUNK_CHARS));
    for (let i = chunks; i < previous; i += 1) await this.ctx.storage.delete(`state:${i}`);
    await this.ctx.storage.put("state:count", chunks);
  }

  /** Today's and yesterday's request counts only: older days can never be read again. */
  private async persistDailyCounts(sandboxId: string, nowMs: number): Promise<void> {
    const state = this.platform.exportSandboxState(sandboxId);
    const keep = new Set([0, 1].map((d) => `${sandboxId}:${new Date(nowMs - d * 86_400_000).toISOString().slice(0, 10)}`));
    const counts = (state?.dailyRequestCounts ?? []).filter(([key]) => keep.has(key));
    if (counts.length > 0) await this.ctx.storage.put("daily", counts);
  }

  private async scheduleExpiry(record: SandboxWorkerRecord): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) !== null) return;
    await this.ctx.storage.setAlarm(sandboxExpiryAlarmAt(record.expiresAt, Date.now()));
  }

  private async wipe(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.platform = this.freshPlatform();
  }

  private database(sandboxId: string, target: SqlTarget): D1Like & Partial<GuardedSandboxD1> {
    const db = this.platform.getDatabase(sandboxId);
    if (!db) throw new SandboxGuardrailError("SANDBOX_NOT_FOUND", 404, `Sandbox "${sandboxId}" has no database.`);
    return target === "raw" ? db.rawD1 : db.d1Binding;
  }

  async call(op: SandboxDoOp, nowMs: number): Promise<Envelope> {
    await this.ready;
    this.platform.setNow(() => nowMs);
    try {
      return { ok: true, value: await this.run(op, nowMs) };
    } catch (error) {
      return errorEnvelope(error);
    }
  }

  private async run(op: SandboxDoOp, nowMs: number): Promise<unknown> {
    const p = this.platform;
    switch (op.op) {
      case "getWorker":
        return plainWorker(p.getWorker(op.dispatchNamespace, op.sandboxId));
      case "getDatabase":
        return plainDatabase(p.getDatabase(op.sandboxId));
      case "getSandbox": {
        const found = p.getSandbox(op.sandboxId);
        return found ? { worker: plainWorker(found.worker), d1: plainDatabase(found.d1) } : null;
      }
      case "getSandboxUsage":
        return p.getSandboxUsage(op.sandboxId, op.atMs ?? nowMs);
      case "ensureDatabase": {
        const db = await p.ensureDatabase(op.sandboxId);
        await this.persist(op.sandboxId);
        return plainDatabase(db);
      }
      case "applyMigration":
        await p.applyMigration(op.sandboxId, op.migration);
        await this.persist(op.sandboxId);
        return null;
      case "putStoredGraph": {
        const stored = await p.putStoredGraph(op.sandboxId, op.workspaceId, op.graphId, op.graphJson, op.graphHash);
        await this.persist(op.sandboxId);
        return stored;
      }
      case "putScheduleRows": {
        const result = await p.putScheduleRows(op.sandboxId, op.schedules);
        await this.persist(op.sandboxId);
        return result;
      }
      case "putWorker": {
        const record = await p.putWorker(op.input);
        await this.persist(op.input.sandboxId);
        await this.scheduleExpiry(record);
        return plainWorker(record);
      }
      case "putSecret": {
        const record = p.putSecret(op.dispatchNamespace, op.sandboxId, op.secretName, op.secretValue);
        await this.persist(op.sandboxId);
        return plainWorker(record);
      }
      case "updateWorkerHashes":
        p.updateWorkerHashes(op.dispatchNamespace, op.sandboxId, op.hashes);
        await this.persist(op.sandboxId);
        return null;
      case "setDatabaseGraphHash":
        p.setDatabaseGraphHash(op.sandboxId, op.graphHash);
        await this.persist(op.sandboxId);
        return null;
      case "destroySandbox": {
        const removed = p.destroySandbox(op.dispatchNamespace, op.sandboxId);
        // The day's request count outlives a teardown, as it does in the in-memory platform.
        const daily = p.exportSandboxState(op.sandboxId)?.dailyRequestCounts ?? (await this.ctx.storage.get<Array<[string, number]>>("daily")) ?? [];
        await this.wipe();
        if (daily.length > 0) {
          this.platform.importSandboxState({ sandboxId: op.sandboxId, worker: null, database: null, versionCounter: 0, dailyRequestCounts: daily });
          await this.ctx.storage.put("daily", daily);
        }
        return removed;
      }
      case "sql": {
        const statement = this.database(op.sandboxId, op.target).prepare(op.query);
        const bound = op.params.length > 0 ? statement.bind(...op.params) : statement;
        if (op.mode === "first") return bound.first();
        if (op.mode === "all") return bound.all();
        return bound.run();
      }
      case "sqlBatch": {
        const db = this.database(op.sandboxId, op.target);
        const results: D1Result[] = [];
        for (const s of op.statements) {
          const statement = db.prepare(s.query);
          results.push(await (s.params.length > 0 ? statement.bind(...s.params) : statement).run());
        }
        return results;
      }
      case "storageStats": {
        const db = this.database(op.sandboxId, "guarded");
        return (db as GuardedSandboxD1).getStorageStats();
      }
      case "setSimulatedStorageStats": {
        const db = this.database(op.sandboxId, "guarded");
        (db as GuardedSandboxD1).setSimulatedStorageStats(op.stats);
        return null;
      }
    }
  }

  /** A request to the sandbox app, through the platform's guardrails (expiry, daily quota) and its app routes. */
  async dispatch(request: Request, nowMs: number, dispatchNamespace?: string): Promise<Response> {
    await this.ready;
    this.platform.setNow(() => nowMs);
    try {
      return await this.platform.dispatchRequest(request, { now: nowMs, ...(dispatchNamespace ? { dispatchNamespace } : {}) });
    } catch (error) {
      if (error instanceof SandboxGuardrailError) return error.toResponse();
      throw error;
    } finally {
      // Every dispatched request counts against the day's quota, whatever it answered.
      const sandboxId = extractSandboxIdFromRequest(request);
      if (sandboxId) await this.persistDailyCounts(sandboxId, nowMs);
    }
  }

  /** The 7-day sandbox has been expired for a day: everything it held is deleted. */
  async alarm(): Promise<void> {
    await this.ready;
    await this.wipe();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Studio's side: the SandboxPlatform that reaches each sandbox's Durable Object.

/** Studio's SandboxDO namespace, as far as this client needs it. */
export interface SandboxDoNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): unknown;
}

function sandboxIdOf(sandboxIdOrDbName: string): string {
  return sandboxIdOrDbName.startsWith("px_sbx_") ? sandboxIdOrDbName.slice("px_sbx_".length) : sandboxIdOrDbName;
}

export class DurableSandboxPlatform implements SandboxPlatform {
  private nowFn: () => number;
  /** A call that returned nothing to wait for (setSimulatedStorageStats); the next call goes after it. */
  private pending: Promise<unknown> = Promise.resolve();
  private readonly namespace: SandboxDoNamespace;
  readonly project: string;

  constructor(namespace: SandboxDoNamespace, project: string, options?: { now?: () => number }) {
    this.namespace = namespace;
    this.project = project;
    this.nowFn = options?.now ?? (() => Date.now());
  }

  setNow(now: () => number): void {
    this.nowFn = now;
  }

  now(): number {
    return this.nowFn();
  }

  private stub(sandboxId: string): SandboxDoRpc {
    return this.namespace.get(this.namespace.idFromName(sandboxDurableObjectName(this.project, sandboxId))) as SandboxDoRpc;
  }

  private async call<T>(sandboxId: string, op: SandboxDoOp): Promise<T> {
    await this.pending;
    return unwrapEnvelope<T>(await this.stub(sandboxId).call(op, this.nowFn()));
  }

  /** The sandbox database as a D1Like: each statement runs in the sandbox's DO (`guarded` applies the storage cap). */
  private remoteD1(sandboxId: string, target: SqlTarget): GuardedSandboxD1 {
    const known = new WeakMap<D1Statement, { query: string; params: unknown[] }>();
    const statement = (query: string, params: unknown[] = []): D1Statement => {
      const stmt: D1Statement = {
        bind: (...values: unknown[]) => statement(query, values),
        first: <Row = Record<string, unknown>>() => this.call<Row | null>(sandboxId, { op: "sql", sandboxId, target, query, params, mode: "first" }),
        run: () => this.call<D1Result>(sandboxId, { op: "sql", sandboxId, target, query, params, mode: "run" }),
        all: <Row = Record<string, unknown>>() => this.call<D1Result<Row>>(sandboxId, { op: "sql", sandboxId, target, query, params, mode: "all" }),
      };
      known.set(stmt, { query, params });
      return stmt;
    };
    return {
      prepare: (query) => statement(query),
      batch: (statements) =>
        this.call<D1Result[]>(sandboxId, {
          op: "sqlBatch",
          sandboxId,
          target,
          statements: statements.map((s) => {
            const entry = known.get(s);
            if (!entry) throw new Error("batch was given a statement this database did not prepare");
            return entry;
          }),
        }),
      exec: (query) => this.call<D1Result>(sandboxId, { op: "sql", sandboxId, target, query, params: [], mode: "run" }),
      getStorageStats: () => this.call<SandboxStorageStats>(sandboxId, { op: "storageStats", sandboxId }),
      setSimulatedStorageStats: (stats) => {
        this.pending = this.call(sandboxId, { op: "setSimulatedStorageStats", sandboxId, stats }).catch(() => undefined);
      },
    };
  }

  private withDatabase(sandboxId: string, record: PlainDatabase | null): SandboxDatabaseRecord | null {
    if (!record) return null;
    return { ...record, rawD1: this.remoteD1(sandboxId, "raw"), d1Binding: this.remoteD1(sandboxId, "guarded") };
  }

  async getWorker(dispatchNamespace: string, sandboxId: string): Promise<SandboxWorkerRecord | null> {
    return this.call<SandboxWorkerRecord | null>(sandboxId, { op: "getWorker", dispatchNamespace, sandboxId });
  }

  async getDatabase(sandboxIdOrDbName: string): Promise<SandboxDatabaseRecord | null> {
    const sandboxId = sandboxIdOf(sandboxIdOrDbName);
    return this.withDatabase(sandboxId, await this.call<PlainDatabase | null>(sandboxId, { op: "getDatabase", sandboxId }));
  }

  async getSandbox(sandboxId: string): Promise<{ worker: SandboxWorkerRecord | null; d1: SandboxDatabaseRecord | null } | null> {
    const found = await this.call<{ worker: SandboxWorkerRecord | null; d1: PlainDatabase | null } | null>(sandboxId, { op: "getSandbox", sandboxId });
    return found ? { worker: found.worker, d1: this.withDatabase(sandboxId, found.d1) } : null;
  }

  async getSandboxUsage(sandboxId: string, nowMs?: number): Promise<SandboxUsage> {
    return this.call<SandboxUsage>(sandboxId, { op: "getSandboxUsage", sandboxId, ...(nowMs !== undefined ? { atMs: nowMs } : {}) });
  }

  /** Each sandbox is its own Durable Object, so there is no list here: Studio's studio_sandboxes rows are the index. */
  listActiveSandboxes(): SandboxWorkerRecord[] {
    return [];
  }

  async ensureDatabase(sandboxId: string): Promise<SandboxDatabaseRecord> {
    return this.withDatabase(sandboxId, await this.call<PlainDatabase>(sandboxId, { op: "ensureDatabase", sandboxId }))!;
  }

  async applyMigration(sandboxId: string, migration: { name: string; sql: string; sha256: string }): Promise<void> {
    await this.call(sandboxId, { op: "applyMigration", sandboxId, migration });
  }

  async putStoredGraph(
    sandboxId: string,
    workspaceId: string,
    graphId: string,
    graphJson: string,
    graphHash?: string,
  ): Promise<{ graphId: string; updatedAt: string }> {
    return this.call(sandboxId, { op: "putStoredGraph", sandboxId, workspaceId, graphId, graphJson, ...(graphHash !== undefined ? { graphHash } : {}) });
  }

  async putScheduleRows(sandboxId: string, schedules: Array<Record<string, unknown>>): Promise<{ count: number; updatedAt: string }> {
    return this.call(sandboxId, { op: "putScheduleRows", sandboxId, schedules });
  }

  async putWorker(input: SandboxPutWorkerInput): Promise<SandboxWorkerRecord> {
    // A custom handler is an in-process test hook; a sandbox in a Durable Object runs the platform's own app routes.
    const { customHandler: _handler, ...plain } = input;
    return this.call<SandboxWorkerRecord>(input.sandboxId, { op: "putWorker", input: plain });
  }

  async putSecret(dispatchNamespace: string, sandboxId: string, secretName: string, secretValue: string): Promise<SandboxWorkerRecord> {
    return this.call<SandboxWorkerRecord>(sandboxId, { op: "putSecret", dispatchNamespace, sandboxId, secretName, secretValue });
  }

  async updateWorkerHashes(dispatchNamespace: string, sandboxId: string, hashes: { buildHash?: string; codeHash?: string; graphHash?: string }): Promise<void> {
    await this.call(sandboxId, { op: "updateWorkerHashes", dispatchNamespace, sandboxId, hashes });
  }

  async setDatabaseGraphHash(sandboxId: string, graphHash: string): Promise<void> {
    await this.call(sandboxId, { op: "setDatabaseGraphHash", sandboxId, graphHash });
  }

  async destroySandbox(dispatchNamespace: string, sandboxId: string): Promise<{ removedWorker: boolean; removedDatabase: boolean }> {
    return this.call(sandboxId, { op: "destroySandbox", dispatchNamespace, sandboxId });
  }

  async dispatchRequest(request: Request, options?: number | { dispatchNamespace?: string; now?: number }): Promise<Response> {
    const sandboxId = extractSandboxIdFromRequest(request);
    if (!sandboxId) {
      return new Response(
        JSON.stringify({
          error: {
            code: "SANDBOX_NOT_FOUND",
            message: "Could not resolve sandboxId from hostname (<sandboxId>.sandbox.projectx.dev) or x-px-sandbox-id header.",
          },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    const opts = typeof options === "object" && options !== null ? options : undefined;
    const nowMs = typeof options === "number" ? options : typeof opts?.now === "number" ? opts.now : this.nowFn();
    return this.stub(sandboxId).dispatch(request, nowMs, opts?.dispatchNamespace);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Which platform Studio uses.

export class StudioSandboxConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudioSandboxConfigError";
  }
}

export interface StudioSandboxEnv {
  SANDBOX_DO?: SandboxDoNamespace;
  /** "memory": the in-memory platform of one isolate (tests and local harnesses only; refused outside test/development). */
  PX_SANDBOX_PLATFORM?: string;
  PX_ENVIRONMENT?: string;
}

/**
 * The hosted sandbox platform for a project: its Durable Objects (SANDBOX_DO), or, only with PX_SANDBOX_PLATFORM=memory
 * and PX_ENVIRONMENT test or development, the given in-memory platform. Anything else is a configuration error: Studio
 * never falls back to per-isolate memory, where requests on another isolate would not find the sandbox.
 */
export function selectSandboxPlatform(env: StudioSandboxEnv, project: string, memory: () => SandboxDispatchPlatform): SandboxPlatform {
  const requested = (env.PX_SANDBOX_PLATFORM ?? "").trim().toLowerCase();
  if (requested === "memory") {
    const environment = (env.PX_ENVIRONMENT ?? "").trim().toLowerCase();
    if (environment !== "test" && environment !== "development") {
      throw new StudioSandboxConfigError(
        `PX_SANDBOX_PLATFORM=memory is refused unless PX_ENVIRONMENT is "test" or "development" (it is ${environment ? `"${environment}"` : "unset"})`,
      );
    }
    return memory();
  }
  if (requested !== "" && requested !== "durable-object") {
    throw new StudioSandboxConfigError(`PX_SANDBOX_PLATFORM must be "durable-object" or "memory", not "${requested}"`);
  }
  if (!env.SANDBOX_DO) {
    throw new StudioSandboxConfigError("the SANDBOX_DO Durable Object binding is missing: the hosted sandbox needs it");
  }
  return new DurableSandboxPlatform(env.SANDBOX_DO, project);
}
