// Story 9.8 (R8; AD-2, AD-7, AD-10): the runs drawer's rows, the replayed run as URL state (loaded from `run=`, never
// made up when it can't load, cleared on Exit, on another page and on a project switch), 'Open in Monitor', and the
// runs list's invalidation by telemetry frames.
import { createEmptyBlueprint } from "@tangebricks/blueprint";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHistoryItem } from "../src/api.ts";
import { errorCopy } from "../src/copy/errors.ts";
import { invalidateRunsOnFrame, runsKey, runsRequest } from "../src/data/runs.ts";
import { registerStudioNavigator } from "../src/navigation.ts";
import { ReplayBanner } from "../src/pages/workflows/replay-banner.tsx";
import { RunsDrawer, runRows } from "../src/pages/workflows/runs-drawer.tsx";
import { useStudioStore } from "../src/store.ts";
import type { BlueprintState, WorkflowDefinition } from "../src/types.ts";

const WORKFLOW: WorkflowDefinition = {
  id: "wf-billing",
  name: "Billing",
  nodes: [
    { id: "trigger", type: "trigger.manual", label: "Start", data: {} },
    { id: "charge", type: "core.math", label: "Charge card", data: {} },
  ],
  edges: [{ id: "e1", source: "trigger", target: "charge" }],
};

const BLUEPRINT: BlueprintState = { ...createEmptyBlueprint("acme-saas"), workflows: [WORKFLOW] };

const NOW = Date.parse("2026-12-08T12:00:00.000Z");

function run(over: Partial<RunHistoryItem> = {}): RunHistoryItem {
  return {
    runId: "run_fail",
    workflowId: "wf-billing",
    revision: 3,
    triggerType: "webhook",
    workspaceId: "ws_1",
    status: "failed",
    durationMs: 1520,
    retries: 0,
    startedAt: "2026-12-08T11:55:00.000Z",
    failedNodeId: "charge",
    stepCount: 2,
    ...over,
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function detail(r: RunHistoryItem) {
  return {
    project: "acme-saas",
    env: "preview",
    run: r,
    currentRevision: 3,
    historicalRevision: r.revision,
    isHistoricalRevision: false,
    historicalState: BLUEPRINT,
    historicalWorkflow: WORKFLOW,
    stepEvents: [
      {
        eventId: "e1",
        runId: r.runId,
        workflowId: "wf-billing",
        revision: 3,
        nodeId: "trigger",
        status: "succeeded",
        durationMs: 2,
        retries: 0,
        inputPreview: "{}",
        outputPreview: "{}",
        createdAt: r.startedAt,
      },
      {
        eventId: "e2",
        runId: r.runId,
        workflowId: "wf-billing",
        revision: 3,
        nodeId: "charge",
        status: "failed",
        durationMs: 9,
        retries: 0,
        inputPreview: "{}",
        outputPreview: "{}",
        errorStack: "boom",
        createdAt: r.startedAt,
      },
    ],
  };
}

describe("runRows", () => {
  it("says the status in a word, names the failed step, and lists the run's facts and age", () => {
    const rows = runRows(
      [
        run(),
        run({ runId: "run_ok", status: "succeeded", failedNodeId: null, triggerType: "test", stepCount: 2, durationMs: 40, resolvedByRunId: null }),
        run({ runId: "run_retry", retryOfRunId: "run_fail", resolvedByRunId: "run_x", status: "running" }),
      ],
      WORKFLOW,
      NOW,
    );
    expect(rows[0]).toMatchObject({
      id: "run_fail",
      title: "Failed at Charge card",
      secondary: "run_fail · r3 · Webhook · 1.5 s",
      status: { status: "danger", word: "Failed" },
      meta: "5 min ago",
    });
    expect(rows[0]?.tags).toBeUndefined();
    expect(rows[1]).toMatchObject({
      title: "2 steps",
      secondary: "run_ok · r3 · Test run · 40 ms",
      status: { status: "ok", word: "Succeeded" },
      tags: [{ status: "neutral", word: "Test run" }],
    });
    expect(rows[2]).toMatchObject({ title: "Still running", status: { status: "info", word: "Running" } });
    expect(rows[2]?.tags?.map((t) => t.word)).toEqual(["Retry", "Resolved by retry"]);
  });

  it("asks the server with the filters, a time window as a start time", () => {
    expect(runsRequest({ workflowId: "wf-billing", env: "production", status: "failed", trigger: "", since: "1h" }, NOW)).toEqual({
      env: "production",
      workflowId: "wf-billing",
      status: "failed",
      from: "2026-12-08T11:00:00.000Z",
    });
  });
});

describe("the replayed run is URL state", () => {
  let navigations: Array<{ href: string; replace: boolean }> = [];
  let unregister: () => void = () => {};
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useStudioStore.getState().resetStore({
      activeProjectId: "acme-saas",
      projects: [{ project: "acme-saas", orgId: "org_a", revision: 3, semanticHash: "h", updatedAt: "2026-12-04T00:00:00.000Z" }],
      projectState: structuredClone(BLUEPRINT),
      currentRevision: 3,
      activeNav: "workflows",
      activeWorkflowId: "wf-billing",
    });
    navigations = [];
    unregister = registerStudioNavigator((href, { replace }) => navigations.push({ href, replace: Boolean(replace) }));
  });

  afterEach(() => {
    unregister();
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("loads the run the URL names, selects its failed step and corrects the path with a replace", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => (url.includes("/runs/run_fail") ? json(detail(run())) : json({ runs: [] })));
    useStudioStore.getState().applyRoute({ nav: "workflows", project: "acme-saas", selection: null, search: { run: "run_fail" } });
    await waitFor(() => expect(useStudioStore.getState().activeReplayRun?.run.runId).toBe("run_fail"));
    const state = useStudioStore.getState();
    expect(state.selection).toEqual({ kind: "node", id: "charge", workflowId: "wf-billing" });
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows/wf-billing?step=charge&run=run_fail", replace: true });
    // Mirroring the same URL again loads nothing more.
    const calls = vi.mocked(globalThis.fetch).mock.calls.length;
    useStudioStore
      .getState()
      .applyRoute({ nav: "workflows", project: "acme-saas", selection: { kind: "node", id: "charge", workflowId: "wf-billing" }, search: { run: "run_fail" } });
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(calls);
  });

  it("keeps the URL's step on a reload", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => json(detail(run())));
    useStudioStore.getState().applyRoute({
      nav: "workflows",
      project: "acme-saas",
      selection: { kind: "node", id: "trigger", workflowId: "wf-billing" },
      search: { run: "run_fail" },
    });
    await waitFor(() => expect(useStudioStore.getState().activeReplayRun).not.toBeNull());
    expect(useStudioStore.getState().selection).toEqual({ kind: "node", id: "trigger", workflowId: "wf-billing" });
  });

  it("never makes up a run: a run that can't load shows why, in words, with Exit", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => json({ error: { code: "RUN_NOT_FOUND", message: "Run run_gone not found" } }, 404));
    useStudioStore.getState().applyRoute({ nav: "workflows", project: "acme-saas", selection: null, search: { run: "run_gone" } });
    await waitFor(() => expect(useStudioStore.getState().replayProblem).not.toBeNull());
    expect(useStudioStore.getState().activeReplayRun).toBeNull();
    expect(useStudioStore.getState().replayProblem).toMatchObject({ runId: "run_gone", code: "RUN_NOT_FOUND" });
    render(<ReplayBanner />);
    const problem = screen.getByTestId("run-replay-problem");
    expect(problem.textContent).toContain("That run no longer exists.");
    expect(problem.textContent).not.toMatch(/^RUN_NOT_FOUND$/m);
    act(() => screen.getByTestId("exit-run-replay-button").click());
    expect(useStudioStore.getState().replayProblem).toBeNull();
    expect(useStudioStore.getState().view.replayRun).toBe("");
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows", replace: false });
  });

  it("Exit pushes the URL without the run; leaving the page or switching projects ends the replay", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => json(detail(run())));
    await useStudioStore.getState().startRunReplay("run_fail");
    expect(navigations[0]).toEqual({ href: "/p/acme-saas/workflows?run=run_fail", replace: false });
    expect(useStudioStore.getState().activeReplayRun?.run.runId).toBe("run_fail");
    useStudioStore.getState().exitRunReplay();
    expect(useStudioStore.getState().activeReplayRun).toBeNull();
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows/wf-billing?step=charge", replace: false });

    await useStudioStore.getState().startRunReplay("run_fail");
    useStudioStore.getState().applyRoute({ nav: "history", project: "acme-saas", selection: null, search: {} });
    expect(useStudioStore.getState().activeReplayRun).toBeNull();
    expect(useStudioStore.getState().view.replayRun).toBe("");

    useStudioStore
      .getState()
      .applyRoute({ nav: "workflows", project: "acme-saas", selection: null, search: { run: "run_fail", drawer: "runs", runStatus: "failed" } });
    await waitFor(() => expect(useStudioStore.getState().activeReplayRun).not.toBeNull());
    useStudioStore.getState().applyRoute({ nav: "workflows", project: "beta-app", selection: null, search: {} });
    const after = useStudioStore.getState();
    expect(after.activeReplayRun).toBeNull();
    expect(after.runHistoryDrawerOpen).toBe(false);
    expect(after.view).toMatchObject({ replayRun: "", runsStatus: "" });
  });

  it("an answer for a run the URL no longer names is dropped", async () => {
    let answer: (r: Response) => void = () => {};
    globalThis.fetch = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));
    const pending = useStudioStore.getState().startRunReplay("run_fail");
    useStudioStore.getState().exitRunReplay();
    answer(json(detail(run())));
    await pending;
    expect(useStudioStore.getState().activeReplayRun).toBeNull();
  });

  it("Open in Monitor leaves the replay for the logs drawer, filtered to the run (a push)", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => json(detail(run())));
    await useStudioStore.getState().startRunReplay("run_fail");
    useStudioStore.getState().openRunInMonitor({ runId: "run_fail", workflowId: "wf-billing" });
    const state = useStudioStore.getState();
    expect(state.activeReplayRun).toBeNull();
    expect(navigations.at(-1)).toEqual({
      href: "/p/acme-saas/workflows/wf-billing?step=charge&drawer=logs&logWf=wf-billing&logRunId=run_fail",
      replace: false,
    });
  });

  it("the drawer lists the workflow's runs; picking one replays it (a push)", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => (url.includes("/runs/run_fail") ? json(detail(run())) : json({ runs: [run()] })));
    useStudioStore.getState().setWorkflowDrawer("runs");
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows?drawer=runs", replace: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RunsDrawer workflow={WORKFLOW} onTest={() => {}} testDisabledReason={null} />
      </QueryClientProvider>,
    );
    const option = await screen.findByRole("option", { name: /run_fail/ });
    expect(vi.mocked(globalThis.fetch).mock.calls[0]?.[0]).toContain("/api/projects/acme-saas/runs?env=preview&workflowId=wf-billing");
    act(() => option.click());
    await waitFor(() => expect(useStudioStore.getState().activeReplayRun?.run.runId).toBe("run_fail"));
    expect(navigations.some((n) => n.href === "/p/acme-saas/workflows?drawer=runs&run=run_fail" && !n.replace)).toBe(true);
    expect(
      within(screen.getByTestId("runs-drawer"))
        .getByRole("option", { name: /run_fail/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("the drawer says why the runs didn't load, with Try again", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => json({ error: { code: "FORBIDDEN_ROLE", message: "no" } }, 403));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RunsDrawer workflow={WORKFLOW} onTest={() => {}} testDisabledReason={null} />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByTestId("runs-drawer").textContent).toContain(errorCopy("FORBIDDEN_ROLE").sentence);
  });
});

describe("invalidateRunsOnFrame", () => {
  it("marks the runs stale for a new run and for a run that ends, not for each step", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    invalidateRunsOnFrame(client, "p-frames", { runId: "r1", runStatus: "running" });
    invalidateRunsOnFrame(client, "p-frames", { runId: "r1", runStatus: "running" });
    invalidateRunsOnFrame(client, "p-frames", { runId: "r1", runStatus: "failed" });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0]?.[0]).toEqual({ queryKey: runsKey("p-frames") });
  });
});

describe("the drawer's empty states and the banner's Rerun", () => {
  const originalFetch = globalThis.fetch;
  let navigations: Array<{ href: string; replace: boolean }> = [];
  let unregister: () => void = () => {};

  function signIn(role: "owner" | "viewer") {
    useStudioStore.getState().resetStore({
      user: { id: "u_1", email: "a@example.com", name: "A" },
      orgs: [{ id: "org_a", slug: "a", name: "A", role }],
      activeOrgId: "org_a",
      activeProjectId: "acme-saas",
      projectState: structuredClone(BLUEPRINT),
      currentRevision: 3,
      activeNav: "workflows",
      activeWorkflowId: "wf-billing",
    });
  }

  beforeEach(() => {
    navigations = [];
    unregister = registerStudioNavigator((href, { replace }) => navigations.push({ href, replace: Boolean(replace) }));
  });

  afterEach(() => {
    unregister();
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function renderDrawer(onTest: () => void, testDisabledReason: string | null = null) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RunsDrawer workflow={WORKFLOW} onTest={onTest} testDisabledReason={testDisabledReason} />
      </QueryClientProvider>,
    );
  }

  it("with no runs, teaches and offers Test; with filters, offers to show all runs (a replace)", async () => {
    signIn("owner");
    globalThis.fetch = vi.fn().mockImplementation(async () => json({ runs: [] }));
    const onTest = vi.fn();
    renderDrawer(onTest);
    await screen.findByText("No runs yet");
    act(() => screen.getByRole("button", { name: "Test the workflow" }).click());
    expect(onTest).toHaveBeenCalledTimes(1);
    cleanup();

    useStudioStore.getState().setWorkflowDrawer("runs");
    useStudioStore.getState().setView({ runsStatus: "failed" }, { replace: true });
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows?drawer=runs&runStatus=failed", replace: true });
    renderDrawer(onTest);
    await screen.findByText("No runs match");
    expect(vi.mocked(globalThis.fetch).mock.calls.at(-1)?.[0]).toContain("status=failed");
    act(() => screen.getByRole("button", { name: "Show all runs" }).click());
    expect(useStudioStore.getState().view.runsStatus).toBe("");
    expect(navigations.at(-1)).toEqual({ href: "/p/acme-saas/workflows?drawer=runs", replace: true });
  });

  it("a viewer can look at runs; the banner's Rerun is disabled with the reason, and never offered for a test run", async () => {
    signIn("viewer");
    globalThis.fetch = vi.fn().mockImplementation(async () => json(detail(run())));
    await useStudioStore.getState().startRunReplay("run_fail");
    render(<ReplayBanner />);
    const rerun = screen.getByTestId("replay-banner-rerun");
    expect(rerun.getAttribute("aria-disabled") ?? String((rerun as HTMLButtonElement).disabled)).toMatch(/true/);
    expect(screen.getByTestId("run-replay-banner").textContent).toContain("Rerun from Charge card");
    cleanup();

    signIn("owner");
    globalThis.fetch = vi.fn().mockImplementation(async () => json(detail(run({ runId: "run_test", triggerType: "test" }))));
    await useStudioStore.getState().startRunReplay("run_test");
    render(<ReplayBanner />);
    const testRerun = screen.getByTestId("replay-banner-rerun");
    expect(testRerun.getAttribute("aria-disabled") ?? String((testRerun as HTMLButtonElement).disabled)).toMatch(/true/);
    expect(document.body.textContent).toContain("A test run can't be rerun.");
  });
});
