import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioApp } from "../src/App.tsx";
import { useStudioStore } from "../src/store.ts";
import { applyStudioOps, semanticHash } from "../src/types.ts";
import type { BlueprintState } from "../src/types.ts";

const emptyWorkflowBlueprint: BlueprintState = {
  schemaVersion: 2,
  project: "wf-editing-demo",
  identity: "core-auth",
  bricks: [
    { id: "core-auth", config: { sessionDuration: 7200 } },
    { id: "multi-workspace", config: {} },
    { id: "in-app-notifications", config: {} },
  ],
  entities: [],
  workflows: [],
  secretRefs: [],
};

function installBackendFetchHandler() {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/ops") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as {
        baseRevision: number;
        ops: Array<Record<string, unknown>>;
        summary?: string;
      };
      const currentState = useStudioStore.getState().projectState!;
      const nextState = applyStudioOps(currentState, body.ops);
      const nextRev = (body.baseRevision ?? 0) + 1;
      const hash = semanticHash(nextState);
      return new Response(
        JSON.stringify({
          revision: nextRev,
          semanticHash: hash,
          state: nextState,
          author: { type: "human", id: "usr_1" },
          summary: body.summary ?? `Revision r${nextRev}`,
          createdAt: new Date().toISOString(),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 404 });
  });
  return fetchSpy;
}

describe("Editable Workflow Canvas, Step Picker, and Typed Port Validation", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "wf-editing-demo",
      projectState: structuredClone(emptyWorkflowBlueprint),
      activeNav: "workflows",
      currentRevision: 1,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  // Story 9.6: the title is the one docs/n8n-parity-scorecard.md cites (N8N-01). The palette is now the step picker at
  // the '+': its search, no trigger rows (the one trigger comes from 'Choose a trigger'), and 'Turn on first' for an
  // off brick's step.
  it("1. creates a workflow via add_workflow, searches the palette, enforces max 1 trigger per workflow, and prompts to enable disabled bricks from the palette", async () => {
    const fetchSpy = installBackendFetchHandler();
    Element.prototype.scrollIntoView = function scrollIntoView() {};
    render(<StudioApp />);

    // Create a new workflow
    fireEvent.click(screen.getByTestId("new-workflow-button"));
    const wfNameInput = screen.getByTestId("new-workflow-name-input");
    fireEvent.change(wfNameInput, { target: { value: "Invoice Alert Flow" } });
    fireEvent.click(screen.getByTestId("create-workflow-confirm"));

    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows).toHaveLength(1);
    });
    expect(useStudioStore.getState().projectState?.workflows[0]?.id).toBe("wf-invoice-alert-flow");
    // Story 9.6: there is no permanent palette.
    expect(screen.queryByTestId("workflow-node-palette")).toBeNull();
    expect(screen.queryByTestId("toggle-palette-button")).toBeNull();

    // The trigger comes from 'Choose a trigger' (story 9.5).
    fireEvent.click(await screen.findByTestId("trigger-chooser-kind-webhook"));
    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows[0]?.nodes).toHaveLength(1);
    });

    // The '+' under the trigger opens the picker; a search and Enter add the first match, connected, in one revision.
    const commits = () => fetchSpy.mock.calls.filter(([url, init]) => String(url).endsWith("/ops") && init?.method === "POST");
    const before = commits().length;
    fireEvent.click(await screen.findByTestId("step-add-trigger-out"));
    const search = await screen.findByTestId("step-picker-search");
    expect(screen.queryByTestId("step-picker-item-core.webhook")).toBeNull();
    fireEvent.change(search, { target: { value: "if cond" } });
    expect(screen.getByTestId("step-picker-item-core.if")).toBeDefined();
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => {
      const wf = useStudioStore.getState().projectState!.workflows[0]!;
      expect(wf.nodes.map((n) => n.id).sort()).toEqual(["node-if-2", "trigger"]);
      expect(wf.edges).toEqual([expect.objectContaining({ source: "trigger", sourceHandle: "out", target: "node-if-2", targetHandle: "in" })]);
    });
    expect(commits()).toHaveLength(before + 1);
    const sent = JSON.parse(String(commits().at(-1)![1]!.body)) as { ops: Array<{ type: string }> };
    expect(sent.ops.map((op) => op.type)).toEqual(["add_node", "connect_edges", "set_metadata"]);

    // On the If's 'yes' output, a click adds a step from that branch.
    fireEvent.click(await screen.findByTestId("step-add-node-if-2-true"));
    fireEvent.change(await screen.findByTestId("step-picker-search"), { target: { value: "format" } });
    fireEvent.click(screen.getByTestId("step-picker-item-core.format_template"));
    await waitFor(() => {
      const wf = useStudioStore.getState().projectState!.workflows[0]!;
      expect(wf.edges).toContainEqual(expect.objectContaining({ source: "node-if-2", sourceHandle: "true", target: "node-format-template-3" }));
    });

    // A step from an off brick says 'Turn on first', with the reason and the way to the brick; nothing is added.
    fireEvent.click(await screen.findByTestId("step-add-node-format-template-3-out"));
    const offSearch = await screen.findByTestId("step-picker-search");
    fireEvent.change(offSearch, { target: { value: "credit wallet debit" } });
    const offRow = screen.getByTestId("step-picker-item-credit-wallet.debit");
    expect(offRow.textContent).toContain("Turn on first");
    expect(screen.getByTestId("step-picker-off").textContent).toContain("Ledger & Credit Wallet is off");
    expect(screen.getByTestId("step-picker-turn-on-credit-wallet").textContent).toBe("Turn on Ledger & Credit Wallet on Bricks");
    fireEvent.keyDown(offSearch, { key: "Enter" });
    await waitFor(() => {
      expect(useStudioStore.getState().activeNav).toBe("bricks");
    });
    expect(useStudioStore.getState().selection).toEqual({ kind: "brick", id: "credit-wallet" });
    expect(useStudioStore.getState().projectState!.workflows[0]!.nodes).toHaveLength(3);
    expect(useStudioStore.getState().projectState!.bricks.some((b) => b.id === "credit-wallet")).toBe(false);
  });

  it("2. blocks incompatible port connections with reason banner ('Cannot connect number output to array input') and connects valid ports via connect_edges", async () => {
    installBackendFetchHandler();
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "wf-editing-demo",
      projectState: {
        ...emptyWorkflowBlueprint,
        workflows: [
          {
            id: "wf-ports",
            name: "Port Validation Flow",
            trigger: { kind: "manual" },
            nodes: [
              {
                id: "node-webhook-1",
                type: "core.webhook",
                label: "Inbound Webhook",
                data: { method: "post" },
              },
              {
                id: "node-math-2",
                type: "core.math",
                label: "Math Expression",
                data: { operation: "add" },
              },
              {
                id: "node-loop-3",
                type: "core.loop",
                label: "Loop Over Items",
                data: { maxIterations: 100 },
              },
              {
                id: "node-field-map-4",
                type: "core.field_map",
                label: "Field Map",
                data: { includeUnmapped: false },
              },
            ],
            edges: [],
          },
        ],
      },
      activeNav: "workflows",
      currentRevision: 1,
    });

    render(<StudioApp />);

    // Attempt to connect core.math (out:number) -> core.loop (in:array)
    const srcSelect = screen.getByTestId("wire-source-select");
    const dstSelect = screen.getByTestId("wire-target-select");

    fireEvent.change(srcSelect, { target: { value: "node-math-2::out" } });
    fireEvent.change(dstSelect, { target: { value: "node-loop-3::in" } });

    const errorBanner = screen.getByTestId("port-validation-error-banner");
    expect(errorBanner.textContent).toContain("Cannot connect number output to array input");
    expect((screen.getByTestId("wire-connect-button") as HTMLButtonElement).disabled).toBe(true);

    // Now select a valid typed connection: core.webhook (out:object) -> core.field_map (in:object)
    fireEvent.change(srcSelect, { target: { value: "node-webhook-1::out" } });
    fireEvent.change(dstSelect, { target: { value: "node-field-map-4::in" } });

    expect(screen.queryByTestId("port-validation-error-banner")).toBeNull();
    const connectBtn = screen.getByTestId("wire-connect-button") as HTMLButtonElement;
    expect(connectBtn.disabled).toBe(false);

    fireEvent.click(connectBtn);
    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows[0]?.edges).toHaveLength(1);
    });
  });

  it("3. supports copy/paste with offset coordinates, delete with one-click Undo toast, and auto-layout preserving semanticHash", async () => {
    installBackendFetchHandler();
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "wf-editing-demo",
      projectState: {
        ...emptyWorkflowBlueprint,
        workflows: [
          {
            id: "wf-ops",
            name: "Canvas Ops Flow",
            trigger: { kind: "manual" },
            nodes: [
              {
                id: "node-webhook-1",
                type: "core.webhook",
                label: "Webhook Trigger",
                data: { method: "post" },
              },
              {
                id: "node-math-2",
                type: "core.math",
                label: "Calculate Total",
                data: { operation: "add" },
              },
            ],
            edges: [
              {
                id: "e-1",
                source: "node-webhook-1",
                target: "node-math-2",
                sourceHandle: "out",
                targetHandle: "in",
              },
            ],
          },
        ],
      },
      activeNav: "workflows",
      currentRevision: 1,
    });

    render(<StudioApp />);

    // Select node-math-2, Copy, and Paste
    const mathNode = await screen.findByTestId("canvas-node-node-math-2");
    fireEvent.click(mathNode);
    const copyBtn = await screen.findByTestId("canvas-copy-button");
    fireEvent.click(copyBtn);
    const pasteBtn = await screen.findByTestId("canvas-paste-button");
    fireEvent.click(pasteBtn);

    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows[0]?.nodes).toHaveLength(3);
    });
    const pastedNode = useStudioStore.getState().projectState!.workflows[0]!.nodes.find((n) => n.id.startsWith("node-math-2-copy-"));
    expect(pastedNode).toBeDefined();

    // Delete the pasted node -> Undo toast appears -> Click Undo -> Node restored
    const deleteBtn = await screen.findByTestId("delete-selected-button");
    fireEvent.click(deleteBtn);
    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows[0]?.nodes).toHaveLength(2);
    });

    const undoToastButton = await screen.findByTestId("canvas-undo-toast-button");
    fireEvent.click(undoToastButton);

    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.workflows[0]?.nodes).toHaveLength(3);
    });

    // Auto-Layout updates metadata.layout without changing semanticHash
    const hashBeforeAutoLayout = semanticHash(useStudioStore.getState().projectState!);
    fireEvent.click(screen.getByTestId("workflow-autolayout-button"));
    await waitFor(() => {
      expect(useStudioStore.getState().projectState?.metadata?.layout?.["node-webhook-1"]).toBeDefined();
    });
    const hashAfterAutoLayout = semanticHash(useStudioStore.getState().projectState!);
    expect(hashAfterAutoLayout).toBe(hashBeforeAutoLayout);
  });

  const triggerOnly = (role: "owner" | "viewer") => ({
    user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "wf-editing-demo",
    activeNav: "workflows" as const,
    currentRevision: 1,
    projectState: {
      ...emptyWorkflowBlueprint,
      workflows: [
        {
          id: "wf-apps",
          name: "App Flow",
          trigger: { kind: "webhook" as const },
          nodes: [{ id: "trigger", type: "core.webhook", label: "Webhook", data: {} }],
          edges: [],
        },
      ],
    },
  });

  it("4. story 9.6: an app step with no connection asks for its key in the picker, and binds it to the new step", async () => {
    const fetchSpy = installBackendFetchHandler();
    const secretCalls: Array<Record<string, unknown>> = [];
    const opsHandler = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/secrets") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        secretCalls.push(body);
        const secret = {
          id: "sec_1",
          ref: body.ref,
          kind: body.kind,
          label: body.label,
          appOrBrick: body.appOrBrick,
          envScope: "all",
          keyHint: "…-key",
          status: "active",
          usedBy: [],
          updatedAt: new Date().toISOString(),
        };
        return new Response(JSON.stringify({ secret }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return opsHandler(input, init);
    });
    Element.prototype.scrollIntoView = function scrollIntoView() {};
    useStudioStore.getState().resetStore(triggerOnly("owner"));
    render(<StudioApp />);

    fireEvent.click(await screen.findByTestId("step-add-trigger-out"));
    fireEvent.change(await screen.findByTestId("step-picker-search"), { target: { value: "slack post message" } });
    const row = screen.getAllByTestId(/^step-picker-item-int:slack\./)[0]!;
    const type = row.getAttribute("data-testid")!.replace("step-picker-item-", "");
    fireEvent.click(row);

    // The step is added (one change), and the picker turns into Connect Slack.
    const form = await screen.findByTestId("step-picker-connect");
    expect(form.textContent).toContain("Connect Slack");
    const step = useStudioStore.getState().projectState!.workflows[0]!.nodes.find((n) => n.type === type)!;
    expect(step).toBeDefined();

    // An empty key says what to do; a key is saved as a secret bound to the new step.
    fireEvent.click(screen.getByTestId("step-picker-connect-submit"));
    expect(await screen.findByText("Paste a Slack key, or skip and connect it later from the step's settings.")).toBeDefined();
    fireEvent.change(screen.getByTestId("step-picker-connect-value"), { target: { value: "placeholder-slack-key" } });
    fireEvent.click(screen.getByTestId("step-picker-connect-submit"));
    await waitFor(() => expect(secretCalls).toHaveLength(1));
    expect(secretCalls[0]).toMatchObject({
      ref: "sec_slack",
      appOrBrick: "slack",
      value: "placeholder-slack-key",
      bindTarget: { targetKind: "node", targetId: step.id, secretName: "CONNECTION_REF" },
    });
    await waitFor(() => expect(screen.queryByTestId("step-picker-connect")).toBeNull());
  });

  it("5. story 9.6: a viewer has no '+' (the canvas is read-only), and a builder has one under each output", async () => {
    installBackendFetchHandler();
    useStudioStore.getState().resetStore(triggerOnly("viewer"));
    const { unmount } = render(<StudioApp />);
    expect(await screen.findByTestId("canvas-node-trigger")).toBeDefined();
    expect(screen.queryByTestId("step-add-trigger-out")).toBeNull();
    unmount();

    useStudioStore.getState().resetStore(triggerOnly("owner"));
    render(<StudioApp />);
    const plus = await screen.findByTestId("step-add-trigger-out");
    // The last step's '+' shows without hover.
    expect(plus.getAttribute("data-always")).toBe("true");
    expect(plus.getAttribute("aria-label")).toBe("Add a step after Webhook");
  });

  it("6. story 9.6: a step whose input can't take the output's data is not added, and the picker says why", async () => {
    const fetchSpy = installBackendFetchHandler();
    Element.prototype.scrollIntoView = function scrollIntoView() {};
    const state = triggerOnly("owner");
    state.projectState.workflows[0]!.nodes.push({ id: "node-math-2", type: "core.math", label: "Total", data: {} });
    state.projectState.workflows[0]!.edges.push({ id: "e1", source: "trigger", target: "node-math-2", sourceHandle: "out", targetHandle: "in" } as never);
    useStudioStore.getState().resetStore(state);
    render(<StudioApp />);

    fireEvent.click(await screen.findByTestId("step-add-node-math-2-out"));
    fireEvent.change(await screen.findByTestId("step-picker-search"), { target: { value: "bounded loop" } });
    fireEvent.click(screen.getByTestId("step-picker-item-core.loop"));
    expect((await screen.findByTestId("step-picker-error")).textContent).toBe(
      "Bounded Loop can't follow this output. Cannot connect number output to array input",
    );
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).endsWith("/ops"))).toHaveLength(0);
    expect(useStudioStore.getState().projectState!.workflows[0]!.nodes).toHaveLength(2);
  });
});
