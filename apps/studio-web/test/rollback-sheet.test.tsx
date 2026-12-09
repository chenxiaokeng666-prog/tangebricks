// @vitest-environment jsdom
// Story 11.5: the rollback sheet. The dry run comes first; the rollback is code only by default; "Restore data too" needs
// the environment's name typed; the confirm says why it can't run; a refusal is worded by the copy module and offers the
// dry run again; a sheet closed mid-rollback and opened again shows it running and sends no second one.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentDeploymentRecordPayload, RollbackReviewPayload } from "../src/api.ts";
import { rollbackBlockedReason } from "../src/pages/deploys/rollback-face.ts";
import { RollbackSheet } from "../src/pages/deploys/rollback-sheet.tsx";
import { useStudioStore } from "../src/store.ts";

const isDisabled = (el: HTMLElement) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const deployment = (id: string, version: string, revision: number) =>
  ({
    deployId: id,
    versionLabel: version,
    revision,
    buildHash: `${id}_build`.padEnd(64, "b"),
    codeHash: "c".repeat(64),
    graphHash: "g".repeat(64),
  }) as unknown as EnvironmentDeploymentRecordPayload;
const TARGET = deployment("dep_v1", "v1", 1);
const CURRENT = deployment("dep_v2", "v2", 2);

const plan = {
  worker: { scriptName: "px-acme-preview", currentCodeHash: "c2".repeat(32), nextCodeHash: "c1".repeat(32), currentGraphHash: null, nextGraphHash: null },
  d1: { databaseName: "px-acme-preview-db" },
  workflows: [{ workflowName: "Billing", action: "update" }],
  cronTriggers: { currentCrons: ["0 * * * *"], nextCrons: [] },
};

function review(over: Partial<RollbackReviewPayload["schema"]> = {}, restore = true): RollbackReviewPayload {
  return {
    kind: "code",
    dataKept: true,
    summary: "Code only: the data is kept.",
    schema: { migrationsSinceTarget: [], codeOnlyAllowed: true, note: "No database change since v1: older code runs on the current schema.", ...over },
    dataRestore: restore
      ? {
          available: true,
          restorePointDeploymentId: "dep_v1",
          takenAt: "2026-12-10T09:00:00.000Z",
          minutesAgo: 60,
          ago: "about 60 minutes ago",
          lossWindow: "Restoring data loses every write made since 09:00 UTC.",
        }
      : { available: false, code: "NO_RESTORE_POINT", reason: "No copy of the data was saved for that deploy." },
  };
}

const dryRun = (r: RollbackReviewPayload = review()) => ({
  ok: true,
  dryRun: true,
  rollbackFromDeploymentId: "dep_v2",
  targetDeploymentId: "dep_v1",
  project: "acme",
  orgId: "org_1",
  envName: "preview",
  reusedCachedBuild: true,
  assembleCount: 0,
  plan,
  rollback: r,
});

const rolledBack = (restored = false) => ({
  ...dryRun(),
  dryRun: undefined,
  deployId: "dep_v3",
  revision: 1,
  statusMessage: "Rolled back to r1",
  ...(restored ? { restoreData: { restored: true, fromDeploymentId: "dep_v1" } } : {}),
});

function sheet(client: QueryClient, open = true) {
  return (
    <QueryClientProvider client={client}>
      <RollbackSheet open={open} project="acme" orgId="org_1" envName="preview" target={TARGET} current={CURRENT} onClose={() => {}} />
    </QueryClientProvider>
  );
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function signIn(role: "owner" | "viewer" = "owner") {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "a@example.com", name: "A" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme",
  });
}

beforeEach(() => signIn());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the rollback sheet (story 11.5)", () => {
  it("shows the dry run before the confirm, then rolls the code back only, with the data kept", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let releaseDry: () => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push(body);
      if (body.dryRun) {
        await new Promise<void>((resolve) => (releaseDry = resolve));
        return json(dryRun());
      }
      return json(rolledBack());
    });
    render(sheet(newClient()));
    // while the dry run runs, the confirm waits for it and says so
    await screen.findByTestId("rollback-plan-loading");
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("The dry run is still running");
    expect(screen.getByTestId("rollback-target-summary").textContent).toBe(`v1 · r1 (${TARGET.buildHash.slice(0, 10)})`);
    releaseDry();

    await screen.findByTestId("rollback-worker-diff-card");
    expect(screen.getByTestId("rollback-worker-diff-card").textContent).toContain("Cached build reused");
    expect(screen.getByTestId("rollback-workflows-diff-card").textContent).toContain("Billing (update)");
    expect(screen.getByTestId("rollback-code-only-card").textContent).toContain("the data is kept");
    expect(screen.getByRole("checkbox", { name: "Restore data too" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("Puts Preview back on v1 (r1). The data is kept.");

    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    await waitFor(() => expect(screen.getByTestId("rollback-success-banner").textContent).toContain("Rolled back to r1."));
    expect(screen.getByTestId("rollback-success-banner").textContent).toContain("rolled back from dep_v2");
    expect(screen.getByTestId("rollback-success-data").textContent).toBe("Code only: the data was kept.");
    expect(sent.filter((b) => !b.dryRun)).toEqual([{ targetDeploymentId: "dep_v1", orgId: "org_1" }]);
    expect(screen.getByTestId("cancel-rollback-button").textContent).toBe("Close");
  });

  it("Restore data too stays disabled until the environment's name is typed, then sends the confirmation", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push(body);
      return json(body.dryRun ? dryRun() : rolledBack(true));
    });
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    expect(screen.getByTestId("rollback-data-loss-window").textContent).toContain("Restoring data loses every write made since 09:00 UTC on 10 Dec 2026");
    fireEvent.click(screen.getByRole("checkbox", { name: "Restore data too" }));
    const confirm = screen.getByTestId("confirm-rollback-button");
    expect(confirm.textContent).toContain("Roll back and restore data to v1 (r1)");
    expect(isDisabled(confirm)).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("Type preview to confirm.");
    fireEvent.change(screen.getByLabelText("Type preview to confirm the data restore"), { target: { value: "production" } });
    expect(isDisabled(confirm)).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("That doesn't match. Type preview exactly to confirm.");
    fireEvent.change(screen.getByLabelText("Type preview to confirm the data restore"), { target: { value: "preview" } });
    expect(isDisabled(confirm)).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByTestId("rollback-success-data").textContent).toBe("The data was restored to the snapshot."));
    expect(sent.filter((b) => !b.dryRun)).toEqual([{ targetDeploymentId: "dep_v1", restoreData: true, confirmDataLoss: "preview", orgId: "org_1" }]);
  });

  it("a refusal is worded by the copy module and offers the dry run again", async () => {
    let dryRuns = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.dryRun) {
        dryRuns += 1;
        return json(dryRun());
      }
      return json({ error: { code: "BUILD_NOT_FOUND", message: "artifact gone" } }, 404);
    });
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("failed"));
    expect(screen.getByTestId("rollback-progress").textContent).toContain("That build no longer exists.");
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("The last rollback didn't finish. Run the dry run again first");
    fireEvent.click(screen.getByRole("button", { name: "Run the dry run again" }));
    await waitFor(() => expect(dryRuns).toBe(2));
    await waitFor(() => expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(false));
  });

  it("closed mid-rollback and opened again, it shows the rollback running and sends no second one", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let release: () => void = () => {};
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push(body);
      if (body.dryRun) return json(dryRun());
      await new Promise<void>((resolve) => (release = resolve));
      return json(rolledBack());
    });
    const client = newClient();
    const first = render(sheet(client));
    await screen.findByTestId("rollback-worker-diff-card");
    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("rolling-back"));
    first.unmount();

    render(sheet(client));
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("rolling-back"));
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("The rollback is running");
    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    release();
    // the sheet opened since follows that rollback to its answer, and offers no second one
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("rolled-back"));
    expect(screen.getByTestId("rollback-success-banner").textContent).toContain("rolled back from dep_v2");
    expect(screen.getByTestId("cancel-rollback-button").textContent).toBe("Close");
    expect(screen.queryByTestId("confirm-rollback-button")).toBeNull();
    expect(sent.filter((b) => !b.dryRun)).toHaveLength(1);
  });

  it("a rollback refused at the confirm for a major is sent again with the acknowledgement, with no new dry run", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const majorRefusal = {
      ok: false,
      error: {
        code: "UPGRADE_MAJOR_REQUIRES_ACK",
        message: "brick-a major upgrade needs acknowledgement",
        refusals: [{ code: "UPGRADE_MAJOR_REQUIRES_ACK", brick: "brick-a", from: "1.4.0", to: "2.0.0", acknowledge: "brick-a@2", message: "x" }],
        requiresAcknowledgement: ["brick-a@2"],
      },
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push(body);
      if (body.dryRun) return json(dryRun());
      return Array.isArray(body.acknowledgeUpgrades) ? json(rolledBack()) : json(majorRefusal, 422);
    });
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    const panel = await screen.findByTestId("rollback-upgrade-ack");
    expect(panel.textContent).toContain("brick-a: 1.4.0 → 2.0.0 (major)");
    expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).not.toBe("failed");
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("Acknowledge the major upgrades above first");
    fireEvent.click(screen.getByTestId("rollback-upgrade-ack-checkbox-brick-a"));
    expect(screen.getByTestId("rollback-upgrade-ack-confirm").textContent).toBe("Acknowledge and roll back");
    fireEvent.click(screen.getByTestId("rollback-upgrade-ack-confirm"));
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("rolled-back"));
    expect(sent.map((b) => [b.dryRun === true, b.acknowledgeUpgrades])).toEqual([
      [true, undefined],
      [false, undefined],
      [false, ["brick-a@2"]],
    ]);
  });

  it("says why it can't roll back: a refused target, and code only refused with no data to restore", async () => {
    let next = review({ rollbackAllowed: false, targetMigrationsMissing: ["0003_add.sql"] });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(dryRun(next)));
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toMatch(/needs database changes this environment doesn't have/);
    cleanup();

    next = review({ codeOnlyAllowed: false, migrationsSinceTarget: [{ name: "0002_drop.sql", additive: false, reason: "drops a column" }] }, false);
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    expect(screen.getByTestId("rollback-non-additive-migrations").textContent).toContain("0002_drop.sql: drops a column");
    expect(screen.getByTestId("rollback-data-restore-unavailable").textContent).toContain("No copy of the data was saved for that deploy.");
    expect(screen.queryByRole("checkbox", { name: "Restore data too" })).toBeNull();
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe(
      "The code can't go back on its own here, and the data can't be restored. Deploy a fix forward instead",
    );
  });

  it("after a failure the confirm waits for the fresh dry run, not the one it had", async () => {
    let releaseSecond: () => void = () => {};
    let dryRuns = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (body.dryRun) {
        dryRuns += 1;
        if (dryRuns === 2) await new Promise<void>((resolve) => (releaseSecond = resolve));
        return json(dryRun());
      }
      return json({ error: { code: "BUILD_NOT_FOUND", message: "gone" } }, 404);
    });
    render(sheet(newClient()));
    await screen.findByTestId("rollback-worker-diff-card");
    fireEvent.click(screen.getByTestId("confirm-rollback-button"));
    await waitFor(() => expect(screen.getByTestId("rollback-sheet").getAttribute("data-state")).toBe("failed"));
    fireEvent.click(screen.getByRole("button", { name: "Run the dry run again" }));
    await waitFor(() => expect(dryRuns).toBe(2));
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toBe("The dry run is still running");
    releaseSecond();
    await waitFor(() => expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(false));
  });

  it("a viewer's sheet asks for no dry run and says why it can't roll back", async () => {
    signIn("viewer");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(dryRun()));
    render(sheet(newClient()));
    expect(isDisabled(screen.getByTestId("confirm-rollback-button"))).toBe(true);
    expect(screen.getByTestId("rollback-confirm-reason").textContent).toMatch(/.+/);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("rollbackBlockedReason", () => {
  const base = {
    roleReason: null,
    dryRunPending: false,
    dryRunFailed: false,
    running: false,
    failed: false,
    review: review(),
    pendingMajors: 0,
    restoreData: false,
    typed: "",
    envName: "preview",
  };
  it("says why in the order a person fixes things, and nothing when the rollback can run", () => {
    expect(rollbackBlockedReason(base)).toBeNull();
    expect(rollbackBlockedReason({ ...base, roleReason: "Only owners can roll back" })).toBe("Only owners can roll back");
    expect(rollbackBlockedReason({ ...base, review: review({ rollbackAllowed: false }) })).toMatch(/needs database changes/);
    expect(rollbackBlockedReason({ ...base, pendingMajors: 1 })).toBe("Acknowledge the major upgrades above first");
    expect(rollbackBlockedReason({ ...base, review: review({ codeOnlyAllowed: false }) })).toMatch(/Tick Restore data too/);
    expect(rollbackBlockedReason({ ...base, review: review({ codeOnlyAllowed: false }), restoreData: true, typed: "preview" })).toBeNull();
    expect(rollbackBlockedReason({ ...base, restoreData: true, typed: "preview " })).toBe("That doesn't match. Type preview exactly to confirm.");
  });
});
