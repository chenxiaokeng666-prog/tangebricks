// Story 11.6: the Monitor page. Six health cards for the environment in the URL over the window in the URL, from the
// environment health API; the window switch and the tabs write the URL; a partial callout when Cloudflare's analytics
// are not in the numbers; a teaching empty state for an environment that runs nothing, the sandbox's pointer to Preview,
// and the loading and error states.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_VIEW, hrefForState, monitorSearchSchema, registerStudioNavigator, viewFromSearch } from "../src/navigation.ts";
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
}

let navigations: string[] = [];
let unregister: () => void = () => {};

beforeEach(() => {
  defaultAnswers();
  requested = [];
  navigations = [];
  unregister = registerStudioNavigator((href) => navigations.push(href));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://studio.test");
    url.searchParams.delete("orgId");
    const key = url.pathname.endsWith("/health") ? `${url.pathname}?${url.searchParams.toString()}` : url.pathname;
    requested.push(key);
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
