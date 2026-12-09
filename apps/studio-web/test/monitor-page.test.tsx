// Story 11.6: the Monitor page. Six health cards for the environment in the URL over the window in the URL, from the
// environment health API; the window switch and the tabs write the URL; a partial callout when Cloudflare's analytics
// are not in the numbers; a teaching empty state for an environment that runs nothing, the sandbox's pointer to Preview,
// and the loading and error states.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_VIEW, correctMonitorSearch, hrefForState, monitorSearchSchema, registerStudioNavigator, viewFromSearch } from "../src/navigation.ts";
import type { StudioView } from "../src/navigation.ts";
import { MonitorPage } from "../src/pages/monitor/index.tsx";
import { OPEN_DEPLOY_EVENT } from "../src/shell/open-deploy.ts";
import type { OpenDeployDetail } from "../src/shell/open-deploy.ts";
import { useStudioStore } from "../src/store.ts";

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

const env = (envName: "preview" | "production", deployedRev: number | null) => ({
  projectId: "acme-saas",
  orgId: "org_1",
  envName,
  target: { type: "byoc", accountId: "acct", tokenRef: "tok", envName },
  accountName: "Acme",
  deployedRev,
  currentRev: 9,
  buildHash: null,
  codeHash: null,
  graphHash: null,
  deployedAt: deployedRev === null ? null : iso(5),
  deployments: [],
  status: "active",
  updatedAt: iso(5),
});

const summary = (window: "24h" | "7d", requests: number, source: "d1-sovereign" | "cloudflare-graphql+d1") => ({
  ok: true,
  env: "preview",
  window,
  generatedAt: iso(0),
  requestCount: requests,
  requestsPerMinute: 1.5,
  error4xxCount: 1,
  error5xxCount: 3,
  errorRatePercent: 1.5,
  latencyP50Ms: 22,
  latencyP95Ms: 140.25,
  latencyP99Ms: 310,
  d1: { queryCount: 1200, p50Ms: 3, p95Ms: 9.5, errorCount: 1 },
  workflows: { totalRuns: 40, succeededRuns: 38, failedRuns: 2, successRatePercent: 95, topFailingWorkflows: [] },
  queues: [{ queueName: "px-outbound-queue", depth: 18, dlqCount: 2, updatedAt: iso(1) }],
  perBrick: [],
  series: [],
  analyticsReconciliation: { source },
});

type Answer = { status: number; body: unknown };
let answers: Record<string, Answer> = {};
let requested: string[] = [];
let runQueries: Array<Record<string, string>> = [];
const fetchBefore = globalThis.fetch;

function answer(path: string, body: unknown, status = 200) {
  answers[path] = { status, body };
}

function defaultAnswers() {
  answers = {};
  answer("/api/projects/acme-saas/environments", {
    project: "acme-saas",
    orgId: "org_1",
    activeToken: null,
    environments: [env("production", null), env("preview", 9)],
    sandbox: null,
  });
  answer("/api/projects/acme-saas/environments/preview/health?window=24h", summary("24h", 200, "cloudflare-graphql+d1"));
  answer("/api/projects/acme-saas/environments/preview/health?window=7d", summary("7d", 12480, "cloudflare-graphql+d1"));
}

function signIn(role: "owner" | "viewer", view: Partial<StudioView> = {}) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "asha@example.com", name: "Asha" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    projects: [{ project: "acme-saas", orgId: "org_1", revision: 9, semanticHash: "h", updatedAt: iso(0) }],
    activeProjectId: "acme-saas",
    currentRevision: 9,
    activeNav: "monitor",
    view: { ...DEFAULT_VIEW, ...view },
    projectState: {
      schemaVersion: 2,
      project: "acme-saas",
      identity: "stub",
      bricks: [],
      entities: [],
      secretRefs: [],
      workflows: [
        { id: "wf-billing", name: "Billing", nodes: [], edges: [] },
        { id: "wf-email", name: "Welcome email", nodes: [], edges: [] },
      ],
    } as never,
  });
}

/** The page inside a router, as the tabs' links need one (the store's navigations go through the registered bridge). */
async function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <MonitorPage />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/p/acme-saas/monitor"] }) });
  render(<RouterProvider router={router as never} />);
  await screen.findByTestId("view-monitor");
  return router;
}

let navigations: string[] = [];
let unregister: () => void = () => {};

beforeEach(() => {
  defaultAnswers();
  requested = [];
  runQueries = [];
  navigations = [];
  unregister = registerStudioNavigator((href) => navigations.push(href));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://studio.test");
    url.searchParams.delete("orgId");
    const key = url.pathname.endsWith("/health") ? `${url.pathname}?${url.searchParams.toString()}` : url.pathname;
    requested.push(key);
    if (url.pathname.endsWith("/runs")) runQueries.push(Object.fromEntries(url.searchParams));
    // AD-7: the health read passes react-query's abort signal.
    if (url.pathname.endsWith("/health")) expect(init?.signal).toBeInstanceOf(AbortSignal);
    const hit = answers[key];
    if (!hit) return new Promise<Response>(() => {});
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

afterEach(() => {
  unregister();
  cleanup();
  globalThis.fetch = fetchBefore;
});

const view = () => screen.getByTestId("view-monitor");
const value = (id: string) => screen.getByTestId(`monitor-card-value-${id}`).textContent;

describe("Monitor search (story 11.6)", () => {
  it("omits the defaults and drops unknown values", () => {
    expect(monitorSearchSchema.parse({ window: "7d", tab: "failing", env: "production" })).toEqual({ window: "7d", tab: "failing", env: "production" });
    expect(monitorSearchSchema.parse({ window: "24h", tab: "runs" })).toEqual({});
    expect(monitorSearchSchema.parse({ window: "30d", tab: "metrics", drawer: "logs" })).toEqual({});
  });

  it("mirrors the window and the tab into the view, and writes them back only when they differ from the default", () => {
    const viewed = viewFromSearch("monitor", { window: "7d", tab: "logs", env: "production" }, DEFAULT_VIEW);
    expect(viewed).toMatchObject({ monitorWindow: "7d", monitorTab: "logs", environment: "production" });
    const state = {
      activeOrgId: "org_1",
      orgs: [],
      activeProjectId: "acme-saas",
      activeNav: "monitor" as const,
      selection: null,
      activeWorkflowId: null,
      runHistoryDrawerOpen: false,
      activeProposalId: null,
      requestedProposalId: null,
    };
    expect(hrefForState({ ...state, view: viewed })).toBe("/p/acme-saas/monitor?window=7d&tab=logs&env=production");
    expect(hrefForState({ ...state, view: DEFAULT_VIEW })).toBe("/p/acme-saas/monitor");
    // another page's search does not set Monitor's view
    expect(viewFromSearch("history", { tab: "logs" }, DEFAULT_VIEW).monitorTab).toBe("runs");
  });
});

describe("Monitor page (story 11.6)", () => {
  it("shows skeleton cards while the environments load", async () => {
    answers = {};
    signIn("owner");
    await renderPage();
    expect(view().getAttribute("data-state")).toBe("loading");
    expect(screen.getByRole("status", { name: "Loading Requests" })).toBeDefined();
  });

  it("shows the six cards with the 7d summary's values, and no partial callout when Cloudflare's analytics are in", async () => {
    signIn("owner", { monitorWindow: "7d" });
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("ready"));
    expect(view().getAttribute("data-window")).toBe("7d");
    const cards = within(screen.getByTestId("monitor-cards"));
    expect(cards.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Requests",
      "Server errors5xx",
      "Response timep95",
      "Workflow failures",
      "Queues",
      "DatabaseD1",
    ]);
    expect(value("requests")).toBe("12,480");
    expect(value("errors")).toBe("3");
    expect(value("latency")).toBe("140");
    expect(value("failures")).toBe("2");
    expect(value("queues")).toBe("18");
    expect(value("database")).toBe("1,200");
    expect(screen.getByTestId("monitor-card-errors").textContent).toContain("1.5% of requests");
    expect(screen.getByTestId("monitor-card-failures").textContent).toContain("of 40 runs");
    expect(screen.getByTestId("monitor-card-queues").textContent).toContain("Failed messages");
    expect(screen.queryByTestId("monitor-partial")).toBeNull();
    expect(requested).toContain("/api/projects/acme-saas/environments/preview/health?window=7d");
    expect(screen.getByTestId("monitor-window-7d").getAttribute("aria-pressed")).toBe("true");
  });

  it("switches the window: the URL follows, 24 hours by omission, and the cards read the 24h summary", async () => {
    signIn("owner", { monitorWindow: "7d" });
    await renderPage();
    await waitFor(() => expect(value("requests")).toBe("12,480"));
    fireEvent.click(screen.getByTestId("monitor-window-24h"));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor");
    await waitFor(() => expect(value("requests")).toBe("200"));
    fireEvent.click(screen.getByTestId("monitor-window-7d"));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor?window=7d");
  });

  it("shows a partial callout when Cloudflare's analytics are missing, with the cards still there", async () => {
    answer("/api/projects/acme-saas/environments/preview/health?window=24h", summary("24h", 200, "d1-sovereign"));
    signIn("owner");
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-partial").textContent).toContain("Cloudflare's analytics aren't in these numbers."));
    expect(value("requests")).toBe("200");
  });

  it("teaches what Monitor is for in an environment that runs nothing, asks for no health, and offers its deploy", async () => {
    signIn("owner", { environment: "production" });
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("not-deployed"));
    const empty = screen.getByTestId("monitor-not-deployed");
    expect(empty.textContent).toContain("Nothing runs in Production yet.");
    expect(requested.some((r) => r.includes("/production/health"))).toBe(false);
    const opened: OpenDeployDetail[] = [];
    const listener = (event: Event) => opened.push((event as CustomEvent<OpenDeployDetail>).detail);
    window.addEventListener(OPEN_DEPLOY_EVENT, listener);
    fireEvent.click(within(empty).getByRole("button", { name: "Deploy to Production" }));
    window.removeEventListener(OPEN_DEPLOY_EVENT, listener);
    expect(opened).toEqual([{ project: "acme-saas", envName: "production" }]);
  });

  it("gives a viewer the reason instead of the deploy", async () => {
    signIn("viewer", { environment: "production" });
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("not-deployed"));
    const deploy = within(screen.getByTestId("monitor-not-deployed")).getByRole("button", { name: /Deploy to Production/ });
    expect(deploy.hasAttribute("disabled") || deploy.getAttribute("aria-disabled") === "true").toBe(true);
    expect(screen.getByTestId("monitor-not-deployed").textContent).toContain("Viewers can't deploy.");
  });

  it("points the sandbox to Preview", async () => {
    signIn("owner", { environment: "sandbox" });
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("sandbox"));
    expect(requested.some((r) => r.includes("/health"))).toBe(false);
    fireEvent.click(within(screen.getByTestId("monitor-sandbox")).getByRole("button", { name: "Show Preview" }));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor");
  });

  it("says why the health didn't load, with Retry and the code under Details", async () => {
    answer("/api/projects/acme-saas/environments/preview/health?window=24h", { error: { code: "SIGNING_SECRET_NOT_CONFIGURED", message: "x" } }, 503);
    signIn("owner");
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("error"));
    const error = screen.getByTestId("monitor-error");
    expect(within(error).getByRole("button", { name: "Try again" })).toBeDefined();
    expect(error.textContent).toContain("Details");
  });

  it("shows the tabs, each its own panel, and puts the tab in the URL, Runs by omission", async () => {
    signIn("owner", { monitorTab: "logs" });
    await renderPage();
    await waitFor(() => expect(view().getAttribute("data-state")).toBe("ready"));
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Runs", "Logs", "Failing"]);
    expect(screen.getByRole("tabpanel").querySelector("[data-testid=monitor-tab-panel-logs]")).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Failing" }));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor?tab=failing");
    await waitFor(() => expect(screen.getByTestId("monitor-tab-panel-failing")).toBeDefined());
    fireEvent.click(screen.getByRole("tab", { name: "Runs" }));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor");
  });

  it("keeps the environment on the tabs' links to Workflows", async () => {
    signIn("owner", { environment: "production", monitorTab: "logs" });
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-tab-panel-logs")).toBeDefined());
    const href = within(screen.getByTestId("monitor-tab-panel-logs")).getByRole("link").getAttribute("href") ?? "";
    const url = new URL(href, "http://studio.test");
    expect(url.pathname).toBe("/p/acme-saas/workflows");
    expect(Object.fromEntries(url.searchParams)).toEqual({ env: "production", drawer: "logs" });
  });
});

const run = (runId: string, workflowId: string, status: "failed" | "succeeded", minutesAgo: number) => ({
  runId,
  workflowId,
  revision: 3,
  triggerType: "webhook",
  workspaceId: "ws_default",
  status,
  durationMs: 1200,
  retries: 0,
  startedAt: iso(minutesAgo),
});

describe("Monitor Runs and Failing tabs (story 11.7)", () => {
  it("keeps the Runs filters in the URL only on the Runs tab, and drops them on another", () => {
    expect(monitorSearchSchema.parse({ status: "failed", workflow: "wf-billing", trigger: "webhook", since: "24h", extra: "x" })).toEqual({
      status: "failed",
      workflow: "wf-billing",
      trigger: "webhook",
      since: "24h",
    });
    const onRuns = viewFromSearch("monitor", { status: "failed", workflow: "wf-billing", since: "7d" }, DEFAULT_VIEW);
    expect(onRuns).toMatchObject({ monitorRunsStatus: "failed", monitorRunsWorkflow: "wf-billing", monitorRunsSince: "7d" });
    const onFailing = viewFromSearch("monitor", { tab: "failing", status: "failed", workflow: "wf-billing" }, DEFAULT_VIEW);
    expect(onFailing).toMatchObject({ monitorRunsStatus: "", monitorRunsWorkflow: "" });
    const state = {
      activeOrgId: "org_1",
      orgs: [],
      activeProjectId: "acme-saas",
      activeNav: "monitor" as const,
      selection: null,
      activeWorkflowId: null,
      runHistoryDrawerOpen: false,
      activeProposalId: null,
      requestedProposalId: null,
    };
    expect(hrefForState({ ...state, view: onRuns })).toBe("/p/acme-saas/monitor?status=failed&workflow=wf-billing&since=7d");
    expect(hrefForState({ ...state, view: { ...onRuns, monitorTab: "failing" } })).toBe("/p/acme-saas/monitor?tab=failing");
  });

  it("corrects a filter on another tab with a replace", () => {
    const correct = (search: Record<string, unknown>) => {
      try {
        correctMonitorSearch({ location: { pathname: "/p/acme-saas/monitor", search } });
        return null;
      } catch (thrown) {
        return (thrown as { options?: { href?: string } }).options?.href ?? (thrown as { href?: string }).href ?? "redirect";
      }
    };
    expect(correct({ tab: "logs", status: "failed", workflow: "wf-billing" })).toBe("/p/acme-saas/monitor?tab=logs");
    expect(correct({ status: "failed", workflow: "wf-billing" })).toBeNull();
  });

  it("lists the environment's runs in a table, filters through the URL, and links each run to its replay", async () => {
    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "preview",
      runs: [run("run_1", "wf-billing", "failed", 5), run("run_2", "wf-email", "succeeded", 90)],
      nextCursor: null,
      hasMore: false,
    });
    signIn("owner");
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("ready"));
    const table = within(screen.getByTestId("monitor-runs"));
    const rows = table.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Failed");
    expect(rows[0]!.textContent).toContain("Billing");
    expect(rows[0]!.textContent).toContain("Webhook");
    expect(rows[0]!.textContent).toContain("5 min ago");
    expect(rows[1]!.textContent).toContain("Welcome email");
    expect(screen.getByTestId("monitor-run-link-run_1").getAttribute("href")).toBe("/p/acme-saas/workflows/wf-billing?run=run_1");
    // every workflow's runs, unfiltered
    expect(runQueries[0]).toEqual({ env: "preview" });

    useStudioStore.getState().setView({ monitorRunsStatus: "failed", monitorRunsWorkflow: "wf-billing" }, { replace: true });
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor?status=failed&workflow=wf-billing");
    await waitFor(() => expect(runQueries.at(-1)).toEqual({ env: "preview", workflowId: "wf-billing", status: "failed" }));
  });

  it("carries production onto the replay link", async () => {
    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "production",
      runs: [run("run_p", "wf-billing", "failed", 5)],
      nextCursor: null,
      hasMore: false,
    });
    signIn("owner", { environment: "production" });
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-run-link-run_p")).toBeDefined());
    expect(screen.getByTestId("monitor-run-link-run_p").getAttribute("href")).toBe("/p/acme-saas/workflows/wf-billing?env=production&run=run_p");
    expect(runQueries[0]).toEqual({ env: "production" });
  });

  it("teaches what Runs shows when there are none, and offers Show all runs when a filter hides them", async () => {
    answer("/api/projects/acme-saas/runs", { project: "acme-saas", env: "preview", runs: [], nextCursor: null, hasMore: false });
    signIn("owner", { monitorRunsStatus: "failed" });
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("empty"));
    fireEvent.click(within(screen.getByTestId("monitor-runs")).getByRole("button", { name: "Show all runs" }));
    expect(navigations.at(-1)).toBe("/p/acme-saas/monitor");
  });

  it("lists the failing workflows with their counts and the failed runs, each linking to Runs filtered to the workflow", async () => {
    const failing = summary("24h", 200, "cloudflare-graphql+d1");
    failing.workflows.topFailingWorkflows = [{ workflowId: "wf-billing", failedCount: 2, lastFailedRunId: "run_1" }] as never;
    answer("/api/projects/acme-saas/environments/preview/health?window=24h", failing);
    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "preview",
      runs: [run("run_1", "wf-billing", "failed", 5), run("run_0", "wf-billing", "failed", 50)],
      nextCursor: null,
      hasMore: false,
    });
    signIn("owner", { monitorTab: "failing" });
    await renderPage();
    const workflowsTable = await screen.findByTestId("monitor-failing-workflows");
    await waitFor(() => expect(within(workflowsTable).getAllByRole("row")).toHaveLength(2));
    const row = within(workflowsTable).getAllByRole("row")[1]!;
    expect(row.textContent).toContain("Billing");
    expect(row.textContent).toContain("2");
    expect(screen.getByTestId("monitor-failing-workflow-wf-billing").getAttribute("href")).toBe(
      "/p/acme-saas/monitor?status=failed&workflow=wf-billing&since=24h",
    );
    // the failed runs over the window
    await waitFor(() => expect(runQueries.some((q) => q.status === "failed" && typeof q.from === "string" && q.workflowId === undefined)).toBe(true));
    const runsTable = screen.getByTestId("monitor-failing-runs");
    await waitFor(() => expect(within(runsTable).getAllByRole("row")).toHaveLength(3));
  });

  it("says the runs are the latest ones when the server holds more, on Runs and on Failing", async () => {
    const many = Array.from({ length: 50 }, (_, i) => run(`run_m${i}`, "wf-billing", "failed", i + 1));
    answer("/api/projects/acme-saas/runs", { project: "acme-saas", env: "preview", runs: many, nextCursor: "c1", hasMore: true });
    signIn("owner");
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("ready"));
    expect(screen.getByTestId("monitor-runs-latest").textContent).toBe("Showing the latest 50 runs.");
    expect(screen.getByTestId("monitor-runs").textContent).toContain("50+ rows");
    expect(screen.getByTestId("monitor-runs-project-wide").textContent).toBe("Runs from Preview and Production, until runs are kept per environment.");

    useStudioStore.getState().setView({ monitorTab: "failing" });
    await waitFor(() => expect(screen.getByTestId("monitor-failing-runs-latest").textContent).toBe("Showing the latest 50 runs."));
    expect(screen.getByTestId("monitor-failing-workflows").textContent).toContain("The 5 workflows with the most failed runs, last 24 hours.");
    expect(screen.getByTestId("monitor-failing-project-wide")).toBeDefined();
  });

  it("says nothing of more runs when the server holds no more", async () => {
    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "preview",
      runs: [run("run_1", "wf-billing", "failed", 5)],
      nextCursor: null,
      hasMore: false,
    });
    signIn("owner");
    await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("ready"));
    expect(screen.queryByTestId("monitor-runs-latest")).toBeNull();
    expect(screen.getByTestId("monitor-runs").textContent).toContain("1 row");
  });

  it("says why the runs didn't load, with Retry, and opens a run's replay from its row", async () => {
    answer("/api/projects/acme-saas/runs", { error: { code: "INTERNAL", message: "x" } }, 500);
    signIn("owner");
    const router = await renderPage();
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("error"));
    expect(within(screen.getByTestId("monitor-runs")).getByRole("button", { name: "Try again" })).toBeDefined();

    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "preview",
      runs: [run("run_9", "wf-email", "succeeded", 3)],
      nextCursor: null,
      hasMore: false,
    });
    fireEvent.click(within(screen.getByTestId("monitor-runs")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByTestId("monitor-runs").getAttribute("data-state")).toBe("ready"));
    fireEvent.click(within(screen.getByTestId("monitor-runs")).getAllByRole("row")[1]!.querySelector("td")!);
    await waitFor(() => expect(router.state.location.href).toBe("/p/acme-saas/workflows/wf-email?run=run_9"));
  });

  it("says why the failing workflows didn't load, and still lists the failed runs", async () => {
    answer("/api/projects/acme-saas/environments/preview/health?window=24h", { error: { code: "INTERNAL", message: "x" } }, 500);
    answer("/api/projects/acme-saas/runs", {
      project: "acme-saas",
      env: "preview",
      runs: [run("run_1", "wf-billing", "failed", 5)],
      nextCursor: null,
      hasMore: false,
    });
    signIn("owner", { monitorTab: "failing" });
    await renderPage();
    const workflowsSection = await screen.findByTestId("monitor-failing-workflows");
    await waitFor(() => expect(within(workflowsSection).getByRole("button", { name: "Try again" })).toBeDefined());
    expect(screen.queryByTestId("monitor-failing-no-health")).toBeNull();
    await waitFor(() => expect(within(screen.getByTestId("monitor-failing-runs")).getAllByRole("row")).toHaveLength(2));
  });

  it("says where failing workflows come from when the environment runs nothing", async () => {
    answer("/api/projects/acme-saas/runs", { project: "acme-saas", env: "production", runs: [], nextCursor: null, hasMore: false });
    signIn("owner", { environment: "production", monitorTab: "failing" });
    await renderPage();
    expect((await screen.findByTestId("monitor-failing-no-health")).textContent).toContain("deployed environment's health");
  });

  it("says runs cover Preview and Production on the sandbox", async () => {
    signIn("owner", { environment: "sandbox" });
    await renderPage();
    expect(screen.getByTestId("monitor-tab-panel-runs").textContent).toContain("Runs are listed for Preview and Production.");
    expect(requested.some((r) => r.endsWith("/runs"))).toBe(false);
  });
});
