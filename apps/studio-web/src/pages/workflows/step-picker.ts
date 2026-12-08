import { STEP_PICKER_COPY } from "../../copy/workflows.ts";
import type { PaletteNodeItem, WorkflowDefinition, WorkflowNode } from "../../types.ts";

// Story 9.6 (R3; EXPERIENCE.md Workflows; component-specs 18): what the step picker lists and what picking a step
// sends. The groups are Logic, Data, Your bricks and Apps (HTTP is an app step); triggers are not steps to add, they
// come from 'Choose a trigger' (story 9.5). Picking sends one change: the new step, the edge from the output the '+'
// sits under (so a branch keeps its label), and the step's place on the canvas below that output.

export type StepPickerGroupId = "logic" | "data" | "bricks" | "apps";

export const STEP_PICKER_GROUP_ORDER: readonly StepPickerGroupId[] = ["logic", "data", "bricks", "apps"];

/** The picker group a step belongs to; null for a trigger (it is never added after an output). */
export function stepPickerGroupOf(item: PaletteNodeItem): StepPickerGroupId | null {
  if (item.role === "trigger" || item.category === "triggers") return null;
  switch (item.category) {
    case "logic":
      return "logic";
    case "data":
      return "data";
    case "brick-actions":
      return "bricks";
    case "integrations":
    case "http":
      return "apps";
    default:
      return null;
  }
}

function matches(item: PaletteNodeItem, query: string): boolean {
  if (!query) return true;
  const haystack = [item.label, item.summary, item.type, item.brickId, item.brickDisplayName, item.app].filter(Boolean).join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

export interface StepPickerGroupItems {
  id: StepPickerGroupId;
  heading: string;
  items: PaletteNodeItem[];
}

/**
 * The picker's groups for a search, in order, each without the steps the search leaves out (a group may be empty).
 * In Your bricks the steps of bricks that are on come first.
 */
export function stepPickerGroups(items: readonly PaletteNodeItem[], query: string): StepPickerGroupItems[] {
  const q = query.trim();
  return STEP_PICKER_GROUP_ORDER.map((id) => {
    const inGroup = items.filter((item) => stepPickerGroupOf(item) === id && matches(item, q));
    const sorted = id === "bricks" ? [...inGroup.filter((i) => i.isBrickEnabled), ...inGroup.filter((i) => !i.isBrickEnabled)] : inGroup;
    return { id, heading: STEP_PICKER_COPY.groups[id], items: sorted };
  });
}

/** The first step a search shows that can be added (not an off brick's), else the first step it shows. */
export function firstPickable(groups: readonly StepPickerGroupItems[]): PaletteNodeItem | null {
  const all = groups.flatMap((g) => g.items);
  return all.find((item) => item.isBrickEnabled) ?? all[0] ?? null;
}

/** A step id the workflow doesn't have: `node-<type>-<n>`, n from the step count (`node-if-2`, `node-math-3`). */
export function newStepId(workflow: Pick<WorkflowDefinition, "nodes">, type: string): string {
  const slug = type
    .replace(/^core\./, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .toLowerCase();
  const taken = new Set(workflow.nodes.map((n) => n.id));
  let n = workflow.nodes.length + 1;
  while (taken.has(`node-${slug}-${n}`)) n += 1;
  return `node-${slug}-${n}`;
}

/** Card spacing on the canvas: a step card is 240 wide; outputs fan out sideways, the next step sits a row below. */
const COLUMN = 280;
const ROW = 200;

/**
 * Where a step added after output `portIndex` of `portCount` goes: a row below its source, under that output, moved
 * sideways (in columns) until no other step is within a card of it.
 */
export function newStepPosition(
  source: { x: number; y: number },
  portIndex: number,
  portCount: number,
  taken: ReadonlyArray<{ x: number; y: number }>,
): { x: number; y: number } {
  const y = source.y + ROW;
  const base = source.x + Math.round((portIndex - (portCount - 1) / 2) * COLUMN);
  const free = (x: number) => !taken.some((p) => Math.abs(p.x - x) < COLUMN - 20 && Math.abs(p.y - y) < ROW - 20);
  for (let step = 0; step < 50; step += 1) {
    const offsets = step === 0 ? [0] : [step * COLUMN, -step * COLUMN];
    for (const offset of offsets) if (free(base + offset)) return { x: base + offset, y };
  }
  return { x: base, y };
}

/** The ops of one pick: the step, the edge from the output, and the layout with the step's place (one revision). */
export function addStepOps(input: {
  workflow: Pick<WorkflowDefinition, "id" | "nodes" | "edges">;
  item: Pick<PaletteNodeItem, "type" | "label" | "defaultData">;
  from: { stepId: string; portId: string };
  /** The new step's input port (the first one its definition has). */
  targetPort: string;
  layout: Record<string, { x: number; y: number }>;
  position: { x: number; y: number };
  stamp: number;
}): { stepId: string; ops: Array<Record<string, unknown>> } {
  const { workflow, item, from, targetPort, layout, position, stamp } = input;
  const stepId = newStepId(workflow, item.type);
  const node: WorkflowNode = { id: stepId, type: item.type, label: item.label, data: structuredClone(item.defaultData) };
  const baseEdgeId = `e-${from.stepId}-${from.portId}-${stepId}-${targetPort}`;
  let edgeId = baseEdgeId;
  let suffix = 2;
  while (workflow.edges.some((e) => e.id === edgeId)) {
    edgeId = `${baseEdgeId}-${suffix}`;
    suffix += 1;
  }
  return {
    stepId,
    ops: [
      { opId: `add-node-${stepId}-${stamp}`, type: "add_node", workflowId: workflow.id, node },
      {
        opId: `connect-${edgeId}-${stamp}`,
        type: "connect_edges",
        workflowId: workflow.id,
        edges: [{ id: edgeId, source: from.stepId, sourceHandle: from.portId, target: stepId, targetHandle: targetPort }],
      },
      { opId: `set-layout-${stepId}-${stamp}`, type: "set_metadata", metadata: { layout: { ...layout, [stepId]: position } } },
    ],
  };
}

/** The secrets an app step could use, as the legacy palette checked them: a secret for the app, or a `sec_<app>` ref. */
export function appHasConnection(
  app: string,
  secrets: ReadonlyArray<{ ref: string; appOrBrick?: string }>,
  secretRefs: ReadonlyArray<{ ref: string }>,
): boolean {
  const own = (ref: string) => ref === `sec_${app}` || ref.startsWith(`sec_${app}_`);
  return secrets.some((s) => s.appOrBrick === app || own(s.ref)) || secretRefs.some((s) => own(s.ref));
}

/** The app an app step talks to (`int:slack.post_message` is slack); null for any other step (HTTP needs no key). */
export function appOfStep(item: Pick<PaletteNodeItem, "type" | "app">): string | null {
  if (!item.type.startsWith("int:")) return null;
  return item.app ?? item.type.slice(4).split(".")[0] ?? null;
}
