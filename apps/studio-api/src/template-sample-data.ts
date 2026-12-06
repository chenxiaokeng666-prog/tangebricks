// Story 8.12: template sample data in the sandbox. Each starter template declares a few plain sample rows for its own
// data table, and the first sandbox deploy of a project made from that template writes them into the sandbox database,
// so Try your app's sample request (8.11) shows real rows.
//
// The rules:
//   - Rows hold only the entity's declared fields and must fit them (validateSampleRows); id, workspace_id and the times
//     are added when they are written. Every row goes into one workspace, STUDIO_PREVIEW_WORKSPACE.
//   - A project is a template project when a template was applied to it (studio_project_templates in STUDIO_DB).
//   - A table is seeded once in the life of a sandbox database: only when it has no marker (px_sample_data, in the
//     sandbox database itself) and no rows. Its rows and its marker are written in one batch. A table that already has
//     rows is marked and never seeded, so the person's own data always wins; deleting sample rows is never undone.
//   - Seeding never throws: a refusal is reported as a skipped step with what happened and how to retry (no marker is
//     written, so the next deploy tries again), and the deploy carries on.
//   - Only the hosted sandbox deploy calls seedSandboxSampleData; environment (BYOC) deploys never do.
import type { D1Like } from "@tangebricks/sdk";
import { tableName as entityTableName } from "@tangebricks/sdk";
import { isSecretColumnName } from "../../../packages/deploy/src/worker/data-browser.ts";
import { STUDIO_PREVIEW_WORKSPACE } from "./preview-workspace.ts";
import type { StarterTemplateId } from "./templates.ts";

export type SampleValue = string | number | boolean;
export type SampleRow = Record<string, SampleValue>;

export interface TemplateSampleData {
  /** The one workspace every sample row belongs to. */
  workspaceId: string;
  /** Rows by entity name (the blueprint's name, not the table's). */
  tables: Record<string, SampleRow[]>;
}

/** The marker table, in the sandbox database: one row per table that sample data was considered for. */
export const SAMPLE_DATA_MARKER_TABLE = "px_sample_data";

export const STARTER_TEMPLATE_SAMPLE_DATA: Record<StarterTemplateId, TemplateSampleData> = {
  // A small credit ledger: three people buying and using credits.
  "ai-credits-saas": {
    workspaceId: STUDIO_PREVIEW_WORKSPACE,
    tables: {
      usage_ledgers: [
        { title: "Asha Rao bought 500 credits on the Starter plan", status: "active" },
        { title: "Asha Rao used 40 credits to summarise a sales call", status: "active" },
        { title: "Ben Okafor bought 2000 credits on the Pro plan", status: "active" },
        { title: "Ben Okafor used 120 credits to draft three product descriptions", status: "active" },
        { title: "Chen Li used 15 credits to translate a support reply", status: "active" },
        { title: "Chen Li's 100 trial credits ran out", status: "archived" },
      ],
    },
  },
  "b2b-workspace-app": {
    workspaceId: STUDIO_PREVIEW_WORKSPACE,
    tables: {
      projects: [
        { title: "Website relaunch", status: "active" },
        { title: "Quarterly security review", status: "active" },
        { title: "Customer onboarding checklist", status: "active" },
        { title: "Move billing to the new provider", status: "archived" },
      ],
    },
  },
  marketplace: {
    workspaceId: STUDIO_PREVIEW_WORKSPACE,
    tables: {
      listings: [
        { title: "Handmade ceramic mug", price_cents: 2400 },
        { title: "Vintage film camera", price_cents: 18500 },
        { title: "Hand-drawn city map print", price_cents: 3200 },
        { title: "Wool knit scarf", price_cents: 4500 },
      ],
    },
  },
  "stripe-discord-ops": {
    workspaceId: STUDIO_PREVIEW_WORKSPACE,
    tables: {
      payment_events: [
        { title: "Payment received from Asha Rao for the Pro plan", status: "active", amount_cents: 4900 },
        { title: "Card declined for Ben Okafor on the Starter plan", status: "active", amount_cents: 1900 },
        { title: "Refund sent to Chen Li", status: "archived", amount_cents: 1900 },
        { title: "Payment received from Dana Park for the Starter plan", status: "active", amount_cents: 900 },
      ],
    },
  },
  // The reference app generates text with AI and charges credits for it.
  "reference-ai-saas": {
    workspaceId: STUDIO_PREVIEW_WORKSPACE,
    tables: {
      usage_ledgers: [
        { title: "Asha Rao signed up and got 100 free credits", status: "active" },
        { title: "Asha Rao used 8 credits to generate a product tagline", status: "active" },
        { title: "Ben Okafor bought 1000 credits on the Pro plan", status: "active" },
        { title: "Ben Okafor used 25 credits to write a welcome email", status: "active" },
        { title: "Chen Li's unused credits expired at the end of the month", status: "archived" },
      ],
    },
  },
};

export function templateSampleData(templateId: string): TemplateSampleData | null {
  return Object.prototype.hasOwnProperty.call(STARTER_TEMPLATE_SAMPLE_DATA, templateId) ? STARTER_TEMPLATE_SAMPLE_DATA[templateId as StarterTemplateId] : null;
}

/** The part of an entity declaration the checks read. */
export interface SampleEntityField {
  name: string;
  type: string;
  required?: boolean;
  maxLength?: number;
  values?: readonly string[];
  min?: number;
  max?: number;
}
export interface SampleEntity {
  name: string;
  fields: readonly SampleEntityField[];
}

const TEXT_TYPES = new Set(["text", "string", "longtext"]);

/** Why `rows` don't fit `entity`, one line each; empty when they all fit. */
export function validateSampleRows(entity: SampleEntity, rows: readonly SampleRow[]): string[] {
  const problems: string[] = [];
  const fields = new Map(entity.fields.map((f) => [f.name, f]));
  rows.forEach((row, index) => {
    const at = `${entity.name} row ${index + 1}`;
    for (const field of entity.fields) {
      if (field.required && (row[field.name] === undefined || row[field.name] === "")) problems.push(`${at}: ${field.name} is required`);
    }
    for (const [name, value] of Object.entries(row)) {
      const field = fields.get(name);
      if (!field) {
        problems.push(`${at}: ${name} is not a field of ${entity.name}`);
        continue;
      }
      if (isSecretColumnName(name)) problems.push(`${at}: ${name} reads as a secret column`);
      if (TEXT_TYPES.has(field.type)) {
        if (typeof value !== "string") problems.push(`${at}: ${name} must be text`);
        else if (typeof field.maxLength === "number" && value.length > field.maxLength) problems.push(`${at}: ${name} is longer than ${field.maxLength}`);
      } else if (field.type === "number" || field.type === "integer") {
        if (typeof value !== "number" || !Number.isFinite(value) || (field.type === "integer" && !Number.isInteger(value))) {
          problems.push(`${at}: ${name} must be a ${field.type}`);
        } else if ((typeof field.min === "number" && value < field.min) || (typeof field.max === "number" && value > field.max)) {
          problems.push(`${at}: ${name} is out of range`);
        }
      } else if (field.type === "enum") {
        if (typeof value !== "string" || !(field.values ?? []).includes(value))
          problems.push(`${at}: ${name} must be one of ${(field.values ?? []).join(", ")}`);
      } else if (field.type === "boolean") {
        if (typeof value !== "boolean") problems.push(`${at}: ${name} must be true or false`);
      } else {
        problems.push(`${at}: ${name} is a ${field.type} field, which sample rows don't fill`);
      }
    }
  });
  return problems;
}

// --- Which projects are template projects (STUDIO_DB) ---

/** Records the template a project's blueprint now comes from; null clears it (the blueprint was replaced by another). */
export async function recordProjectTemplate(db: D1Like, project: string, templateId: string | null, revision: number | null, nowIso: string): Promise<void> {
  if (templateId === null) {
    await db.prepare("DELETE FROM studio_project_templates WHERE project_id = ?").bind(project).run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO studio_project_templates (project_id, template_id, revision, applied_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET template_id = excluded.template_id, revision = excluded.revision, applied_at = excluded.applied_at`,
    )
    .bind(project, templateId, revision, nowIso)
    .run();
}

export async function loadProjectTemplate(db: D1Like, project: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT template_id FROM studio_project_templates WHERE project_id = ? LIMIT 1")
    .bind(project)
    .first<{ template_id: string }>()
    .catch(() => null);
  return row?.template_id && templateSampleData(row.template_id) ? row.template_id : null;
}

// --- Seeding a sandbox database ---

export interface SampleSeedOutcome {
  action: "create" | "unchanged";
  status: "succeeded" | "skipped";
  /** One plain sentence, shown as the step's sentence. */
  summary: string;
  rowsAdded: number;
}

type TableResult = { table: string; entity: string; kind: "added"; rows: number } | { table: string; entity: string; kind: "already" | "had-rows" | "no-fit" };

function failureReason(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === "SANDBOX_STORAGE_CAP_EXCEEDED") return "the sandbox database is full";
  return "the sandbox database refused them";
}

/**
 * Writes the template's sample rows into a sandbox database's empty, never-seeded tables. `readDb` is the database's raw
 * binding, `writeDb` its guarded one (the storage cap applies). Never throws.
 */
export async function seedSandboxSampleData(params: {
  templateId: string;
  entities: readonly SampleEntity[];
  readDb: D1Like;
  writeDb: D1Like;
  nowIso: string;
}): Promise<SampleSeedOutcome> {
  const sample = templateSampleData(params.templateId);
  if (!sample) {
    return { action: "unchanged", status: "skipped", summary: "This template has no sample rows.", rowsAdded: 0 };
  }
  try {
    await params.readDb
      .prepare(
        `CREATE TABLE IF NOT EXISTS "${SAMPLE_DATA_MARKER_TABLE}" ("table_name" TEXT PRIMARY KEY, "template_id" TEXT NOT NULL, "rows_added" INTEGER NOT NULL, "seeded_at" TEXT NOT NULL)`,
      )
      .run();
    // Read whole (it holds one row per seeded table) and compared here: the tests' in-memory database ignores WHERE.
    const marked = new Set(
      ((await params.readDb.prepare(`SELECT "table_name" FROM "${SAMPLE_DATA_MARKER_TABLE}"`).all<{ table_name: unknown }>()).results ?? [])
        .map((r) => r.table_name)
        .filter((name): name is string => typeof name === "string"),
    );

    const results: TableResult[] = [];
    const writes = [];
    const marker = (table: string, rowsAdded: number) =>
      params.writeDb
        .prepare(`INSERT INTO "${SAMPLE_DATA_MARKER_TABLE}" ("table_name", "template_id", "rows_added", "seeded_at") VALUES (?1, ?2, ?3, ?4)`)
        .bind(table, params.templateId, rowsAdded, params.nowIso);
    for (const [entityName, rows] of Object.entries(sample.tables)) {
      const table = entityTableName({ name: entityName });
      const entity = params.entities.find((e) => e.name === entityName);
      if (!entity || rows.length === 0 || validateSampleRows(entity, rows).length > 0) {
        results.push({ table, entity: entityName, kind: "no-fit" });
        continue;
      }
      if (marked.has(table)) {
        results.push({ table, entity: entityName, kind: "already" });
        continue;
      }
      const count = await params.readDb.prepare(`SELECT COUNT(*) AS cnt FROM "${table}"`).first<{ cnt?: number }>();
      if (Number(count?.cnt ?? 0) > 0) {
        writes.push(marker(table, 0));
        results.push({ table, entity: entityName, kind: "had-rows" });
        continue;
      }
      rows.forEach((row, index) => {
        const id = `sample-${entityName.replace(/_/g, "-")}-${String(index + 1).padStart(2, "0")}`;
        const columns = ["id", "workspace_id", ...Object.keys(row)];
        const values = [id, sample.workspaceId, ...Object.values(row).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v))];
        writes.push(
          params.writeDb
            .prepare(`INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `?${i + 1}`).join(", ")})`)
            .bind(...values),
        );
      });
      writes.push(marker(table, rows.length));
      results.push({ table, entity: entityName, kind: "added", rows: rows.length });
    }
    // Rows and markers together: on the sandbox's Durable Object a batch is one transaction, so a refusal leaves nothing.
    if (writes.length > 0) await params.writeDb.batch(writes);

    const added = results.filter((r): r is Extract<TableResult, { kind: "added" }> => r.kind === "added");
    if (added.length > 0) {
      const rowsAdded = added.reduce((sum, r) => sum + r.rows, 0);
      return {
        action: "create",
        status: "succeeded",
        summary: `Added ${rowsAdded} sample rows to ${added.map((r) => r.entity).join(", ")}.`,
        rowsAdded,
      };
    }
    const first = results[0];
    const summary =
      first?.kind === "already"
        ? "The sample rows were added on the first deploy, so your data is left as it is."
        : first?.kind === "had-rows"
          ? `${first.entity} already has rows, so no sample rows were added.`
          : "This version of your app has no table the template's sample rows fit, so none were added.";
    return { action: "unchanged", status: "skipped", summary, rowsAdded: 0 };
  } catch (error) {
    // The error's name and code only: a database message can quote the values it refused.
    const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
    console.error("sandbox sample data was not added:", error instanceof Error ? error.name : "error", typeof code === "string" ? code : "");
    return {
      action: "unchanged",
      status: "skipped",
      summary: `Sample data wasn't added because ${failureReason(error)}. Your app works without it; deploy again to try once more.`,
      rowsAdded: 0,
    };
  }
}
