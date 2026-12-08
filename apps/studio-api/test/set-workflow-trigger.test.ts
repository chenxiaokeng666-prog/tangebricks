// Story 9.5 (R2; AD-S2, AD-11): choosing a trigger through the Studio API is one set_workflow_trigger op in one
// revision. The revision stores its inverse, so reverting it (Studio's undo replays the stored inverse) puts the old
// trigger record and step back, with the steps after it still connected. An agent reaches the op through apply; a
// workflow that moves money needs a proposal.
import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import { app } from "../src/index.ts";
import type { StudioApiEnv } from "../src/index.ts";
import { ensureTestProjectToken } from "./project-token.ts";
import { defaultOwnerSessionHeaders, postOpsWithReview } from "./human-session.ts";

const studioEnv = env as unknown as StudioApiEnv;

interface StateBody {
  revision: number;
  state: {
    workflows: Array<{
      id: string;
      trigger?: unknown;
      nodes: Array<{ id: string; type: string }>;
      edges: Array<{ id: string; source: string; target: string }>;
    }>;
  };
}

async function call(path: string, headers: Record<string, string>, init: { method?: string; body?: unknown } = {}) {
  const res = await app.request(
    path,
    {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers: { ...headers, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    studioEnv,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe("set_workflow_trigger through the Studio API (story 9.5)", () => {
  test("one op in one revision; reverting it restores the old trigger and the wiring after it", async () => {
    const project = `set-trigger-${crypto.randomUUID().slice(0, 8)}`;
    const { headers: tokenHeaders } = await ensureTestProjectToken(studioEnv, project);
    const owner = await defaultOwnerSessionHeaders(studioEnv);

    const seed = await postOpsWithReview(studioEnv, project, tokenHeaders, {
      ops: [
        { opId: "s1", type: "enable_brick", brickId: "multi-workspace" },
        { opId: "s2", type: "enable_brick", brickId: "dynamic-entities" },
        {
          opId: "s3",
          type: "add_workflow",
          workflow: {
            id: "wf_orders",
            name: "Orders",
            trigger: { kind: "webhook" },
            nodes: [
              { id: "t", type: "core.webhook", label: "Order in", data: { method: "post" } },
              { id: "n", type: "core.noop", label: "Carry on", data: {} },
            ],
            edges: [{ id: "e1", source: "t", target: "n", sourceHandle: "out", targetHandle: "in" }],
          },
        },
      ],
    });
    expect(seed.status, await seed.clone().text()).toBe(200);
    const seeded = (await seed.json()) as StateBody;
    const before = seeded.state.workflows.find((w) => w.id === "wf_orders")!;

    // The change, as Studio's header sends it: a person's session, one op.
    const changed = await call(`/api/projects/${project}/ops`, owner, {
      body: {
        baseRevision: seeded.revision,
        summary: "Start with an event trigger",
        ops: [
          {
            opId: "st-1",
            type: "set_workflow_trigger",
            workflowId: "wf_orders",
            trigger: { kind: "event", event: "dynamic-entities.record_created" },
            step: { id: "t", type: "dynamic-entities.record_created", label: "Entity Record Created", data: {} },
          },
        ],
      },
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.revision).toBe(seeded.revision + 1);
    const after = (changed.body as StateBody).state.workflows.find((w) => w.id === "wf_orders")!;
    expect(after.trigger).toEqual({ kind: "event", event: "dynamic-entities.record_created" });
    expect(after.nodes.find((n) => n.id === "t")?.type).toBe("dynamic-entities.record_created");
    expect(after.edges).toEqual(before.edges);

    const history = await call(`/api/projects/${project}/revisions?limit=1`, owner);
    expect(history.body.revisions[0]).toMatchObject({ revision: seeded.revision + 1, opCount: 1, summary: "Start with an event trigger" });

    // Undo: replay the revision's stored inverse.
    const reverted = await call(`/api/projects/${project}/revert`, owner, {
      body: { targetRevision: seeded.revision, baseRevision: seeded.revision + 1 },
    });
    expect(reverted.status, JSON.stringify(reverted.body)).toBe(200);
    expect(reverted.body.revision).toBe(seeded.revision + 2);
    expect((reverted.body as StateBody).state.workflows.find((w) => w.id === "wf_orders")).toEqual(before);
  });

  test("a step that is not a trigger is refused and nothing changes", async () => {
    const project = `set-trigger-bad-${crypto.randomUUID().slice(0, 8)}`;
    const { headers: tokenHeaders } = await ensureTestProjectToken(studioEnv, project);
    const owner = await defaultOwnerSessionHeaders(studioEnv);
    const seed = await postOpsWithReview(studioEnv, project, tokenHeaders, {
      ops: [
        { opId: "s1", type: "enable_brick", brickId: "multi-workspace" },
        { opId: "s2", type: "add_workflow", workflow: { id: "wf_a", name: "A", nodes: [], edges: [] } },
      ],
    });
    expect(seed.status).toBe(200);
    const { revision } = (await seed.json()) as StateBody;

    const bad = await call(`/api/projects/${project}/ops`, owner, {
      body: {
        baseRevision: revision,
        ops: [{ opId: "st-b", type: "set_workflow_trigger", workflowId: "wf_a", trigger: { kind: "manual" }, step: { id: "x", type: "core.noop", data: {} } }],
      },
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bad.body)).toContain("INVALID_TRIGGER_STEP");
    const now = await call(`/api/projects/${project}`, owner);
    expect(now.body.revision).toBe(revision);
  });

  test("an agent applies it to a plain workflow; on a workflow that moves money it must be proposed", async () => {
    const project = `set-trigger-money-${crypto.randomUUID().slice(0, 8)}`;
    const { headers: tokenHeaders } = await ensureTestProjectToken(studioEnv, project);
    const seed = await postOpsWithReview(studioEnv, project, tokenHeaders, {
      ops: [
        { opId: "s1", type: "enable_brick", brickId: "multi-workspace" },
        { opId: "s2", type: "enable_brick", brickId: "credit-wallet" },
        {
          opId: "s3",
          type: "add_workflow",
          workflow: {
            id: "wf_topup",
            name: "Top up",
            nodes: [
              { id: "t", type: "trigger.manual", data: {} },
              { id: "c", type: "credit-wallet.credit", data: {} },
            ],
            edges: [{ id: "e", source: "t", target: "c", sourceHandle: "out", targetHandle: "in" }],
          },
        },
        { opId: "s4", type: "add_workflow", workflow: { id: "wf_plain", name: "Plain", nodes: [], edges: [] } },
      ],
    });
    expect(seed.status, await seed.clone().text()).toBe(200);
    const { revision } = (await seed.json()) as StateBody;
    const op = (workflowId: string, stepId: string) => ({
      opId: `st-${workflowId}`,
      type: "set_workflow_trigger",
      workflowId,
      trigger: { kind: "queue" },
      step: { id: stepId, type: "trigger.queue", label: "Queue trigger", data: {} },
    });

    const money = await call(`/api/projects/${project}/ops`, tokenHeaders, { body: { baseRevision: revision, mode: "apply", ops: [op("wf_topup", "t")] } });
    expect(money.status).toBe(403);
    expect(money.body.error.code).toBe("PROPOSAL_REQUIRED");

    const plain = await call(`/api/projects/${project}/ops`, tokenHeaders, {
      body: { baseRevision: revision, mode: "apply", ops: [op("wf_plain", "trigger")] },
    });
    expect(plain.status, JSON.stringify(plain.body)).toBe(200);
    expect(plain.body.revision).toBe(revision + 1);
  });
});
