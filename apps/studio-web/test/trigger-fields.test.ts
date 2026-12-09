// Story 9.13 (J2): 'Data from earlier steps' offers the paths a trigger's output has at run time (@tangebricks/sdk
// trigger-outputs), and a stored setting that names a field where the trigger doesn't put it gets a fix naming the path.
import { describe, expect, it } from "vitest";
import type { TestStepStructuredError } from "../src/api.ts";
import { ancestorFieldMap, settingError } from "../src/pages/workflows/step-settings.ts";
import { withPathFix } from "../src/pages/workflows/test-run.ts";
import { DEFAULT_CATALOG, getUpstreamAncestorNodes } from "../src/types.ts";
import type { EntityDefinition, WorkflowDefinition } from "../src/types.ts";

const wallets = {
  name: "wallets",
  fields: [
    { name: "status", type: "text" },
    { name: "balance", type: "number" },
  ],
} as unknown as EntityDefinition;

function flow(triggerType: string, data: Record<string, unknown> = {}): WorkflowDefinition {
  return {
    id: "wf-1",
    name: "Workflow 1",
    nodes: [
      { id: "trigger", type: triggerType, label: "Wallet created", data },
      { id: "check", type: "core.if", data: {} },
    ],
    edges: [{ id: "e1", source: "trigger", sourceHandle: "out", target: "check", targetHandle: "in" }],
  } as unknown as WorkflowDefinition;
}

const fieldsOf = (wf: WorkflowDefinition) =>
  getUpstreamAncestorNodes(wf, "check", DEFAULT_CATALOG, [wallets])[0]!.fields.map((f) => [f.expression, f.label, f.sourceKind]);

describe("upstream fields of a trigger", () => {
  it("Entity Record Created bound to a table offers entity, record and record.<column>, never the old top-level columns", () => {
    expect(fieldsOf(flow("dynamic-entities.record_created", { entity: "wallets" }))).toEqual([
      ["{{steps.trigger.output.entity}}", "entity", "node-output"],
      ["{{steps.trigger.output.record}}", "record", "node-output"],
      ["{{steps.trigger.output.record.id}}", "id", "entity-column"],
      ["{{steps.trigger.output.record.status}}", "status", "entity-column"],
      ["{{steps.trigger.output.record.balance}}", "balance", "entity-column"],
    ]);
  });

  it("the inbound webhook offers verified and event; the core webhook its fixed fields, not its port id", () => {
    expect(fieldsOf(flow("webhook-gateway.inbound_webhook")).map(([e]) => e)).toEqual(["{{steps.trigger.output.verified}}", "{{steps.trigger.output.event}}"]);
    expect(fieldsOf(flow("core.webhook")).map(([e]) => e)).toEqual([
      "{{steps.trigger.output.trigger}}",
      "{{steps.trigger.output.method}}",
      "{{steps.trigger.output.body}}",
    ]);
  });

  it("checking an expression: the old path is an error on a bound table; any field is fine on a payload spread at the top", () => {
    const bound = ancestorFieldMap(
      getUpstreamAncestorNodes(flow("dynamic-entities.record_created", { entity: "wallets" }), "check", DEFAULT_CATALOG, [wallets]),
    );
    const def = { type: "string", default: "" } as const;
    expect(settingError(def, "{{steps.trigger.output.record.status}}", bound)).toBeUndefined();
    expect(settingError(def, "{{steps.trigger.output.status}}", bound)).toMatch(/status/);
    const webhook = ancestorFieldMap(getUpstreamAncestorNodes(flow("core.webhook"), "check", DEFAULT_CATALOG, []));
    expect(webhook.trigger).toContain("*");
    expect(settingError(def, "{{steps.trigger.output.orderId}}", webhook)).toBeUndefined();
  });
});

describe("withPathFix", () => {
  const missing = (path: string): TestStepStructuredError => ({
    message: `RUN_STEP_MISSING_INPUT: Step "check" field "field" mapped to "{{steps.trigger.output.${path}}}", but field "${path}" does not exist on upstream node "trigger" output (available fields: entity, record)`,
    whatHappened: 'Step "check" (core.if) failed during rehearsal.',
    why: "RUN_STEP_MISSING_INPUT",
    whatToDo: "Inspect the node configuration in the Params tab and verify the JSON test input structure before retrying.",
    field: null,
  });

  it("names the path the field is at, and the setting to change", () => {
    const fixed = withPathFix(missing("status"), flow("dynamic-entities.record_created", { entity: "wallets" }));
    expect(fixed.whatToDo).toBe(
      "Wallet created has no field status at the top: it's at {{steps.trigger.output.record.status}}. Pick it again from Data from earlier steps, or change the setting to {{steps.trigger.output.record.status}}.",
    );
    expect(fixed.field).toBe("field");
  });

  it("leaves any other error, or a trigger that spreads its payload, as it was", () => {
    const other: TestStepStructuredError = { message: "boom", whatHappened: "boom", why: "", whatToDo: "x", field: null };
    expect(withPathFix(other, flow("dynamic-entities.record_created"))).toBe(other);
    const spread = missing("orderId");
    expect(withPathFix(spread, flow("core.webhook"))).toBe(spread);
  });
});
