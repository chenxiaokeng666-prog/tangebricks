// Story 8.11: Try your app. The sandbox deploy's real steps (8.10's frames and lastDeploy) on Overview, resumed on return,
// ending with the app's data address and a copyable sample request that Send request runs; a failure says what, why and
// a fix; only measured times are stated.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxLastDeployPayload } from "../src/api.ts";
import { applySandboxDeployFrame, invalidateSandboxOnFrame, nextLastDeploy, sandboxKey } from "../src/data/sandbox.ts";
import { OverviewPage } from "../src/pages/overview/index.tsx";
import { deployState } from "../src/pages/overview/state.ts";
import { STOPPED_AFTER_MS, failureCopy, measured, stepCopy, tryLine, tryView } from "../src/pages/overview/try-state.ts";
import { useStudioStore } from "../src/store.ts";
import type { BlueprintState, StudioOrgRole } from "../src/types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms).toISOString();

const frame = (event: string, fields: Record<string, unknown> = {}, deployId = "sbxdep_0002") => ({
  type: "deploy",
  project: "acme",
  event,
  deployId,
  envName: "preview",
  targetType: "platform-sandbox",
  ...fields,
});
const started = (deployId?: string) => frame("deploy_started", { startedAt: at(0) }, deployId);
const stepStarted = (stepOrder: number, stepName: string, startMs: number, resourceName = "") =>
  frame("step_started", {
    stepOrder,
    stepName,
    startedAt: at(startMs),
    step: { stepOrder, stepName, resourceKind: "d1", resourceName, startedAt: at(startMs) },
  });
const stepDone = (stepOrder: number, stepName: string, startMs: number, endMs: number, status = "succeeded") =>
  frame("step", {
    stepOrder,
    stepName,
    startedAt: at(startMs),
    finishedAt: at(endMs),
    durationMs: endMs - startMs,
    step: {
      stepOrder,
      stepName,
      resourceKind: "d1",
      resourceName: "",
      action: "create",
      status,
      summary: "done",
      startedAt: at(startMs),
      finishedAt: at(endMs),
      durationMs: endMs - startMs,
    },
  });
const finished = (durationMs: number) => frame("deploy_finished", { startedAt: at(0), finishedAt: at(durationMs), durationMs, stepCount: 2 });

function replay(frames: Array<Record<string, unknown>>, from: SandboxLastDeployPayload | null = null): SandboxLastDeployPayload | null {
  return frames.reduce<SandboxLastDeployPayload | null>((current, f) => nextLastDeploy(current, f) ?? current, from);
}

describe("the sandbox entry follows a deploy's frames", () => {
  it("builds the latest deploy from its frames, in order, with the measured times", () => {
    const deploy = replay([
      started(),
      stepStarted(1, "build", 0),
      stepDone(1, "build", 0, 213),
      stepStarted(2, "d1_database", 213),
      stepDone(2, "d1_database", 213, 213),
      finished(2396),
    ]);
    expect(deploy).toMatchObject({ deployId: "sbxdep_0002", status: "succeeded", durationMs: 2396 });
    expect(deploy?.steps.map((s) => [s.stepOrder, s.stepName, s.status, s.durationMs])).toEqual([
      [1, "build", "succeeded", 213],
      [2, "d1_database", "succeeded", 0],
    ]);
  });

  it("marks the failed step and keeps the failure's code; an older deploy's frame changes nothing", () => {
    const failed = replay([
      started(),
      stepStarted(1, "build", 0),
      frame("deploy_failed", { stepOrder: 1, failedAt: at(40), durationMs: 40, error: { code: "DEPLOY_FAILED" } }),
    ]);
    expect(failed).toMatchObject({ status: "failed", errorCode: "DEPLOY_FAILED", durationMs: 40 });
    expect(failed?.steps[0]?.status).toBe("failed");
    expect(nextLastDeploy(failed, started("sbxdep_0001"))).toBeNull();
    // A newer deploy replaces the record.
    expect(nextLastDeploy(failed, started("sbxdep_0003"))).toMatchObject({ deployId: "sbxdep_0003", status: "running", steps: [] });
  });

  it("patches the cached entry from the socket, ignores other frames, and does not re-read on a sandbox deploy's start", () => {
    const client = new QueryClient();
    client.setQueryData(sandboxKey("acme"), { project: "acme", orgId: "org_1", sandbox: null, lastDeploy: null });
    applySandboxDeployFrame(client, "acme", started());
    applySandboxDeployFrame(client, "acme", stepStarted(1, "build", 0));
    applySandboxDeployFrame(client, "acme", { type: "deploy", event: "step", deployId: "dep_byoc", targetType: "byoc", stepOrder: 9 });
    applySandboxDeployFrame(client, "acme", { type: "revision", revision: 4 });
    const data = client.getQueryData<{ lastDeploy: SandboxLastDeployPayload }>(sandboxKey("acme"));
    expect(data?.lastDeploy.steps.map((s) => [s.stepName, s.status])).toEqual([["build", "running"]]);
    expect(data?.lastDeploy.status).toBe("running");

    invalidateSandboxOnFrame(client, "acme", started());
    expect(client.getQueryState(sandboxKey("acme"))?.isInvalidated).toBe(false);
    invalidateSandboxOnFrame(client, "acme", finished(10));
    expect(client.getQueryState(sandboxKey("acme"))?.isInvalidated).toBe(true);
  });
});

const running = (steps: SandboxLastDeployPayload["steps"], startedAt = at(0)): SandboxLastDeployPayload => ({
  deployId: "sbxdep_0002",
  status: "running",
  startedAt,
  finishedAt: null,
  failedAt: null,
  durationMs: null,
  errorCode: null,
  steps,
});
const row = (stepOrder: number, stepName: string, status: string, startMs: number, durationMs: number | null = null) => ({
  stepOrder,
  stepName,
  resourceKind: "d1",
  resourceName: stepName === "d1_migrations" ? "0001_init.sql" : "",
  action: status === "running" ? "pending" : "create",
  status,
  summary: "",
  startedAt: at(startMs),
  finishedAt: durationMs === null ? null : at(startMs + durationMs),
  durationMs,
});

describe("the sandbox summary's revision", () => {
  it("reads studio-api's deployedRev, so a running sandbox's revision is known (it was read as unknown before)", () => {
    const state = deployState([], { status: "active", deployedRev: 3 } as never, true);
    expect(state.live).toEqual({ env: "sandbox", revision: 3 });
    expect(state.liveUnknown).toBe(false);
  });
});

describe("where Try your app stands", () => {
  it("is starting while this tab's request is open and no new deploy reported, then running with each step's time", () => {
    const older = { ...running([]), deployId: "sbxdep_0001", status: "succeeded" as const, durationMs: 2400 };
    expect(tryView(older, { pending: true, error: null, previousDeployId: "sbxdep_0001" }, T0)?.phase).toBe("starting");
    const view = tryView(
      running([row(1, "build", "succeeded", 0, 213), row(2, "d1_migrations", "running", 213)]),
      { pending: true, error: null, previousDeployId: "sbxdep_0001" },
      T0 + 1213,
    );
    expect(view?.phase).toBe("running");
    expect(view?.steps).toEqual([
      { id: "1", title: "Build your app", sentence: "Your app is built.", state: "done", elapsedMs: 213 },
      { id: "2", title: "Set up the database", sentence: "Studio applies 0001_init.sql to the database.", state: "running", elapsedMs: 1000 },
    ]);
  });

  it("is done with the measured total, failed with the failed step and its code, refused when nothing started", () => {
    const done = tryView({ ...running([row(1, "build", "skipped", 0, 80)]), status: "succeeded", durationMs: 2109 }, null, T0);
    expect(done).toMatchObject({ phase: "done", durationMs: 2109 });
    expect(done?.steps[0]?.sentence).toBe("Nothing changed since the last build, so Studio used it again.");
    expect(tryLine(done!, null)).toBe("Your app is running in the sandbox. Done in 2.1 seconds.");

    const failed = tryView(
      {
        ...running([row(1, "build", "succeeded", 0, 10), row(2, "worker_bundle", "failed", 10)]),
        status: "failed",
        failedAt: at(60),
        errorCode: "SANDBOX_QUOTA_EXCEEDED",
      },
      null,
      T0,
    );
    expect(failed).toMatchObject({ phase: "failed", failedStep: "Start your app", errorCode: "SANDBOX_QUOTA_EXCEEDED" });
    expect(failed?.steps[1]).toMatchObject({ state: "failed", sentence: "Start your app didn't finish.", elapsedMs: 50 });

    const refused = tryView(null, { pending: false, error: { code: "SANDBOX_LIVE_PAYMENTS_BLOCKED" }, previousDeployId: null }, T0);
    expect(refused).toMatchObject({ phase: "refused", steps: [], errorCode: "SANDBOX_LIVE_PAYMENTS_BLOCKED" });
  });

  it("reads a running deploy with no activity for two minutes as stopped, and shows nothing with no deploy", () => {
    const stale = running([row(1, "build", "running", 0)]);
    expect(tryView(stale, null, T0 + STOPPED_AFTER_MS - 1)?.phase).toBe("running");
    const stopped = tryView(stale, null, T0 + STOPPED_AFTER_MS + 1);
    expect(stopped?.phase).toBe("stopped");
    expect(stopped?.steps[0]?.state).toBe("failed");
    expect(tryView(null, null, T0)).toBeNull();
  });

  it("words steps it has copy for and ones it doesn't, and times only from measurements", () => {
    expect(stepCopy({ stepName: "data_schema", resourceName: "", status: "skipped", summary: "" }).sentence).toBe(
      "Your app declares no data tables, so there was nothing to add.",
    );
    expect(stepCopy({ stepName: "cron_triggers", resourceName: "", status: "succeeded", summary: "Set 2 schedules" })).toEqual({
      title: "Cron triggers",
      sentence: "Set 2 schedules",
    });
    expect(measured(0)).toBe("0 seconds");
    expect(measured(2396)).toBe("2.4 seconds");
    expect(measured(1000)).toBe("1 second");
    expect(measured(65_000)).toBe("1 minute 5 seconds");
    expect(tryLine({ phase: "starting", steps: [], durationMs: null, errorCode: null, failedStep: null }, 2396)).toBe(
      "Starting the sandbox. Your last try took 2.4 seconds.",
    );
    expect(tryLine({ phase: "starting", steps: [], durationMs: null, errorCode: null, failedStep: null }, null)).toBe("Starting the sandbox.");
  });

  it("offers Connections for live payment keys and Try again otherwise, with the code for Details", () => {
    expect(failureCopy("SANDBOX_LIVE_PAYMENTS_BLOCKED")).toMatchObject({
      fix: "connections",
      fixLabel: "Open Connections",
      details: "SANDBOX_LIVE_PAYMENTS_BLOCKED",
    });
    const generic = failureCopy("SOMETHING_NEW");
    expect(generic).toMatchObject({ fix: "retry", fixLabel: "Try again", details: "SOMETHING_NEW" });
    expect(generic.why).not.toContain("SOMETHING_NEW");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The page.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const blueprint = {
  schemaVersion: 2,
  project: "acme",
  identity: "stub",
  bricks: [{ id: "credit-wallet", config: {} }],
  entities: [{ name: "usage_ledgers", fields: [] }],
  workflows: [],
  secretRefs: [],
} as unknown as BlueprintState;

interface Api {
  lastDeploy?: SandboxLastDeployPayload | null;
  sandbox?: unknown;
  environments?: unknown[];
  /** The deploy request's answer; it waits for `deployGate` first. */
  deploy?: Response;
  deployGate?: Promise<void>;
}

function mockApi(api: Api = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes("/sandbox/deploy")) {
      if (api.deployGate) await api.deployGate;
      return api.deploy ?? json({ ok: true, deployId: "sbxdep_0002", revision: 3 });
    }
    if (url.includes("/sandbox/app/data/")) return json({ ok: true, table: "ent_usage_ledgers", rows: [] });
    if (url.includes("/environments")) return json({ environments: api.environments ?? [], sandbox: api.sandbox ?? null });
    if (url.includes("/sandbox")) return json({ sandbox: api.sandbox ?? null, lastDeploy: api.lastDeploy ?? null });
    if (url.includes("/proposals")) return json({ proposals: [] });
    if (url.includes("/approvals")) return json({ approvals: [] });
    if (url.includes("/revisions")) return json({ revisions: [], hasMore: false });
    void init;
    return json({});
  });
}

const deployCalls = (spy: ReturnType<typeof mockApi>) => spy.mock.calls.filter((c) => String(c[0]).includes("/sandbox/deploy")).length;

function signInAs(role: StudioOrgRole) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "a@example.com", name: "A" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme",
    projectState: blueprint,
    currentRevision: 3,
    readiness: { ready: true, needs: [] },
  });
}

function renderPage(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <OverviewPage project="acme" />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/p/acme/overview"] }) });
  const view = render(<RouterProvider router={router as never} />);
  return { client, router, view };
}

const section = () => screen.getByTestId("overview-try");
const phaseOf = () => screen.queryByTestId("overview-try")?.getAttribute("data-phase") ?? null;
const nextActionOf = () => screen.getByTestId("overview-status").getAttribute("data-next-action");

describe("Try your app on Overview", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  });

  it("starts the sandbox deploy in place, shows each step as its frames arrive, and ends with a sample request that Send request runs", async () => {
    signInAs("owner");
    let open!: () => void;
    const spy = mockApi({ deployGate: new Promise<void>((resolve) => (open = resolve)) });
    const { client } = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    expect(screen.queryByTestId("overview-try")).toBeNull();

    fireEvent.click(screen.getByTestId("overview-next-action"));
    await waitFor(() => expect(phaseOf()).toBe("starting"));
    expect(deployCalls(spy)).toBe(1);
    expect(within(section()).getByTestId("try-line").textContent).toBe("Starting the sandbox.");
    expect(document.activeElement?.id).toBe("overview-try-title");
    // While it runs, the action can't start a second one.
    expect(screen.getByTestId("overview-next-action").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("overview-next-action"));
    expect(deployCalls(spy)).toBe(1);

    act(() => {
      for (const f of [started(), stepStarted(1, "build", 0), stepDone(1, "build", 0, 213), stepStarted(2, "data_schema", 213)])
        applySandboxDeployFrame(client, "acme", f);
    });
    await waitFor(() => expect(phaseOf()).toBe("running"));
    const items = within(section()).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-state"))).toEqual(["done", "running"]);
    expect(items[0]?.textContent).toContain("Build your app");
    expect(items[0]?.textContent).toContain("0:00");
    expect(within(section()).getByRole("status").textContent).toContain("Now: Add your data tables.");

    act(() => {
      applySandboxDeployFrame(client, "acme", stepDone(2, "data_schema", 213, 280));
      applySandboxDeployFrame(client, "acme", finished(2396));
    });
    spy.mockClear();
    mockApi({
      lastDeploy: replay([
        started(),
        stepStarted(1, "build", 0),
        stepDone(1, "build", 0, 213),
        stepStarted(2, "data_schema", 213),
        stepDone(2, "data_schema", 213, 280),
        finished(2396),
      ]),
      sandbox: { sandboxId: "sbx-acme", status: "active", revision: 3 },
    });
    open();
    await waitFor(() => expect(phaseOf()).toBe("done"));
    expect(within(section()).getByTestId("try-line").textContent).toBe("Your app is running in the sandbox. Done in 2.4 seconds.");
    const request = section().querySelector('[data-slot="sample-request"]')?.textContent ?? "";
    expect(request).toMatch(/^GET http.*\/api\/projects\/acme\/sandbox\/app\/data\/usage_ledgers$/);
    fireEvent.click(within(section()).getByTestId("try-send-request"));
    await waitFor(() => expect(within(section()).getByTestId("try-response").getAttribute("data-status")).toBe("200"));
    expect(within(section()).getByTestId("try-response").textContent).toContain('"table": "ent_usage_ledgers"');
  });

  it("resumes a deploy that is running when the page loads (a reload), without starting another", async () => {
    signInAs("owner");
    vi.useFakeTimers({ toFake: ["Date"], now: T0 + 3000 });
    const spy = mockApi({ lastDeploy: running([row(1, "build", "succeeded", 0, 213), row(2, "d1_database", "running", 213)]) });
    renderPage();
    await waitFor(() => expect(phaseOf()).toBe("running"));
    expect(
      within(section())
        .getAllByRole("listitem")
        .map((li) => li.getAttribute("data-state")),
    ).toEqual(["done", "running"]);
    expect(within(section()).getAllByRole("listitem")[1]?.textContent).toContain("0:02");
    expect(deployCalls(spy)).toBe(0);
    expect(screen.getByTestId("overview-next-action").getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the progress when the person leaves mid-deploy and comes back (the same client, frames while away)", async () => {
    signInAs("owner");
    let open!: () => void;
    mockApi({ deployGate: new Promise<void>((resolve) => (open = resolve)) });
    const first = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    await waitFor(() => expect(phaseOf()).toBe("starting"));
    first.view.unmount();

    act(() => {
      for (const f of [started(), stepStarted(1, "build", 0), stepDone(1, "build", 0, 213), stepStarted(2, "worker_bundle", 213)])
        applySandboxDeployFrame(first.client, "acme", f);
    });
    renderPage(first.client);
    await waitFor(() => expect(phaseOf()).toBe("running"));
    expect(
      within(section())
        .getAllByRole("listitem")
        .map((li) => li.textContent?.includes("Start your app") || li.textContent?.includes("Build your app")),
    ).toEqual([true, true]);
    open();
  });

  it("shows a failed try's step: what, why, a fix that tries again, and the code under Details", async () => {
    signInAs("owner");
    const spy = mockApi({
      lastDeploy: {
        ...running([row(1, "build", "succeeded", 0, 10), row(2, "worker_bundle", "failed", 10)]),
        status: "failed",
        failedAt: at(50),
        errorCode: "SANDBOX_QUOTA_EXCEEDED",
      },
    });
    renderPage();
    await waitFor(() => expect(phaseOf()).toBe("failed"));
    const failedStep = within(section()).getAllByRole("listitem")[1]!;
    expect(failedStep.getAttribute("data-state")).toBe("failed");
    expect(failedStep.textContent).toContain("Start your app didn't finish.");
    expect(failedStep.textContent).toContain("The sandbox hit one of its free limits.");
    expect(failedStep.querySelector('[data-slot="progress-details"]')?.textContent).toContain("SANDBOX_QUOTA_EXCEEDED");
    // Only a deploy that succeeded counts as tried: Try your app stays next.
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    fireEvent.click(within(failedStep).getByRole("button", { name: /Try again/ }));
    await waitFor(() => expect(deployCalls(spy)).toBe(1));
  });

  it("says the deploy didn't start when the request is refused, with the code's fix (Connections for live payment keys)", async () => {
    signInAs("owner");
    mockApi({ deploy: json({ error: { code: "SANDBOX_LIVE_PAYMENTS_BLOCKED", message: "sk_live keys are blocked" } }, 403) });
    const { router } = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    await waitFor(() => expect(phaseOf()).toBe("refused"));
    const refused = within(section()).getByTestId("try-refused");
    expect(refused.textContent).toContain("The sandbox deploy didn't start.");
    expect(refused.textContent).toContain("The sandbox can't take real payments.");
    fireEvent.click(within(refused).getByRole("button", { name: /Open Connections/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/acme/connections"));
  });

  it("reads a running deploy with no activity for two minutes as stopped, offering Try again", async () => {
    signInAs("owner");
    vi.useFakeTimers({ toFake: ["Date"], now: T0 + STOPPED_AFTER_MS + 5000 });
    mockApi({ lastDeploy: running([row(1, "build", "running", 0)]) });
    renderPage();
    await waitFor(() => expect(phaseOf()).toBe("stopped"));
    expect(within(section()).getByTestId("try-line").textContent).toContain("Studio lost track of this try");
    expect(within(section()).getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("gives a viewer the reason instead of the action, and still shows the progress", async () => {
    signInAs("viewer");
    const spy = mockApi();
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    const action = screen.getByTestId("overview-next-action");
    expect(action.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(action);
    expect(deployCalls(spy)).toBe(0);
  });
});
