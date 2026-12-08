import { INSPECTOR_COPY, humanizeSettingKey } from "../../copy/inspector.ts";
import type { BlueprintState, CatalogBrickManifest, CatalogSettingDefinition, StudioValidationIssue } from "../../types.ts";

// Story 10.4 (EXPERIENCE.md Bricks, Inspector; component-specs 3, 4, 11): the brick inspector's Settings, worked out
// without React. The form is generated from the brick's setting types: a whole number with a range of at most a million
// is a slider with its number input, a wider one a number field, a number or text a field, a choice a select, and a
// yes/no a switch; each declared secret is a secret field (a saved secret, or a new value).
//
// Edits are a draft of overrides over the brick's current settings, so a change someone else makes does not wipe
// them; the unsaved count is the overrides that differ from the current value. Save turns the draft into one
// configure_brick (the full settings, as the legacy inspector sent them) and a bind_secret_ref per changed secret, as
// one revision. A typed secret value is sealed first under a fresh handle of this brick, never over one in use.

/** Above this range a whole number gets a number field alone: a slider over billions of steps can't be aimed. */
export const SLIDER_MAX_RANGE = 1_000_000;

type BrickSettingKind = "slider" | "number" | "text" | "choice" | "switch";

export interface BrickSettingField {
  key: string;
  kind: BrickSettingKind;
  label: string;
  helper?: string;
  def: CatalogSettingDefinition;
  options?: Array<{ value: string; label: string }>;
}

export interface BrickSecretField {
  name: string;
  optional: boolean;
  /** Studio generates its value on an approved preview deploy (`generate` in the manifest). */
  generated: boolean;
}

export type BrickSecretDraft = { kind: "saved"; handle: string } | { kind: "new"; value: string };

/** The brick's pending edits: overrides over its current settings, and the secrets to bind or seal. */
export interface BrickDraft {
  brickId: string;
  /** The revision the first edit was made on; Save sends it, so an overlapping change made since is a conflict. */
  baseRevision: number;
  config: Record<string, unknown>;
  secrets: Record<string, BrickSecretDraft>;
}

export function emptyBrickDraft(brickId: string, revision: number): BrickDraft {
  return { brickId, baseRevision: revision, config: {}, secrets: {} };
}

function kindOf(def: CatalogSettingDefinition): BrickSettingKind {
  switch (def.type) {
    case "integer":
      return def.max - def.min <= SLIDER_MAX_RANGE ? "slider" : "number";
    case "number":
      return "number";
    case "enum":
      return "choice";
    case "boolean":
      return "switch";
    case "string":
      return "text";
  }
}

/** The brick's settings, in the manifest's order, each with its control and plain label. */
export function brickSettingFields(manifest: CatalogBrickManifest): BrickSettingField[] {
  return Object.entries(manifest.settings ?? {}).map(([key, def]) => {
    const meta = manifest.ui?.settings?.[key];
    const helper = meta?.helpText ?? meta?.help;
    const kind = kindOf(def);
    return {
      key,
      kind,
      label: meta?.label ?? humanizeSettingKey(key),
      ...(helper ? { helper } : {}),
      def,
      ...(def.type === "enum" ? { options: def.values.map((value) => ({ value, label: value })) } : {}),
    };
  });
}

/** The brick's declared secrets. */
export function brickSecretFields(manifest: CatalogBrickManifest): BrickSecretField[] {
  return (manifest.secrets ?? []).map((s) =>
    typeof s === "string" ? { name: s, optional: false, generated: false } : { name: s.name, optional: s.optional === true, generated: Boolean(s.generate) },
  );
}

/** The handles bound to the brick's secrets now, by secret name. */
export function boundBrickSecrets(state: Pick<BlueprintState, "secretRefs"> | null, brickId: string): Record<string, string> {
  const bound: Record<string, string> = {};
  for (const ref of state?.secretRefs ?? []) {
    if (ref.targetKind === "brick" && ref.targetId === brickId) bound[ref.secretName] = ref.ref;
  }
  return bound;
}

/** A setting's value as the brick holds it now (its default when unset). */
export function currentBrickValue(field: BrickSettingField, config: Readonly<Record<string, unknown>> | undefined): unknown {
  return config && field.key in config ? config[field.key] : field.def.default;
}

/** A value as a text field shows it. */
export function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : String(value);
}

/** What an edited value is stored as: a typed number is a number. */
function storedBrickValue(def: CatalogSettingDefinition, value: unknown): unknown {
  if ((def.type === "integer" || def.type === "number") && typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  }
  return value;
}

/** Why a setting's value can't be saved, in a sentence, or nothing. */
export function brickSettingError(def: CatalogSettingDefinition, value: unknown): string | undefined {
  const e = INSPECTOR_COPY.errors;
  const text = asText(value).trim();
  switch (def.type) {
    case "integer": {
      if (text === "") return e.required;
      const n = Number(text);
      if (!Number.isInteger(n) || n < def.min || n > def.max) return e.wholeNumber(def.min, def.max);
      return undefined;
    }
    case "number": {
      if (text === "") return e.required;
      const n = Number(text);
      if (!Number.isFinite(n)) return e.number;
      if (def.min !== undefined && n < def.min) return e.atLeast(def.min);
      if (def.max !== undefined && n > def.max) return e.atMost(def.max);
      return undefined;
    }
    case "enum":
      return def.values.includes(asText(value)) ? undefined : e.choice;
    case "boolean":
      return typeof value === "boolean" ? undefined : e.choice;
    case "string": {
      const raw = asText(value);
      if (def.minLength !== undefined && raw.length < def.minLength) return e.tooShort(def.minLength);
      if (def.maxLength !== undefined && raw.length > def.maxLength) return e.tooLong(def.maxLength);
      return undefined;
    }
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The secret's change key in the unsaved list. */
const secretKey = (name: string) => `secret:${name}`;

/** Whether a secret's draft differs from what is bound: a picked other handle, or a typed value. */
function secretChanged(draft: BrickSecretDraft | undefined, bound: string | undefined): boolean {
  if (!draft) return false;
  if (draft.kind === "new") return draft.value.trim() !== "";
  return draft.handle !== "" && draft.handle !== (bound ?? "");
}

/** The draft's edits that differ from the brick as it is now: setting keys, then `secret:<NAME>`. */
export function changedBrickKeys(
  draft: BrickDraft,
  config: Readonly<Record<string, unknown>> | undefined,
  fields: readonly BrickSettingField[],
  bound: Readonly<Record<string, string>>,
): string[] {
  const keys: string[] = [];
  for (const field of fields) {
    if (!(field.key in draft.config)) continue;
    if (!same(storedBrickValue(field.def, draft.config[field.key]), currentBrickValue(field, config))) keys.push(field.key);
  }
  for (const [name, secret] of Object.entries(draft.secrets)) {
    if (secretChanged(secret, bound[name])) keys.push(secretKey(name));
  }
  return keys;
}

/**
 * The brick's full settings after the draft, as configure_brick sends them: every declared setting with its value (the
 * draft's, else the current one, else the default). An empty text whose default is empty means "not set" and is left
 * out, as MCP does, so the blueprint (and its hash) is the same whichever surface configured the brick.
 */
export function brickConfig(
  draft: BrickDraft | null,
  config: Readonly<Record<string, unknown>> | undefined,
  fields: readonly BrickSettingField[],
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = draft && field.key in draft.config ? draft.config[field.key] : currentBrickValue(field, config);
    const value = storedBrickValue(field.def, raw);
    if (value === "" && (field.def.default ?? "") === "") continue;
    next[field.key] = value;
  }
  return next;
}

/**
 * The handle a new value for this brick's secret is sealed under: never one already in use, so a Save can't overwrite
 * another brick's (or this one's current) secret. The old secret keeps working until the commit that rebinds lands.
 */
export function brickSecretHandle(brickId: string, secretName: string, taken: readonly string[]): string {
  const slug = (s: string) =>
    s
      .replace(/[^a-z0-9]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase();
  // 4 + 50 + "_key" + up to 6 digits stays within a handle's 64 characters.
  const stem = `sec_${slug(brickId)}_${slug(secretName)}`.slice(0, 54);
  let handle = `${stem}_key`;
  for (let n = 2; taken.includes(handle); n++) handle = `${stem}_key${n}`;
  return handle;
}

/** The ops Save sends, as one revision: configure_brick when a setting changed, and a bind per changed secret. */
export function brickSaveOps(
  draft: BrickDraft,
  config: Readonly<Record<string, unknown>> | undefined,
  fields: readonly BrickSettingField[],
  bound: Readonly<Record<string, string>>,
  stamp: number,
  /** The handles typed secret values were sealed under, by secret name. */
  sealed: Readonly<Record<string, string>> = {},
): Array<Record<string, unknown>> {
  const ops: Array<Record<string, unknown>> = [];
  const changed = changedBrickKeys(draft, config, fields, bound);
  if (fields.some((f) => changed.includes(f.key))) {
    ops.push({ opId: `cfg-${draft.brickId}-${stamp}`, type: "configure_brick", brickId: draft.brickId, config: brickConfig(draft, config, fields) });
  }
  for (const [name, secret] of Object.entries(draft.secrets)) {
    if (!secretChanged(secret, bound[name])) continue;
    const ref = secret.kind === "saved" ? secret.handle : sealed[name];
    if (!ref) continue;
    ops.push({ opId: `sec-${draft.brickId}-${name}-${stamp}`, type: "bind_secret_ref", targetKind: "brick", targetId: draft.brickId, secretName: name, ref });
  }
  return ops;
}

/** The id of the element a field key jumps to (a Fix, or a jump from elsewhere). */
export function brickFieldElementId(fieldKey: string, secretNames: readonly string[]): string {
  if (secretNames.includes(fieldKey)) return `brick-secret-${fieldKey}`;
  if (fieldKey === "config") return "brick-settings";
  if (fieldKey === "requires" || fieldKey === "conflicts" || fieldKey === "secrets") return "brick-field-requires";
  return `brick-field-${fieldKey}`;
}

const NEED_ORDER: Record<string, number> = { secret: 0, capability: 1, brick: 2 };

/** The one need that blocks the brick first: its first error, secrets before missing bricks before the rest. */
export function blockingNeed(issues: readonly StudioValidationIssue[], brickId: string): StudioValidationIssue | null {
  const mine = issues.filter((i) => i.brickId === brickId && i.code !== "STEP_BRICK_OFF");
  if (mine.length === 0) return null;
  const rank = (i: StudioValidationIssue) => (i.severity === "error" ? 0 : 10) + (NEED_ORDER[i.category] ?? 5);
  return [...mine].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** A capability without its version ("oidc-verifier@^1.0.0" -> "oidc-verifier"). */
const capabilityName = (cap: string) => (cap.includes("@") ? cap.slice(0, cap.indexOf("@")) : cap);

export interface BrickNeed {
  capability: string;
  /** The bricks that are on and provide it. */
  providers: string[];
  /** The brick to turn on when none is on, or null when no brick in the catalog provides it. */
  suggested: string | null;
}

/** What the brick needs from other bricks: each capability, who provides it now, or which brick would. */
export function brickNeeds(
  manifest: CatalogBrickManifest,
  enabledIds: ReadonlySet<string>,
  catalog: Readonly<Record<string, CatalogBrickManifest>>,
  /** The turn-on preview's preferred providers, by capability. */
  preferred: ReadonlyArray<{ brickId: string; providesCapability: string }> = [],
): BrickNeed[] {
  return manifest.requires.map((cap) => {
    const name = capabilityName(cap);
    const provides = (m: CatalogBrickManifest | undefined) => (m?.provides ?? []).some((p) => capabilityName(p) === name);
    const providers = [...enabledIds].filter((id) => id !== manifest.id && provides(catalog[id])).sort();
    const pick =
      preferred.find((p) => capabilityName(p.providesCapability) === name)?.brickId ??
      Object.values(catalog)
        .filter((m) => m.id !== manifest.id && provides(m))
        .map((m) => m.id)
        .sort()[0] ??
      null;
    return { capability: name, providers, suggested: providers.length > 0 ? null : pick };
  });
}

/** The conflict card's rows: each setting whose two versions differ, with its plain label. */
export function brickConflictRows(
  fields: readonly BrickSettingField[],
  mine: Readonly<Record<string, unknown>>,
  latest: Readonly<Record<string, unknown>>,
): Array<{ label: string; mine?: string; latest?: string }> {
  const label = (key: string) => fields.find((f) => f.key === key)?.label ?? humanizeSettingKey(key);
  const text = (v: unknown) => (v === undefined || v === null ? undefined : typeof v === "string" ? v : JSON.stringify(v));
  return [...new Set([...Object.keys(mine), ...Object.keys(latest)])]
    .filter((key) => !same(mine[key], latest[key]))
    .sort()
    .map((key) => ({ label: label(key), mine: text(mine[key]), latest: text(latest[key]) }));
}
