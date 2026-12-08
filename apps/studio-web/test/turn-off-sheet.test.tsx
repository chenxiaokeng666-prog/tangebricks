// Story 10.3: the turn-off sheet. It lists every brick that stops working without the brick (transitively, each once),
// the workflows whose steps stop working, and what is removed, with a note when money moves; Turn off opens the sheet's
// inline confirm step; confirming commits one request (one revision) built from the current state, and one undo brings
// every brick back with its settings. A stale base keeps the sheet open on the recomputed impact; a refused commit
// shows one error; another change in flight disables it; a viewer gets nothing.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURN_OFF_COPY } from "../src/copy/bricks.ts";
import { TurnOffSheet } from "../src/pages/_shared/turn-off-sheet.tsx";
import { turnOffOps, turnOffSummary } from "../src/pages/_shared/turn-off.ts";
import { useStudioStore } from "../src/store.ts";
import { DEFAULT_CATALOG, computeBrickDisableImpact } from "../src/types.ts";
import type { BlueprintState } from "../src/types.ts";

const WALLET_CONFIG = { creditsPerUnit: 25, minOrderAmount: 1 };

const blueprint = (bricks: string[], identity = "stub"): BlueprintState => ({
  schemaVersion: 2,
  project: "acme-saas",
  identity,
  bricks: bricks.map((id) => ({ id, config: id === "credit-wallet" ? { ...WALLET_CONFIG } : {} })),
  entities: [],
  workflows: [
    {
      id: "wf-pay",
      name: "Charge Customer",
      trigger: { kind: "manual" },
      nodes: [
        { id: "n1", type: "trigger.manual", label: "Start", data: {} },
        { id: "n2", type: "credit-wallet.debit", label: "Debit Credits", data: {} },
      ],
      edges: [],
    },
  ],
  secretRefs: [],
});

function signIn(role: "owner" | "viewer", state: BlueprintState) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "asha@example.com", name: "Asha" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme-saas",
    projectState: state,
    catalog: DEFAULT_CATALOG,
    activeNav: "bricks",
  });
}

type OpsBody = { ops: Array<Record<string, unknown>>; summary?: string; baseRevision?: number };

/** A fake /ops endpoint that applies enable_brick (with its config), remove_brick and set_identity, one revision per request. */
function fakeOps(fail = false, server?: { state: BlueprintState; revision: number }) {
  const bodies: OpsBody[] = [];
  let state = server?.state ?? useStudioStore.getState().projectState!;
  let revision = server?.revision ?? 0;
  globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith("/ops")) return new Response("{}", { status: 404 });
    const body = JSON.parse(String(init?.body ?? "{}")) as OpsBody;
    bodies.push(body);
    if (body.baseRevision !== undefined && body.baseRevision !== revision) {
      return new Response(
        JSON.stringify({
          error: {
            code: "CONFLICT",
            message: "Base revision is stale",
            baseRevision: body.baseRevision,
            currentRevision: revision,
            conflicts: [],
            currentState: state,
            interveningOps: [],
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    }
    if (fail) {
      return new Response(JSON.stringify({ error: { code: "VALIDATION_FAILED", issues: [] } }), {
        status: 422,
        headers: { "content-type": "application/json" },
      });
    }
    for (const op of body.ops) {
      if (op.type === "enable_brick") state = { ...state, bricks: [...state.bricks, { id: String(op.brickId), config: { ...(op.config as object) } }] };
      if (op.type === "remove_brick") state = { ...state, bricks: state.bricks.filter((b) => b.id !== op.brickId) };
      if (op.type === "set_identity") state = { ...state, identity: String(op.identity) };
    }
    revision += 1;
    return new Response(JSON.stringify({ revision, state }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return bodies;
}

// marketplace-splits needs only the wallet here, so it stops working only because the wallet turns off (depth 2).
const splits = DEFAULT_CATALOG["marketplace-splits"]!;
const CHAIN = { ...DEFAULT_CATALOG, "marketplace-splits": { ...splits, requires: ["credit-wallet"] } };
const SPLITS = splits.ui?.displayName ?? "marketplace-splits";

const confirmStep = () => screen.getByRole("group", { name: /^Turn off .*\?$/ });

const originalFetch = globalThis.fetch;
beforeEach(() => useStudioStore.getState().resetStore());
afterEach(() => {
  globalThis.fetch = originalFetch;
  cleanup();
});

describe("the turn-off impact and batch (story 10.3)", () => {
  it("finds every brick that stops working, transitively and once each, deepest first", () => {
    const state = blueprint(["multi-workspace", "credit-wallet", "marketplace-splits", "cron-alarms"]);
    const impact = computeBrickDisableImpact("multi-workspace", state, CHAIN)!;
    // marketplace-splits needs credit-wallet, which needs multi-workspace: it is listed (deepest first) and once.
    expect(impact.dependentBricks.map((d) => [d.brickId, d.depth])).toEqual([
      ["marketplace-splits", 2],
      ["credit-wallet", 1],
      ["cron-alarms", 1],
    ]);
    expect(impact.dependentWorkflows).toEqual([
      { workflowId: "wf-pay", workflowName: "Charge Customer", nodeIds: ["n2"], steps: ["Debit Credits"], movesMoney: true },
    ]);
    expect(impact.moneyBricks).toEqual(["credit-wallet"]);
    expect(impact.removes.routes).toContain("/api/wallet");
    expect(impact.removes.tables).toContain("credit_wallets");

    // A brick that needs two of the brick's capabilities is listed once.
    const profile = DEFAULT_CATALOG["user-profile"]!;
    const catalog = { ...DEFAULT_CATALOG, "user-profile": { ...profile, requires: ["user-identity", "session-context"] } };
    const auth = computeBrickDisableImpact("core-auth", blueprint(["core-auth", "user-profile"]), catalog)!;
    expect(auth.dependentBricks.map((d) => d.brickId)).toEqual(["user-profile"]);
  });

  it("removes the dependents, then the brick, resets a removed sign-in brick's identity first, and skips what is already off", () => {
    const state = blueprint(["multi-workspace", "credit-wallet", "marketplace-splits"]);
    const impact = computeBrickDisableImpact("multi-workspace", state, CHAIN)!;
    expect(turnOffOps(impact, state, 1).map((op) => [op.type, op.brickId])).toEqual([
      ["remove_brick", "marketplace-splits"],
      ["remove_brick", "credit-wallet"],
      ["remove_brick", "multi-workspace"],
    ]);
    expect(turnOffSummary(impact)).toBe(`Turn off Multi-Tenant Hierarchy and ${SPLITS}, Ledger & Credit Wallet`);
    // Someone else turned marketplace-splits off since the impact was worked out: no remove for it.
    expect(turnOffOps(impact, blueprint(["multi-workspace", "credit-wallet"]), 1).map((op) => op.brickId)).toEqual(["credit-wallet", "multi-workspace"]);

    const authState = blueprint(["core-auth", "user-profile"], "core-auth");
    const auth = computeBrickDisableImpact("core-auth", authState, DEFAULT_CATALOG)!;
    expect(turnOffOps(auth, authState, 1).map((op) => op.type)).toEqual(["set_identity", "remove_brick", "remove_brick"]);
    expect(turnOffOps(auth, authState, 1)[0]).toMatchObject({ identity: "stub" });
    expect(turnOffOps(auth, blueprint([]), 1)).toEqual([]);
  });
});

describe("the turn-off sheet (story 10.3)", () => {
  it("lists what needs it, what uses it and what is removed; the confirm step sends one request, and one undo brings it all back with settings", async () => {
    signIn("owner", blueprint(["multi-workspace", "credit-wallet"]));
    const bodies = fakeOps();
    const onClose = vi.fn();
    render(<TurnOffSheet brickId="multi-workspace" onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Turn off Multi-Tenant Hierarchy" })).toBeTruthy();
    expect(screen.getByTestId("brick-disable-dependents").textContent).toContain("These turn off with it: Ledger & Credit Wallet.");
    expect(screen.getByTestId("brick-disable-dep-credit-wallet").textContent).toContain("Needs workspace-context");
    expect(screen.getByTestId("brick-disable-wf-wf-pay").textContent).toContain("Step: Debit Credits");
    expect(screen.getByRole("list", { name: TURN_OFF_COPY.removesRoutes }).textContent).toContain("/api/wallet");
    expect(screen.getByRole("list", { name: TURN_OFF_COPY.removesTables }).textContent).toContain("credit_wallets");
    expect(screen.getByTestId("brick-disable-money").textContent).toContain("Ledger & Credit Wallet and Charge Customer move money.");
    expect(screen.getByTestId("brick-disable-confirm").textContent).toBe("Turn off 2 bricks");

    // Turn off asks inline; nothing is sent until the confirm step's button.
    fireEvent.click(screen.getByTestId("brick-disable-confirm"));
    expect(bodies).toHaveLength(0);
    const step = confirmStep();
    expect(step.textContent).toContain("Multi-Tenant Hierarchy and 1 brick that needs it turn off. 1 workflow loses steps it uses. Ctrl+Z brings it all back.");
    fireEvent.click(within(step).getByRole("button", { name: "Turn off 2 bricks" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("multi-workspace"));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.baseRevision).toBe(0);
    expect(bodies[0]!.summary).toBe("Turn off Multi-Tenant Hierarchy and Ledger & Credit Wallet");
    expect(bodies[0]!.ops.map((op) => [op.type, op.brickId])).toEqual([
      ["remove_brick", "credit-wallet"],
      ["remove_brick", "multi-workspace"],
    ]);
    expect(useStudioStore.getState().projectState!.bricks).toEqual([]);
    expect(useStudioStore.getState().undoStack).toHaveLength(1);

    // One undo: both back, in order, the wallet with its settings.
    const undone = await useStudioStore.getState().undoLastBatch();
    expect(undone.ok).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(useStudioStore.getState().projectState!.bricks).toEqual([
      { id: "multi-workspace", config: {} },
      { id: "credit-wallet", config: WALLET_CONFIG },
    ]);
  });

  it("a brick nothing needs or uses says so; Keep it on leaves the confirm step and Cancel closes without a request", () => {
    signIn("owner", blueprint(["multi-workspace", "cron-alarms"]));
    const bodies = fakeOps();
    const onClose = vi.fn();
    render(<TurnOffSheet brickId="cron-alarms" onClose={onClose} />);
    expect(screen.getByTestId("brick-disable-dependents").textContent).toContain(TURN_OFF_COPY.noDependents);
    expect(screen.getByTestId("brick-disable-workflows").textContent).toContain(TURN_OFF_COPY.noWorkflows);
    expect(screen.queryByTestId("brick-disable-money")).toBeNull();
    fireEvent.click(screen.getByTestId("brick-disable-confirm"));
    fireEvent.click(within(confirmStep()).getByRole("button", { name: TURN_OFF_COPY.keepOn }));
    expect(screen.queryByRole("group", { name: /^Turn off .*\?$/ })).toBeNull();
    fireEvent.click(screen.getByTestId("brick-disable-cancel"));
    expect(onClose).toHaveBeenCalledWith(null);
    expect(bodies).toHaveLength(0);
  });

  it("a refused commit shows one sentence in the sheet and keeps it open", async () => {
    signIn("owner", blueprint(["multi-workspace", "cron-alarms"]));
    fakeOps(true);
    const onClose = vi.fn();
    render(<TurnOffSheet brickId="cron-alarms" onClose={onClose} />);
    fireEvent.click(screen.getByTestId("brick-disable-confirm"));
    fireEvent.click(within(confirmStep()).getByRole("button", { name: `Turn off ${DEFAULT_CATALOG["cron-alarms"]!.ui!.displayName!}` }));
    await waitFor(() => expect(screen.getByTestId("brick-disable-error").textContent).toContain(TURN_OFF_COPY.failed));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("brick-disable-cancel"));
    expect(useStudioStore.getState().mutationError).toBeNull();
  });

  it("a stale impact is refused (409): the sheet stays open on the project as it is now, then confirms against it", async () => {
    signIn("owner", blueprint(["multi-workspace", "credit-wallet"]));
    // Someone else turned credit-wallet off (revision 1) after this sheet's impact was worked out at revision 0.
    const bodies = fakeOps(false, { state: blueprint(["multi-workspace"]), revision: 1 });
    const onClose = vi.fn();
    render(<TurnOffSheet brickId="multi-workspace" onClose={onClose} />);
    expect(screen.getByTestId("brick-disable-confirm").textContent).toBe("Turn off 2 bricks");
    fireEvent.click(screen.getByTestId("brick-disable-confirm"));
    fireEvent.click(within(confirmStep()).getByRole("button", { name: "Turn off 2 bricks" }));
    await waitFor(() => expect(screen.getByTestId("brick-disable-stale").textContent).toContain(TURN_OFF_COPY.changedTitle));
    expect(onClose).not.toHaveBeenCalled();
    expect(useStudioStore.getState().currentRevision).toBe(1);
    expect(screen.getByTestId("brick-disable-dependents").textContent).toContain(TURN_OFF_COPY.noDependents);
    expect(screen.getByTestId("brick-disable-confirm").textContent).toBe("Turn off Multi-Tenant Hierarchy");

    fireEvent.click(screen.getByTestId("brick-disable-confirm"));
    fireEvent.click(within(confirmStep()).getByRole("button", { name: "Turn off Multi-Tenant Hierarchy" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("multi-workspace"));
    expect(bodies[1]!.baseRevision).toBe(1);
    expect(bodies[1]!.ops.map((op) => op.brickId)).toEqual(["multi-workspace"]);
  });

  it("another change in flight disables Turn off with the reason, and Enter or a click on it sends nothing", () => {
    signIn("owner", blueprint(["multi-workspace"]));
    const bodies = fakeOps();
    useStudioStore.setState({ isMutating: true });
    render(<TurnOffSheet brickId="multi-workspace" onClose={() => undefined} />);
    const button = screen.getByTestId("brick-disable-confirm");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain(TURN_OFF_COPY.busy);
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button);
    expect(screen.queryByRole("group", { name: /^Turn off .*\?$/ })).toBeNull();
    expect(bodies).toHaveLength(0);
  });

  it("a brick already off says so, and Turn off is disabled with that reason", () => {
    signIn("owner", blueprint(["multi-workspace"]));
    render(<TurnOffSheet brickId="cron-alarms" onClose={() => undefined} />);
    const name = DEFAULT_CATALOG["cron-alarms"]!.ui!.displayName!;
    expect(screen.getByTestId("brick-disable-confirm").getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain(TURN_OFF_COPY.alreadyOff(name));
  });

  it("asks the role where it opens: a viewer gets no sheet", () => {
    signIn("viewer", blueprint(["multi-workspace"]));
    render(<TurnOffSheet brickId="multi-workspace" onClose={() => undefined} />);
    expect(screen.queryByTestId("brick-disable-sheet")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
