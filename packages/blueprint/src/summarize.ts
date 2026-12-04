// AD-9: the plain-language summary of a change, generated once from its semantic diff. Pure and deterministic: the same
// diff always gives the same words. It names objects the way a builder sees them (workflow names, step labels, table and
// brick names) and never shows op types, ids or codes.

import type { SemanticDiff, WorkflowDiffUpdate } from "./diff.ts";
import type { WorkflowNode } from "./schema.ts";

/** One plain sentence, plus a short line per change when there is more than one. */
export interface PlainSummary {
  sentence: string;
  details: string[];
}

/** The most detail lines a summary keeps; the rest are counted in a last line. */
const MAX_DETAILS = 8;

/** `credit-wallet` → `Credit wallet`, `due_date` → `Due date`: an id or a machine name as words. */
export function plainName(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.:/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (words.length === 0) return id;
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/** A step's name: its label when it has one, otherwise its type as words. */
export function plainStepName(node: Pick<WorkflowNode, "type" | "label"> | undefined, fallbackId = "step"): string {
  if (!node) return plainName(fallbackId);
  return node.label && node.label.trim().length > 0 ? node.label.trim() : plainName(node.type);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function names(items: readonly string[], one: string, many: string, verb: string): string | null {
  if (items.length === 0) return null;
  if (items.length === 1) return `${verb} the ${one} ${items[0]}`;
  if (items.length <= 3) return `${verb} the ${many} ${joinWords(items)}`;
  return `${verb} ${plural(items.length, one, many)}`;
}

function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function workflowPart(update: WorkflowDiffUpdate): string {
  const name = update.name;
  const nodeChanges = update.nodesAdded.length + update.nodesRemoved.length + update.nodesUpdated.length;
  if (nodeChanges === 1) {
    const added = update.nodesAdded[0];
    if (added) return `adds the step ${plainStepName(added, added.id)} to ${name}`;
    const removed = update.nodesRemoved[0];
    if (removed) return `removes the step ${plainStepName(removed, removed.id)} from ${name}`;
    const changed = update.nodesUpdated[0]!;
    return `changes ${plainStepName(changed.after.label ? changed.after : changed.before, changed.id)} in ${name}`;
  }
  if (nodeChanges > 1) {
    if (update.nodesAdded.length === nodeChanges) return `adds ${plural(nodeChanges, "step", "steps")} to ${name}`;
    if (update.nodesRemoved.length === nodeChanges) return `removes ${plural(nodeChanges, "step", "steps")} from ${name}`;
    return `changes ${plural(nodeChanges, "thing", "things")} in ${name}`;
  }
  if (update.edgesAdded.length + update.edgesRemoved.length > 0) return `rewires ${name}`;
  return `changes ${name}`;
}

function entityPart(update: SemanticDiff["entities"]["updated"][number]): string {
  const table = plainName(update.name);
  const changes = update.fieldsAdded.length + update.fieldsRemoved.length + update.fieldsUpdated.length;
  if (changes === 1) {
    const added = update.fieldsAdded[0];
    if (added) return `adds the field ${plainName(added.name).toLowerCase()} to ${table}`;
    const removed = update.fieldsRemoved[0];
    if (removed) return `removes the field ${plainName(removed.name).toLowerCase()} from ${table}`;
    return `changes the field ${plainName(update.fieldsUpdated[0]!.name).toLowerCase()} in ${table}`;
  }
  return `changes ${plural(changes, "field", "fields")} in the table ${table}`;
}

/** Every change in the diff as a short lower-case phrase, in a fixed order. */
function diffParts(diff: SemanticDiff): string[] {
  const parts: string[] = [];
  const push = (part: string | null) => {
    if (part) parts.push(part);
  };

  if (diff.identity) push(`changes how people sign in to ${plainName(diff.identity.to)}`);

  push(
    names(
      diff.bricks.added.map((b) => plainName(b.id)),
      "brick",
      "bricks",
      "adds",
    ),
  );
  push(
    names(
      diff.bricks.removed.map((b) => plainName(b.id)),
      "brick",
      "bricks",
      "removes",
    ),
  );
  for (const update of diff.bricks.updated) push(`changes the settings of ${plainName(update.id)}`);

  push(
    names(
      diff.entities.added.map((e) => plainName(e.name)),
      "table",
      "tables",
      "adds",
    ),
  );
  push(
    names(
      diff.entities.removed.map((e) => plainName(e.name)),
      "table",
      "tables",
      "deletes",
    ),
  );
  for (const update of diff.entities.updated) push(entityPart(update));

  push(
    names(
      diff.workflows.added.map((w) => w.name),
      "workflow",
      "workflows",
      "adds",
    ),
  );
  push(
    names(
      diff.workflows.removed.map((w) => w.name),
      "workflow",
      "workflows",
      "deletes",
    ),
  );
  for (const update of diff.workflows.updated) push(workflowPart(update));

  const keyName = (s: { secretName: string; targetId: string }) => `${plainName(s.secretName).toLowerCase()} for ${plainName(s.targetId)}`;
  if (diff.secretRefs.added.length === 1) push(`connects the key ${keyName(diff.secretRefs.added[0]!)}`);
  else if (diff.secretRefs.added.length > 1) push(`connects ${plural(diff.secretRefs.added.length, "key", "keys")}`);
  if (diff.secretRefs.removed.length === 1) push(`disconnects the key ${keyName(diff.secretRefs.removed[0]!)}`);
  else if (diff.secretRefs.removed.length > 1) push(`disconnects ${plural(diff.secretRefs.removed.length, "key", "keys")}`);
  if (diff.secretRefs.updated.length === 1) push(`changes the key ${keyName(diff.secretRefs.updated[0]!.after)}`);
  else if (diff.secretRefs.updated.length > 1) push(`changes ${plural(diff.secretRefs.updated.length, "key", "keys")}`);

  if (diff.assets) {
    const files = diff.assets.added.length + diff.assets.removed.length + diff.assets.changed.length;
    if (files > 0) push(`changes ${plural(files, "public file", "public files")} of your app`);
  }

  if (diff.integrations) {
    const removedApps = new Map(diff.integrations.removed.map((i) => [i.app, i]));
    const addedApps = new Set(diff.integrations.added.map((i) => i.app));
    for (const added of diff.integrations.added) {
      push(removedApps.has(added.app) ? `updates the imported API ${added.displayName}` : `imports the API ${added.displayName}`);
    }
    for (const removed of diff.integrations.removed) {
      if (!addedApps.has(removed.app)) push(`removes the imported API ${removed.displayName}`);
    }
  }

  return parts;
}

const capitalize = (s: string) => (s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1));

/**
 * AD-9: what a change does, in plain words, from its semantic diff. One change reads as one clause ("Adds the table
 * Customers"); two read as a pair; more name the first two and count the rest. Each change also gets a detail line when
 * there is more than one.
 */
export function summarizeDiff(diff: SemanticDiff): PlainSummary {
  const parts = diffParts(diff);
  if (parts.length === 0) return { sentence: "Changes nothing", details: [] };
  if (parts.length === 1) return { sentence: capitalize(parts[0]!), details: [] };
  const sentence =
    parts.length === 2
      ? capitalize(`${parts[0]} and ${parts[1]}`)
      : capitalize(`${parts[0]}, ${parts[1]} and ${plural(parts.length - 2, "more change", "more changes")}`);
  const details = parts.slice(0, MAX_DETAILS).map(capitalize);
  if (parts.length > MAX_DETAILS) details.push(`And ${plural(parts.length - MAX_DETAILS, "more change", "more changes")}`);
  return { sentence, details };
}
