// Story 10.2: the turn-on sheet, the shared page piece the Bricks page and (9.11) the step picker open. It names what
// else turns on and what the brick adds; a conflict disables confirm with the reason; an experimental brick needs a
// tick; a money brick carries a note; confirm commits the needed bricks, the brick and a caller's extra ops as one
// request (one revision) with the caller's label, and one undo takes all of it back; a viewer gets nothing.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURN_ON_COPY } from "../src/copy/bricks.ts";
import { TurnOnSheet } from "../src/pages/_shared/turn-on-sheet.tsx";
import { turnOnOps, turnOnSummary } from "../src/pages/_shared/turn-on.ts";
import { useStudioStore } from "../src/store.ts";
import { DEFAULT_CATALOG, computeBrickEnablePreview } from "../src/types.ts";
import type { BlueprintState } from "../src/types.ts";

const blueprint = (bricks: string[]): BlueprintState => ({
  schemaVersion: 2,
  project: "acme-saas",
  identity: "stub",
  bricks: bricks.map((id) => ({ id, config: {} })),
  entities: [],
  workflows: [{ id: "wf-bill", name: "Bill", trigger: { kind: "manual" }, nodes: [{ id: "n1", type: "trigger.manual", label: "Start", data: {} }], edges: [] }],
  secretRefs: [],
});

function signIn(role: "owner" | "viewer", bricks: string[]) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "asha@example.com", name: "Asha" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme-saas",
    projectState: blueprint(bricks),
    catalog: DEFAULT_CATALOG,
    activeNav: "bricks",
  });
}

type OpsBody = { ops: Array<Record<string, unknown>>; summary?: string };

/** A fake /ops endpoint that applies enable_brick, remove_brick, add_node and remove_node, one revision per request. */
function fakeOps(fail = false) {
  const bodies: OpsBody[] = [];
  let state = useStudioStore.getState().projectState!;
  let revision = 0;
  globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (!String(url).endsWith("/ops")) return new Response("{}", { status: 404 });
    const body = JSON.parse(String(init?.body ?? "{}")) as OpsBody;
    bodies.push(body);
    if (fail) {
      return new Response(JSON.stringify({ error: { code: "VALIDATION_FAILED", issues: [] } }), {
        status: 422,
        headers: { "content-type": "application/json" },
      });
    }
    for (const op of body.ops) {
      if (op.type === "enable_brick") state = { ...state, bricks: [...state.bricks, { id: String(op.brickId), config: {} }] };
      if (op.type === "remove_brick") state = { ...state, bricks: state.bricks.filter((b) => b.id !== op.brickId) };
      if (op.type === "add_node" || op.type === "remove_node") {
        state = {
          ...state,
          workflows: state.workflows.map((wf) =>
            wf.id !== op.workflowId
              ? wf
              : {
                  ...wf,
                  nodes: op.type === "add_node" ? [...wf.nodes, op.node as (typeof wf.nodes)[number]] : wf.nodes.filter((n) => n.id !== op.nodeId),
                },
          ),
        };
      }
    }
    revision += 1;
    return new Response(JSON.stringify({ revision, state }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return bodies;
}

const debitStep = {
  opId: "add-debit",
  type: "add_node",
  workflowId: "wf-bill",
  node: { id: "n2", type: "credit-wallet.debit", label: "Debit Credits", data: {} },
};

const originalFetch = globalThis.fetch;
beforeEach(() => useStudioStore.getState().resetStore());
afterEach(() => {
  globalThis.fetch = originalFetch;
  cleanup();
});

describe("the turn-on batch (story 10.2)", () => {
  it("turns on the needed bricks, then the brick, then the identity switch, then the caller's ops", () => {
    const wallet = computeBrickEnablePreview("credit-wallet", blueprint([]), DEFAULT_CATALOG)!;
    expect(turnOnOps(wallet, "stub", [debitStep], 1).map((op) => [op.type, op.brickId ?? op.opId])).toEqual([
      ["enable_brick", "multi-workspace"],
      ["enable_brick", "credit-wallet"],
      ["add_node", "add-debit"],
    ]);
    expect(turnOnSummary(wallet)).toBe("Turn on Ledger & Credit Wallet and Multi-Tenant Hierarchy");
    expect(turnOnSummary(wallet, "  Add a debit step  ")).toBe("Add a debit step");

    const auth = computeBrickEnablePreview("core-auth", blueprint([]), DEFAULT_CATALOG)!;
    const authOps = turnOnOps(auth, "stub", [], 1);
    expect(authOps.at(-1)).toMatchObject({ type: "set_identity", identity: "core-auth" });
    expect(turnOnOps(auth, "core-auth", [], 1).some((op) => op.type === "set_identity")).toBe(false);
  });

  it("the preview only gains fields: the tables a brick adds and the money bricks it turns on", () => {
    const wallet = computeBrickEnablePreview("credit-wallet", blueprint([]), DEFAULT_CATALOG)!;
    expect(wallet.adds.tables).toContain("credit_wallets");
    expect(wallet.adds.migrations).toContain("migrations/0001_credit_wallet.sql");
    expect(wallet.moneyBricks).toEqual(["credit-wallet"]);
    expect(computeBrickEnablePreview("cron-alarms", blueprint([]), DEFAULT_CATALOG)!.moneyBricks).toEqual([]);
  });
});

describe("the turn-on sheet (story 10.2)", () => {
  it("says what else turns on and what it adds, and a caller's extra op lands in the same revision, undone in one step", async () => {
    signIn("owner", []);
    const bodies = fakeOps();
    const onClose = vi.fn();
    render(<TurnOnSheet brickId="credit-wallet" extraOps={[debitStep]} label="Turn on the wallet and add Debit Credits" onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Turn on Ledger & Credit Wallet" })).toBeTruthy();
    expect(screen.getByTestId("brick-enable-requires").textContent).toContain("This will also turn on: Multi-Tenant Hierarchy.");
    expect(screen.getByTestId("brick-enable-req-multi-workspace").textContent).toContain("Provides workspace-context");
    const adds = screen.getByRole("list", { name: TURN_ON_COPY.addsRoutes });
    expect(adds.textContent).toContain("/api/wallet");
    expect(screen.getByRole("list", { name: TURN_ON_COPY.addsSteps }).textContent).toContain("Debit Credits");
    expect(screen.getByRole("list", { name: TURN_ON_COPY.addsTables }).textContent).toContain("credit_wallets");
    expect(screen.getByTestId("brick-enable-money").textContent).toContain("Ledger & Credit Wallet moves money.");
    expect(screen.getByTestId("brick-enable-confirm").textContent).toBe("Turn on 2 bricks");

    fireEvent.click(screen.getByTestId("brick-enable-confirm"));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith("credit-wallet"));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.summary).toBe("Turn on the wallet and add Debit Credits");
    expect(bodies[0]!.ops.map((op) => op.type)).toEqual(["enable_brick", "enable_brick", "add_node"]);
    const after = useStudioStore.getState();
    expect(after.currentRevision).toBe(1);
    expect(after.projectState!.bricks.map((b) => b.id)).toEqual(["multi-workspace", "credit-wallet"]);
    expect(after.undoStack).toHaveLength(1);

    // One undo takes the bricks and the step back together.
    const undone = await useStudioStore.getState().undoLastBatch();
    expect(undone.ok).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(useStudioStore.getState().projectState!.bricks).toEqual([]);
    expect(useStudioStore.getState().projectState!.workflows[0]!.nodes.map((n) => n.id)).toEqual(["n1"]);
  });

  it("a brick that needs nothing says so; Cancel closes without a request", () => {
    signIn("owner", []);
    const bodies = fakeOps();
    const onClose = vi.fn();
    render(<TurnOnSheet brickId="multi-workspace" onClose={onClose} />);
    expect(screen.getByTestId("brick-enable-requires").textContent).toContain(TURN_ON_COPY.nothingElse);
    expect(screen.queryByTestId("brick-enable-money")).toBeNull();
    expect(screen.getByTestId("brick-enable-confirm").textContent).toBe("Turn on Multi-Tenant Hierarchy");
    fireEvent.click(screen.getByTestId("brick-enable-cancel"));
    expect(onClose).toHaveBeenCalledWith(null);
    expect(bodies).toHaveLength(0);
  });

  it("a conflict disables confirm with the reason, and pressing it sends nothing", () => {
    signIn("owner", ["subscription-plans"]);
    const bodies = fakeOps();
    render(<TurnOnSheet brickId="outbound-webhooks" onClose={() => undefined} />);
    expect(screen.getByTestId("brick-enable-conflicts").textContent).toContain("It can't run beside Subscription & Plan Entitlements.");
    const confirm = screen.getByTestId("brick-enable-confirm");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain("Turn off Subscription & Plan Entitlements first: Both mount routes under the /api/subscriptions prefix");
    fireEvent.click(confirm);
    expect(bodies).toHaveLength(0);
  });

  it("an experimental brick needs the tick before confirm", () => {
    signIn("owner", []);
    render(<TurnOnSheet brickId="scripting-sandbox" onClose={() => undefined} />);
    expect(screen.getByTestId("brick-enable-confirm").getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain(TURN_ON_COPY.needsExperimentalTick);
    fireEvent.click(screen.getByRole("checkbox", { name: TURN_ON_COPY.experimentalLabel }));
    expect(screen.getByTestId("brick-enable-confirm").getAttribute("aria-disabled")).not.toBe("true");
  });

  it("a refused commit shows a sentence in the sheet and keeps it open", async () => {
    signIn("owner", []);
    fakeOps(true);
    const onClose = vi.fn();
    render(<TurnOnSheet brickId="cron-alarms" onClose={onClose} />);
    fireEvent.click(screen.getByTestId("brick-enable-confirm"));
    await waitFor(() => expect(screen.getByTestId("brick-enable-error").textContent).toContain(TURN_ON_COPY.failed));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("brick-enable-sheet")).toBeTruthy();
  });

  it("asks the role where it opens: a viewer gets no sheet", () => {
    signIn("viewer", []);
    render(<TurnOnSheet brickId="credit-wallet" onClose={() => undefined} />);
    expect(screen.queryByTestId("brick-enable-sheet")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
