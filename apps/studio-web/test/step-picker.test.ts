// Story 9.6 (R3): the step picker's groups and search, and the one change a pick sends.
import { describe, expect, it } from "vitest";
import {
  addStepOps,
  appHasConnection,
  appOfStep,
  firstPickable,
  newStepId,
  newStepPosition,
  stepPickerGroupOf,
  stepPickerGroups,
} from "../src/pages/workflows/step-picker.ts";
import { DEFAULT_CATALOG, getPaletteCatalogItems } from "../src/types.ts";

const items = getPaletteCatalogItems(DEFAULT_CATALOG, ["credit-wallet"]);

describe("step picker groups (story 9.6)", () => {
  it("lists Logic, Data, Your bricks and Apps, and no triggers", () => {
    const groups = stepPickerGroups(items, "");
    expect(groups.map((g) => g.heading)).toEqual(["Logic", "Data", "Your bricks", "Apps"]);
    const types = groups.flatMap((g) => g.items.map((i) => i.type));
    expect(types).toContain("core.if");
    expect(types).toContain("core.format_template");
    expect(types).toContain("core.http_request");
    expect(types.some((t) => t.startsWith("int:slack."))).toBe(true);
    expect(types).not.toContain("core.webhook");
    expect(types).not.toContain("core.brick_event");
    expect(groups.find((g) => g.id === "data")?.items.map((i) => i.type)).toContain("core.math");
    expect(groups.find((g) => g.id === "apps")?.items.map((i) => i.type)).toContain("core.http_request");
  });

  it("puts the steps of bricks that are on first in Your bricks", () => {
    const bricks = stepPickerGroups(items, "").find((g) => g.id === "bricks")!.items;
    const firstOff = bricks.findIndex((i) => !i.isBrickEnabled);
    expect(firstOff).toBeGreaterThan(0);
    expect(bricks.slice(0, firstOff).every((i) => i.brickId === "credit-wallet")).toBe(true);
    expect(bricks.slice(firstOff).every((i) => !i.isBrickEnabled)).toBe(true);
  });

  it("searches names, descriptions, types and brick names, every word", () => {
    const found = stepPickerGroups(items, "format templ").flatMap((g) => g.items.map((i) => i.type));
    expect(found).toEqual(["core.format_template"]);
    expect(stepPickerGroups(items, "zzzz-nothing").every((g) => g.items.length === 0)).toBe(true);
    const wallet = stepPickerGroups(items, "credit wallet").find((g) => g.id === "bricks")!.items;
    expect(wallet.length).toBeGreaterThan(0);
  });

  it("starts on the first step that can be added", () => {
    const off = getPaletteCatalogItems(DEFAULT_CATALOG, []);
    const onlyOff = stepPickerGroups(off, "credit wallet");
    expect(firstPickable(onlyOff)?.isBrickEnabled).toBe(false);
    expect(firstPickable(stepPickerGroups(items, ""))?.type).toBe("core.if");
    expect(stepPickerGroupOf(items.find((i) => i.type === "core.webhook")!)).toBeNull();
  });
});

describe("adding a step (story 9.6)", () => {
  const workflow = {
    id: "wf",
    nodes: [
      { id: "trigger", type: "core.webhook", data: {} },
      { id: "node-if-2", type: "core.if", data: {} },
    ],
    edges: [{ id: "e-trigger-out-node-if-2-in", source: "trigger", target: "node-if-2", sourceHandle: "out", targetHandle: "in" }],
  };

  it("names a new step from its type and the step count", () => {
    expect(newStepId(workflow, "core.format_template")).toBe("node-format-template-3");
    expect(newStepId({ nodes: [...workflow.nodes, { id: "node-math-3", type: "core.math", data: {} }] }, "core.math")).toBe("node-math-4");
    expect(newStepId(workflow, "int:slack.post_message")).toBe("node-int-slack-post-message-3");
  });

  it("places it a row below its output, and sideways past other steps", () => {
    expect(newStepPosition({ x: 100, y: 100 }, 0, 1, [])).toEqual({ x: 100, y: 300 });
    expect(newStepPosition({ x: 100, y: 100 }, 0, 2, [])).toEqual({ x: -40, y: 300 });
    expect(newStepPosition({ x: 100, y: 100 }, 1, 2, [])).toEqual({ x: 240, y: 300 });
    expect(newStepPosition({ x: 100, y: 100 }, 0, 1, [{ x: 100, y: 300 }])).toEqual({ x: 380, y: 300 });
  });

  it("sends one change: the step, the edge from the branch output, and its place", () => {
    const { stepId, ops } = addStepOps({
      workflow,
      item: { type: "core.format_template", label: "Format Template", defaultData: { template: "" } },
      from: { stepId: "node-if-2", portId: "true" },
      targetPort: "in",
      layout: { trigger: { x: 0, y: 0 } },
      position: { x: 10, y: 20 },
      stamp: 1,
    });
    expect(stepId).toBe("node-format-template-3");
    expect(ops.map((op) => op.type)).toEqual(["add_node", "connect_edges", "set_metadata"]);
    expect(ops[0]).toMatchObject({ workflowId: "wf", node: { id: stepId, type: "core.format_template", label: "Format Template", data: { template: "" } } });
    expect(ops[1]).toMatchObject({
      edges: [{ id: "e-node-if-2-true-node-format-template-3-in", source: "node-if-2", sourceHandle: "true", target: stepId, targetHandle: "in" }],
    });
    expect(ops[2]).toMatchObject({ metadata: { layout: { trigger: { x: 0, y: 0 }, [stepId]: { x: 10, y: 20 } } } });
  });

  it("knows an app step's app and whether it has a connection", () => {
    expect(appOfStep({ type: "int:slack.post_message", app: "slack" })).toBe("slack");
    expect(appOfStep({ type: "core.http_request" })).toBeNull();
    expect(appHasConnection("slack", [], [])).toBe(false);
    expect(appHasConnection("slack", [{ ref: "sec_other", appOrBrick: "slack" }], [])).toBe(true);
    expect(appHasConnection("slack", [], [{ ref: "sec_slack_bot" }])).toBe(true);
    expect(appHasConnection("slack", [], [{ ref: "sec_slackish" }])).toBe(false);
  });
});
