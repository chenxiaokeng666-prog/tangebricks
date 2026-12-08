// Story 9.5 (R2; AD-S2, AD-11): how a workflow starts is one op with an inverse. set_workflow_trigger sets the trigger
// record and the trigger step together: it replaces the trigger step in place (edges and position follow it) or adds
// one, and its inverse puts the old record and step back exactly.
import { describe, expect, test } from "vitest";
import { catalog } from "../../assembler/catalog.generated.ts";
import {
  applyOp,
  applyOps,
  classifyApplyRisk,
  classifyProposalRisk,
  collectOpTargets,
  createEmptyBlueprint,
  semanticHash,
  summarizeProposalOps,
} from "../src/index.ts";
import type { BlueprintState, Op } from "../src/index.ts";

function seeded(): BlueprintState {
  const res = applyOps(
    createEmptyBlueprint("trigger-flow"),
    [
      { opId: "b1", type: "enable_brick", brickId: "dynamic-entities" },
      {
        opId: "w1",
        type: "add_workflow",
        workflow: {
          id: "wf-intake",
          name: "Intake",
          trigger: { kind: "webhook", path: "/hooks/in" },
          nodes: [
            { id: "t1", type: "core.webhook", label: "Payment received", data: { method: "post" }, position: { x: 10, y: 20 } },
            { id: "p1", type: "core.noop", label: "Carry on", data: {} },
          ],
          edges: [{ id: "e1", source: "t1", target: "p1", sourceHandle: "out", targetHandle: "in" }],
        },
      },
      { opId: "w2", type: "add_workflow", workflow: { id: "wf-new", name: "New", trigger: { kind: "manual" }, nodes: [], edges: [] } },
    ],
    catalog,
  );
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  return res.state;
}

// A mapped type (not the Op interface), so it also passes where a plain record is taken (the risk classifiers).
type SetTrigger = { [K in keyof Extract<Op, { type: "set_workflow_trigger" }>]: Extract<Op, { type: "set_workflow_trigger" }>[K] };
const set = (over: Partial<SetTrigger> = {}): SetTrigger => ({
  opId: "st-1",
  type: "set_workflow_trigger",
  workflowId: "wf-new",
  trigger: { kind: "webhook" },
  step: { id: "trigger", type: "core.webhook", label: "Webhook Trigger", data: { method: "post" }, position: { x: 48, y: 48 } },
  ...over,
});

function roundTrip(before: BlueprintState, op: SetTrigger) {
  const res = applyOp(before, op, catalog);
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  const back = applyOps(res.state, res.inverseOps, catalog);
  if (!back.ok) throw new Error(JSON.stringify(back.errors));
  expect(semanticHash(back.state)).toBe(semanticHash(before));
  expect(back.state).toEqual(before);
  return res;
}

describe("set_workflow_trigger (story 9.5)", () => {
  test("on an empty workflow: sets the record and adds the step; the inverse removes it and restores the record", () => {
    const before = seeded();
    const res = roundTrip(before, set());
    const wf = res.state.workflows.find((w) => w.id === "wf-new")!;
    expect(wf.trigger).toEqual({ kind: "webhook" });
    expect(wf.nodes).toEqual([{ id: "trigger", type: "core.webhook", label: "Webhook Trigger", data: { method: "post" }, position: { x: 48, y: 48 } }]);
    expect(res.inverseOps).toEqual([
      { opId: "st-1:inv", type: "set_workflow_trigger", workflowId: "wf-new", trigger: { kind: "manual" }, step: null, restore: true },
    ]);
    // The other workflow is untouched.
    expect(res.state.workflows.find((w) => w.id === "wf-intake")).toEqual(before.workflows.find((w) => w.id === "wf-intake"));
  });

  test("changing a wired trigger replaces the step in place: id, position and edges stay; the inverse puts it back", () => {
    const before = seeded();
    const res = roundTrip(
      before,
      set({
        workflowId: "wf-intake",
        trigger: { kind: "schedule" },
        step: { id: "t1", type: "core.schedule", label: "Every hour", data: { intervalMinutes: 60 } },
      }),
    );
    const wf = res.state.workflows.find((w) => w.id === "wf-intake")!;
    expect(wf.trigger).toEqual({ kind: "schedule" });
    expect(wf.nodes.find((n) => n.id === "t1")).toEqual({
      id: "t1",
      type: "core.schedule",
      label: "Every hour",
      data: { intervalMinutes: 60 },
      position: { x: 10, y: 20 },
    });
    expect(wf.edges).toEqual(before.workflows.find((w) => w.id === "wf-intake")!.edges);
    expect(res.inverseOps[0]).toMatchObject({
      type: "set_workflow_trigger",
      trigger: { kind: "webhook", path: "/hooks/in" },
      step: { id: "t1", type: "core.webhook" },
      restore: true,
    });
  });

  test("a new step id takes the old step's edges; the inverse moves them back", () => {
    const before = seeded();
    const res = roundTrip(before, set({ workflowId: "wf-intake", trigger: { kind: "manual" }, step: { id: "start", type: "trigger.manual", data: {} } }));
    const wf = res.state.workflows.find((w) => w.id === "wf-intake")!;
    expect(wf.nodes.map((n) => n.id)).toEqual(["p1", "start"]);
    expect(wf.edges).toEqual([{ id: "e1", source: "start", target: "p1", sourceHandle: "out", targetHandle: "in" }]);
  });

  test("an event trigger is a brick's declared trigger step; a queue trigger is trigger.queue", () => {
    const before = seeded();
    const event = roundTrip(
      before,
      set({
        trigger: { kind: "event", event: "dynamic-entities.record_created" },
        step: { id: "trigger", type: "dynamic-entities.record_created", label: "Entity Record Created", data: {} },
      }),
    );
    expect(event.state.workflows.find((w) => w.id === "wf-new")?.trigger).toEqual({ kind: "event", event: "dynamic-entities.record_created" });
    const queue = roundTrip(before, set({ trigger: { kind: "queue" }, step: { id: "trigger", type: "trigger.queue", label: "Queue trigger", data: {} } }));
    expect(queue.state.workflows.find((w) => w.id === "wf-new")?.nodes[0]?.type).toBe("trigger.queue");
  });

  test("refuses a step that is not a trigger, an unknown workflow, a clashing id and removing a connected trigger step", () => {
    const state = seeded();
    const notTrigger = applyOp(state, set({ step: { id: "trigger", type: "transform.pick", data: { path: "a" } } }), catalog);
    expect(notTrigger.ok).toBe(false);
    if (!notTrigger.ok) expect(notTrigger.errors[0]).toMatchObject({ code: "INVALID_TRIGGER_STEP", path: "workflows.wf-new.nodes.trigger" });

    const unknown = applyOp(state, set({ workflowId: "wf-nope" }), catalog);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors[0]).toMatchObject({ code: "UNKNOWN_WORKFLOW", path: "workflows.wf-nope" });

    const clash = applyOp(state, set({ workflowId: "wf-intake", step: { id: "p1", type: "core.webhook", data: {} } }), catalog);
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.errors[0]?.code).toBe("duplicate_node");

    const connected = applyOp(state, set({ workflowId: "wf-intake", trigger: null, step: null }), catalog);
    expect(connected.ok).toBe(false);
    if (!connected.ok) expect(connected.errors[0]).toMatchObject({ code: "TRIGGER_STEP_CONNECTED", path: "workflows.wf-intake.nodes.t1" });

    const badKind = applyOp(state, { ...set(), trigger: { kind: "sometimes" } }, catalog);
    expect(badKind.ok).toBe(false);
    if (!badKind.ok) expect(badKind.errors[0]?.code).toBe("INVALID_OP");
  });

  test("a workflow without a record gets one, and the inverse clears it again", () => {
    const base = applyOps(
      createEmptyBlueprint("x"),
      [{ opId: "w", type: "add_workflow", workflow: { id: "wf-bare", name: "Bare", nodes: [], edges: [] } }],
      catalog,
    );
    if (!base.ok) throw new Error(JSON.stringify(base.errors));
    const res = roundTrip(base.state, set({ workflowId: "wf-bare" }));
    expect(res.inverseOps[0]).toMatchObject({ trigger: null, step: null });
  });

  test("collides with another trigger change and with an edit of the trigger step, not with other steps", () => {
    const state = seeded();
    const keys = collectOpTargets(set({ workflowId: "wf-intake", step: { id: "t1", type: "core.schedule", data: {} } }), state, state);
    expect([...keys].sort()).toEqual(["workflow:wf-intake:node:t1", "workflow:wf-intake:trigger"]);
    const stepEdit = collectOpTargets({ opId: "u", type: "update_node", workflowId: "wf-intake", nodeId: "t1", label: "x" }, state, state);
    expect(stepEdit.some((k) => keys.includes(k))).toBe(true);
    const other = collectOpTargets({ opId: "u", type: "update_node", workflowId: "wf-intake", nodeId: "p1", label: "x" }, state, state);
    expect(other.some((k) => keys.includes(k))).toBe(false);
  });

  test("is preview-safe on a plain workflow and summarised in plain words", () => {
    const state = seeded();
    expect(classifyApplyRisk([set()], { currentState: state }).risky).toBe(false);
    expect(summarizeProposalOps([set()], state)).toBe("Set the trigger of New to webhook");
    expect(summarizeProposalOps([set()])).toBe("Set the trigger of wf-new to webhook");
  });

  test("changing the trigger of a workflow that moves money needs a proposal", () => {
    const withMoney = applyOps(
      createEmptyBlueprint("trigger-money"),
      [
        { opId: "m1", type: "enable_brick", brickId: "multi-workspace" },
        { opId: "m2", type: "enable_brick", brickId: "credit-wallet" },
        {
          opId: "m3",
          type: "add_workflow",
          workflow: {
            id: "wf-topup",
            name: "Top up",
            nodes: [
              { id: "t", type: "trigger.manual", data: {} },
              { id: "d", type: "credit-wallet.credit", data: {} },
            ],
            edges: [{ id: "e", source: "t", target: "d", sourceHandle: "out", targetHandle: "in" }],
          },
        },
      ],
      catalog,
    );
    if (!withMoney.ok) throw new Error(JSON.stringify(withMoney.errors));
    const op = set({ workflowId: "wf-topup", step: { id: "t", type: "core.webhook", data: {} } });
    const risk = classifyApplyRisk([op], { currentState: withMoney.state });
    expect(risk.risky).toBe(true);
    expect(risk.reasons).toEqual(["money setting: set_workflow_trigger:wf-topup (holds a money node)"]);
    expect(classifyProposalRisk([op], { currentState: withMoney.state }).reasons).toContain(
      "Changes when a workflow that moves money starts: Top up → webhook",
    );
  });
});
