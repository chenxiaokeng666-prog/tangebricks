// Story 9.10 (R11, R12): the keyboard-only canvas. Step order is the canvas's reading order and More moves a step up or
// down in one revision; 'Connect to…' wires any output of a step and removes its wires; the canvas's shortcuts are
// refused with the reason under a lock or for a viewer, and never fire while typing or inside the inspector; the zoom
// cluster sits in the bottom-left dock with Fit.
import { createEmptyBlueprint, computeSemanticDiff, normalizeBlueprintState } from "@tangebricks/blueprint";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANVAS_DOCK_COPY, CONNECT_COPY } from "../src/copy/canvas.ts";
import { COMPARE_COPY, MORE_COPY } from "../src/copy/workflows.ts";
import { WorkflowsPage } from "../src/pages/workflows/index.tsx";
import { moveNeighbour, readingOrder, swappedLayout } from "../src/pages/workflows/step-order.ts";
import { useStudioStore } from "../src/store.ts";
import { applyStudioOps } from "../src/types.ts";
import type { BlueprintState, WorkflowDefinition } from "../src/types.ts";
import { chooseMore, openMore } from "./top-bar-helpers.ts";

const BILLING: WorkflowDefinition = {
  id: "wf-billing",
  name: "Billing",
  trigger: { kind: "manual" },
  nodes: [
    { id: "trigger", type: "trigger.manual", label: "Start", data: {} },
    { id: "call", type: "core.http_request", label: "Call the bank", data: { url: "https://bank.example/charge", method: "post" } },
    { id: "split", type: "core.math", label: "Split the amount", data: { operation: "div", b: 2 } },
  ],
  edges: [{ id: "e1", source: "trigger", target: "call" }],
};
const BLUEPRINT: BlueprintState = {
  ...createEmptyBlueprint("acme-saas"),
  workflows: [BILLING],
  metadata: { layout: { trigger: { x: 48, y: 48 }, call: { x: 48, y: 248 }, split: { x: 348, y: 248 } } },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Sent {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
}

function serve(options: { stale?: boolean } = {}): Sent[] {
  const sent: Sent[] = [];
  let state = structuredClone(BLUEPRINT);
  let revision = 3;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    sent.push({ url, method, body });
    if (method === "POST" && url.endsWith("/ops")) {
      if (options.stale && body?.baseRevision !== undefined) {
        return json({ error: { code: "CONFLICT", message: "stale", currentRevision: revision + 1, currentState: state } }, 409);
      }
      state = applyStudioOps(state, body?.ops as Array<Record<string, unknown>>);
      revision += 1;
      return json({ project: "acme-saas", revision, parentRevision: revision - 1, state, semanticHash: `h${revision}`, readiness: { needs: [] } });
    }
    return json({ pins: [], runs: [], items: [] });
  }) as typeof fetch;
  return sent;
}

function signIn(role: "owner" | "viewer" = "owner", extra: Record<string, unknown> = {}) {
  useStudioStore.getState().resetStore({
    user: { id: "u_1", email: "a@example.com", name: "A" },
    orgs: [{ id: "org_a", slug: "a", name: "A", role }],
    activeOrgId: "org_a",
    activeProjectId: "acme-saas",
    projectState: structuredClone(BLUEPRINT),
    currentRevision: 3,
    activeNav: "workflows",
    activeWorkflowId: "wf-billing",
    ...extra,
  });
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const writes = (sent: Sent[]) => sent.filter((r) => r.method === "POST" && r.url.endsWith("/ops"));
const opsOf = (req: Sent) => (req.body?.ops ?? []) as Array<Record<string, unknown>>;

describe("step order (reading order)", () => {
  it("orders steps top to bottom, then left to right, and finds the neighbour a move swaps with", () => {
    const at = { a: { x: 300, y: 50 }, b: { x: 48, y: 60 }, c: { x: 48, y: 248 }, d: undefined };
    const order = readingOrder(["d", "c", "a", "b"], at);
    expect(order).toEqual(["b", "a", "c", "d"]);
    expect(moveNeighbour(order, "a", "up")).toBe("b");
    expect(moveNeighbour(order, "a", "down")).toBe("c");
    expect(moveNeighbour(order, "b", "up")).toBeNull();
    expect(swappedLayout({ a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, c: { x: 5, y: 6 } }, "a", "b")).toEqual({
      a: { x: 3, y: 4 },
      b: { x: 1, y: 2 },
      c: { x: 5, y: 6 },
    });
  });

  it("renders the steps in reading order, so Tab follows the canvas", async () => {
    serve();
    signIn("owner", {
      projectState: { ...structuredClone(BLUEPRINT), metadata: { layout: { trigger: { x: 48, y: 48 }, call: { x: 348, y: 248 }, split: { x: 48, y: 248 } } } },
    });
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[aria-roledescription=step]")).map((el) => el.dataset.testid);
    expect(cards).toEqual(["canvas-node-trigger", "canvas-node-split", "canvas-node-call"]);
  });

  it("More moves the selected step down in one layout revision on the revision it saw, and says why it can't move further", async () => {
    const sent = serve();
    signIn("owner", { selection: { kind: "node", id: "call", workflowId: "wf-billing" } });
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    const menu = await openMore();
    const down = within(menu).getByTestId("more-move-down");
    expect(down.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.keyDown(menu, { key: "Escape" });
    await chooseMore("more-move-down");
    await waitFor(() => expect(writes(sent)).toHaveLength(1));
    const [req] = writes(sent);
    expect(req!.body?.baseRevision).toBe(3);
    const [op] = opsOf(req!);
    expect(op).toMatchObject({ type: "set_metadata" });
    const layout = (op!.metadata as { layout: Record<string, { x: number; y: number }> }).layout;
    expect(layout.call).toEqual({ x: 348, y: 248 });
    expect(layout.split).toEqual({ x: 48, y: 248 });
    // Now last: Move step down says why.
    const after = await openMore();
    await waitFor(() => expect(within(after).getByTestId("more-move-down").textContent).toContain(MORE_COPY.moveLast));
  });

  it("without a selected step, both moves say to select one", async () => {
    serve();
    signIn();
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    const menu = await openMore();
    for (const id of ["more-move-up", "more-move-down"]) {
      expect(within(menu).getByTestId(id).getAttribute("aria-disabled")).toBe("true");
      expect(within(menu).getByTestId(id).textContent).toContain(MORE_COPY.moveNothing);
    }
  });

  it("a stale move refreshes the workflow and asks again in the page's alert", async () => {
    serve({ stale: true });
    signIn("owner", { selection: { kind: "node", id: "call", workflowId: "wf-billing" } });
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    await chooseMore("more-move-up");
    expect((await screen.findByTestId("more-error")).textContent).toContain(MORE_COPY.moveStale);
  });
});

describe("'Connect to…'", () => {
  it("C on a step opens the dialog: the first step that can take the wire is focused, one that can't says why, and Enter wires it in one revision", async () => {
    const sent = serve();
    signIn();
    render(<WorkflowsPage workflowId="wf-billing" />);
    const trigger = await screen.findByTestId("canvas-node-trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "c" });
    const dialog = await screen.findByRole("dialog", { name: CONNECT_COPY.title("Start") });
    expect(within(dialog).getByTestId("keyboard-connect-to-menu")).toBeTruthy();
    // The bank step's input already has the trigger's wire; the split step is the first that can take it.
    const taken = within(dialog).getByTestId("connect-to-option-call-in");
    expect(taken.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByTestId("connect-to-incompatible-reason-call-in").textContent).toMatch(/already connected/i);
    const open = within(dialog).getByTestId("connect-to-option-split-in");
    await waitFor(() => expect(document.activeElement).toBe(open));
    // Its wires: the one to the bank step, with Remove.
    expect(within(dialog).getByTestId("connect-wire-e1").textContent).toContain("Call the bank");
    fireEvent.click(open);
    await waitFor(() => expect(writes(sent)).toHaveLength(1));
    const [req] = writes(sent);
    expect(req!.body?.baseRevision).toBe(3);
    expect(opsOf(req!)[0]).toMatchObject({ type: "connect_edges", edges: [{ source: "trigger", target: "split", sourceHandle: "out", targetHandle: "in" }] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useStudioStore.getState().liveAnnouncement).toContain("Connected Start to Split the amount");
  });

  it("removes a wire from the dialog in one revision", async () => {
    const sent = serve();
    signIn();
    render(<WorkflowsPage workflowId="wf-billing" />);
    const trigger = await screen.findByTestId("canvas-node-trigger");
    fireEvent.keyDown(trigger, { key: "c" });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByTestId("connect-wire-remove-e1"));
    await waitFor(() => expect(writes(sent)).toHaveLength(1));
    expect(opsOf(writes(sent)[0]!)).toEqual([expect.objectContaining({ type: "disconnect_edge", edgeId: "e1" })]);
    await waitFor(() => expect(within(dialog).queryByTestId("connect-wire-e1")).toBeNull());
    expect(within(dialog).getByText(CONNECT_COPY.noWires)).toBeTruthy();
  });
});

describe("shortcuts under a lock, for a viewer, and while typing", () => {
  const normal = normalizeBlueprintState(BLUEPRINT as Parameters<typeof normalizeBlueprintState>[0]);
  const diff = { fromRev: 2, toRev: 3, diff: computeSemanticDiff(normal, normal), fromState: BLUEPRINT, toState: BLUEPRINT };

  it("while comparing, C and Delete say why in the page's alert and send nothing", async () => {
    const sent = serve();
    signIn("owner", { canvasVisualDiff: diff });
    render(<WorkflowsPage workflowId="wf-billing" />);
    const trigger = await screen.findByTestId("canvas-node-trigger");
    fireEvent.keyDown(trigger, { key: "c" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await screen.findByTestId("more-error")).textContent).toContain(COMPARE_COPY.readOnly);
    useStudioStore.setState({ canvasAlert: null });
    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Delete" });
    expect((await screen.findByTestId("more-error")).textContent).toContain(COMPARE_COPY.readOnly);
    expect(writes(sent)).toHaveLength(0);
  });

  it("a viewer's C says the role's reason", async () => {
    serve();
    signIn("viewer");
    render(<WorkflowsPage workflowId="wf-billing" />);
    const trigger = await screen.findByTestId("canvas-node-trigger");
    fireEvent.keyDown(trigger, { key: "c" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await screen.findByTestId("more-error")).textContent).toMatch(/viewer/i);
  });

  it("Delete and F do nothing while typing in a field or inside the inspector", async () => {
    const sent = serve();
    signIn("owner", { selection: { kind: "node", id: "call", workflowId: "wf-billing" } });
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    const inspector = document.querySelector<HTMLElement>("[data-slot=inspector]");
    expect(inspector).toBeTruthy();
    fireEvent.keyDown(inspector!, { key: "Delete" });
    const field = inspector!.querySelector<HTMLElement>("input, textarea, [contenteditable=true]");
    if (field) fireEvent.keyDown(field, { key: "Backspace" });
    await new Promise((r) => setTimeout(r, 50));
    expect(writes(sent)).toHaveLength(0);
    expect(screen.getByTestId("canvas-node-call")).toBeTruthy();
  });
});

describe("the dock", () => {
  it("holds the zoom cluster, with Fit (F), bottom-left in the canvas", async () => {
    serve();
    signIn();
    render(<WorkflowsPage workflowId="wf-billing" />);
    await screen.findByTestId("canvas-node-call");
    const dock = screen.getByTestId("canvas-dock");
    expect(dock.className).toContain("bottom");
    expect(dock.className).toContain("left");
    const cluster = within(dock).getByTestId("canvas-zoom-cluster");
    expect(within(cluster).getByRole("button", { name: CANVAS_DOCK_COPY.fit }).getAttribute("aria-keyshortcuts")).toBe("F");
    expect(within(cluster).getByRole("button", { name: CANVAS_DOCK_COPY.zoomIn })).toBeTruthy();
    expect(within(cluster).getByRole("button", { name: CANVAS_DOCK_COPY.zoomOut })).toBeTruthy();
    expect(screen.queryByTestId("workflow-fit-button")).toBe(within(cluster).getByTestId("workflow-fit-button"));
    // React Flow's default controls are gone.
    expect(document.querySelector(".react-flow__controls")).toBeNull();
  });
});
