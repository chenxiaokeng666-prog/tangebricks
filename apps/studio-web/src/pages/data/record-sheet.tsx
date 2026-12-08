import { useState } from "react";
import type { DataBrowserColumnPayload } from "../../api.ts";
import { RECORDS_COPY } from "../../copy/data.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Field } from "../../ui/field.tsx";
import { Input } from "../../ui/input.tsx";
import { Sheet, SheetSection } from "../../ui/sheet.tsx";
import type { SheetConfirm } from "../../ui/sheet.tsx";

// Story 10.8 (EXPERIENCE.md Data, Records; component-specs 12): adding or editing one record. The fields Studio sets
// (id, workspace, timestamps) are shown, never edited. Save asks an inline confirm naming the record, the fields that
// change and the workspace; the write is sent only from there. An edit sends only the fields the user changed, so a
// change someone else made meanwhile to another field survives; if the record changed since it was opened, Save says so
// first and "Use latest" starts again from the current values.

export type RecordRow = Record<string, unknown>;

/** The columns Studio sets on every record; the data browser never takes them from a form. */
const STUDIO_SET = new Set(["id", "workspace_id", "created_at", "updated_at"]);

function editableColumns(columns: readonly DataBrowserColumnPayload[]): DataBrowserColumnPayload[] {
  return columns.filter((c) => !c.readOnly && !STUDIO_SET.has(c.name));
}

export function isNumericColumn(column: Pick<DataBrowserColumnPayload, "type">): boolean {
  const type = column.type.toUpperCase();
  return type.includes("INT") || type.includes("NUM") || type.includes("REAL") || type.includes("FLOA") || type.includes("DOUB");
}

/** A cell's value as text in a field (null and undefined are empty). */
export function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** The value to send for a field's text: a number for a numeric column (empty is 0 when required, else null). */
function fromText(column: DataBrowserColumnPayload, raw: string): unknown {
  if (!isNumericColumn(column)) return raw;
  if (raw.trim() === "") return column.notNull ? 0 : null;
  return Number(raw);
}

function numberProblem(column: DataBrowserColumnPayload, raw: string): string | undefined {
  return isNumericColumn(column) && raw.trim() !== "" && !Number.isFinite(Number(raw)) ? `Enter a number for ${column.name}.` : undefined;
}

export type RecordSheetMode = { kind: "add" } | { kind: "edit"; rowId: string; base: RecordRow };

export type RecordSave = { operation: "insert"; row: RecordRow } | { operation: "update"; rowId: string; patch: RecordRow; fields: string[] };

export interface RecordSheetProps {
  mode: RecordSheetMode;
  table: string;
  workspace: string;
  columns: readonly DataBrowserColumnPayload[];
  /** The record's current values, read again just before Save; null when it is gone, undefined when unknown. */
  readLatest?: () => Promise<RecordRow | null | undefined>;
  /** Why the record can't be changed here; the sheet then only shows it. */
  readOnlyReason: string | null;
  /** Another write is still saving. */
  busy: boolean;
  /** A write is being sent from this sheet. */
  saving: boolean;
  /** The refusal of the last save from this sheet: the copy's sentence, and the code for Details. */
  failure: { text: string; details: string | null } | null;
  onSave: (save: RecordSave) => void;
  onClose: () => void;
}

function draftOf(columns: readonly DataBrowserColumnPayload[], row: RecordRow | null): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const column of editableColumns(columns)) draft[column.name] = row ? asText(row[column.name]) : "";
  return draft;
}

export function RecordSheet({ mode, table, workspace, columns, readLatest, readOnlyReason, busy, saving, failure, onSave, onClose }: RecordSheetProps) {
  const editable = editableColumns(columns);
  const [base, setBase] = useState<RecordRow | null>(mode.kind === "edit" ? mode.base : null);
  const [draft, setDraft] = useState<Record<string, string>>(() => draftOf(columns, mode.kind === "edit" ? mode.base : null));
  const [confirm, setConfirm] = useState<SheetConfirm | null>(null);
  // The latest values of a record that changed since it was opened, once the user has been told.
  const [changed, setChanged] = useState<RecordRow | null>(null);
  const [gone, setGone] = useState(false);
  const [checking, setChecking] = useState(false);
  const [showProblems, setShowProblems] = useState(false);

  const changedFields = base ? editable.filter((c) => draft[c.name] !== asText(base[c.name])).map((c) => c.name) : [];
  const problems = editable.map((c) => numberProblem(c, draft[c.name] ?? "")).filter((p): p is string => Boolean(p));

  const saveReason = readOnlyReason
    ? readOnlyReason
    : busy && !saving
      ? RECORDS_COPY.busy
      : mode.kind === "edit" && changedFields.length === 0
        ? RECORDS_COPY.sheet.nothingChanged
        : gone
          ? RECORDS_COPY.sheet.goneTitle
          : undefined;

  const askConfirm = (save: RecordSave) => {
    const title = save.operation === "insert" ? RECORDS_COPY.confirm.addTitle(table) : RECORDS_COPY.confirm.editTitle(save.rowId);
    const consequence =
      save.operation === "insert" ? RECORDS_COPY.confirm.addConsequence(workspace) : RECORDS_COPY.confirm.editConsequence(save.fields, workspace);
    setConfirm({
      title,
      consequence,
      confirmLabel: save.operation === "insert" ? RECORDS_COPY.confirm.addLabel : RECORDS_COPY.confirm.editLabel,
      onCancel: () => setConfirm(null),
      onConfirm: () => {
        setConfirm(null);
        onSave(save);
      },
    });
  };

  const save = async () => {
    if (saveReason) return;
    if (problems.length > 0) {
      setShowProblems(true);
      return;
    }
    if (mode.kind === "add") {
      const row: RecordRow = {};
      for (const column of editable) row[column.name] = fromText(column, draft[column.name] ?? "");
      askConfirm({ operation: "insert", row });
      return;
    }
    // Concurrent edits: read the record again; if it changed since it was opened (and the user hasn't seen that change
    // yet), say so before anything is sent.
    if (readLatest) {
      setChecking(true);
      let latest: RecordRow | null | undefined;
      try {
        latest = await readLatest();
      } finally {
        setChecking(false);
      }
      if (latest === null) {
        setGone(true);
        return;
      }
      if (latest && base) {
        const differs = editable.some((c) => asText(latest[c.name]) !== asText(base[c.name]));
        const alreadyTold = changed !== null && editable.every((c) => asText(latest[c.name]) === asText(changed[c.name]));
        if (differs && !alreadyTold) {
          setChanged(latest);
          return;
        }
      }
    }
    const patch: RecordRow = {};
    const byName = new Map(editable.map((c) => [c.name, c]));
    for (const name of changedFields) patch[name] = fromText(byName.get(name)!, draft[name] ?? "");
    askConfirm({ operation: "update", rowId: mode.rowId, patch, fields: changedFields });
  };

  const useLatest = () => {
    if (!changed) return;
    setBase(changed);
    setDraft(draftOf(columns, changed));
    setChanged(null);
  };

  const title = mode.kind === "add" ? RECORDS_COPY.sheet.addTitle(table) : RECORDS_COPY.sheet.editTitle(mode.rowId);
  const shownRow = mode.kind === "edit" ? (base ?? mode.base) : null;
  const studioSet = shownRow ? columns.filter((c) => !editable.includes(c)) : [];

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
      title={title}
      description={RECORDS_COPY.sheet.description(workspace)}
      confirm={confirm}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving} disabledReason={RECORDS_COPY.busy}>
            {RECORDS_COPY.sheet.cancel}
          </Button>
          <Button
            variant="primary"
            data-testid="record-sheet-save"
            loading={saving || checking}
            onClick={() => void save()}
            disabled={Boolean(saveReason)}
            disabledReason={saveReason ?? ""}
          >
            {saving ? RECORDS_COPY.sheet.saving : RECORDS_COPY.sheet.save}
          </Button>
        </>
      }
    >
      {failure ? (
        <div role="alert" data-testid="record-sheet-error">
          <Callout variant="danger" title={RECORDS_COPY.sheet.failedTitle} details={failure.details ?? undefined}>
            {failure.text}
          </Callout>
        </div>
      ) : null}
      {gone ? (
        <div data-testid="record-sheet-gone">
          <Callout variant="warn" title={RECORDS_COPY.sheet.goneTitle} />
        </div>
      ) : changed ? (
        <div data-testid="record-sheet-changed">
          <Callout variant="warn" title={RECORDS_COPY.sheet.changedTitle} action={{ label: RECORDS_COPY.sheet.useLatest, onClick: useLatest }}>
            {RECORDS_COPY.sheet.changedBody}
          </Callout>
        </div>
      ) : null}
      <SheetSection title={RECORDS_COPY.sheet.fields}>
        <div className="flex min-w-0 flex-col gap-4">
          {editable.map((column) => {
            const problem = numberProblem(column, draft[column.name] ?? "");
            return (
              <Field
                key={column.name}
                label={column.name}
                helper={column.type.toLowerCase()}
                error={problem}
                showError={showProblems}
                {...(readOnlyReason ? { disabledReason: readOnlyReason } : {})}
              >
                <Input
                  mono
                  inputMode={isNumericColumn(column) ? "decimal" : undefined}
                  data-testid={`record-field-${column.name}`}
                  value={draft[column.name] ?? ""}
                  onChange={(event) => setDraft((prev) => ({ ...prev, [column.name]: event.target.value }))}
                />
              </Field>
            );
          })}
        </div>
      </SheetSection>
      {studioSet.length > 0 && shownRow ? (
        <SheetSection title={RECORDS_COPY.sheet.keptByStudio}>
          <dl className="grid min-w-0 grid-cols-3 gap-x-4 gap-y-2">
            {studioSet.map((column) => (
              <div key={column.name} className="contents">
                <dt className="type-caption text-text-secondary">{column.name}</dt>
                <dd className="col-span-2 min-w-0 truncate type-mono text-text-primary">{asText(shownRow[column.name])}</dd>
              </div>
            ))}
          </dl>
        </SheetSection>
      ) : null}
    </Sheet>
  );
}
