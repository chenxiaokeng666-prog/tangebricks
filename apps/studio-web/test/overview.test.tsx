import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Op } from "@tangebricks/blueprint";
import {
  ENVIRONMENTS_UPDATED_EVENT,
  environmentsKey,
  fetchEnvironments,
  invalidateEnvironmentsOnFrame,
  isDeployOutcomeFrame,
} from "../src/data/environments.ts";
import { sortIssues } from "../src/data/readiness.ts";
import { StudioShell } from "../src/components/StudioShell.tsx";
import { invalidateSandboxOnFrame, sandboxKey } from "../src/data/sandbox.ts";
import type { TimelineChange, TimelineDeploy } from "../src/data/timeline.ts";
import { OverviewPage } from "../src/pages/overview/index.tsx";
import {
  actionLabel,
  activityRow,
  activityTitle,
  changesNotLive,
  deployEnvOf,
  deployState,
  fixTarget,
  isEmptyProject,
  nextAction,
  statusSentence,
} from "../src/pages/overview/state.ts";
import type { NextAction, OverviewState } from "../src/pages/overview/state.ts";
import { OPEN_DEPLOY_EVENT, openDeploy } from "../src/shell/open-deploy.ts";
import type { OpenDeployDetail } from "../src/shell/open-deploy.ts";
import { useStudioStore } from "../src/store.ts";
import type { BlueprintState, StudioOrgRole, StudioValidationIssue } from "../src/types.ts";
import { useLiveProjectSync } from "../src/useLiveProjectSync.ts";

// Story 8.8: Overview for a project with content, its units. The next action's fixed priority over every combination,
// where the app runs (the live environment, never tried, changes not live), where a Fix jumps (AD-2), what Recent
// activity says, the data hooks' keys and the frames that refresh them (no polling), and the page rendered under a
// memory router: the sentence and its action, Needs attention, What's in your app, Recent activity (with an inline
// error), a viewer (actions disabled with the role helper's reason) and the empty project's placeholder.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------------
// The next action.

describe("nextAction (the fixed priority)", () => {
  const live = { env: "preview" as const, revision: 6 };
  const base: OverviewState = { blocking: 0, inbox: 0, latestRevision: 6, deploys: { tried: true, live } };

  // Every combination of the four conditions: the first one that holds wins.
  const flags = [false, true];
  for (const blocking of flags)
    for (const inbox of flags)
      for (const neverTried of flags)
        for (const notLive of flags) {
          const name = `blocking=${blocking} inbox=${inbox} neverTried=${neverTried} notLive=${notLive}`;
          it(name, () => {
            const state: OverviewState = {
              blocking: blocking ? 2 : 0,
              inbox: inbox ? 3 : 0,
              latestRevision: notLive ? 9 : 6,
              deploys: neverTried ? { tried: false, live: null } : { tried: true, live },
            };
            const expected: NextAction["kind"] = blocking ? "fix" : inbox ? "review" : neverTried ? "try" : notLive ? "deploy" : "all-good";
            expect(nextAction(state).kind).toBe(expected);
          });
        }

  it("counts what each action names", () => {
    expect(nextAction({ ...base, blocking: 2 })).toEqual({ kind: "fix", count: 2 });
    expect(nextAction({ ...base, inbox: 2 })).toEqual({ kind: "review", count: 2 });
    expect(nextAction({ ...base, latestRevision: 9 })).toEqual({ kind: "deploy", count: 3, live });
    expect(nextAction(base)).toEqual({ kind: "all-good", live });
  });

  it("chooses only a blocking issue or Inbox items while the deploy state is unknown", () => {
    expect(nextAction({ ...base, deploys: null }).kind).toBe("unknown");
    expect(nextAction({ ...base, deploys: null, inbox: 1 }).kind).toBe("review");
    expect(nextAction({ ...base, deploys: null, blocking: 1 }).kind).toBe("fix");
  });

  it("counts every revision as not live when tried but nothing runs now (an expired sandbox)", () => {
    expect(nextAction({ ...base, latestRevision: 4, deploys: { tried: true, live: null } })).toEqual({ kind: "deploy", count: 4, live: null });
    expect(changesNotLive(9, live)).toBe(3);
    expect(changesNotLive(4, null)).toBe(4);
  });

  it("says it in plain words, with a verb-first label and counts", () => {
    expect(statusSentence({ kind: "fix", count: 1 }, "The Billing brick needs a Stripe key.")).toBe(
      "The Billing brick needs a Stripe key. Fix it before you deploy.",
    );
    expect(statusSentence({ kind: "fix", count: 3 }, "A brick is missing.")).toBe("A brick is missing. 2 more issues need attention below.");
    expect(statusSentence({ kind: "review", count: 2 })).toBe("2 items are waiting for your review in Inbox.");
    expect(statusSentence({ kind: "review", count: 1 })).toBe("1 item is waiting for your review in Inbox.");
    expect(statusSentence({ kind: "try" })).toMatch(/hasn't run anywhere yet/);
    expect(statusSentence({ kind: "deploy", count: 3, live })).toBe("3 changes are not live yet. Preview runs revision 6.");
    expect(statusSentence({ kind: "all-good", live: { env: "production", revision: 9 } })).toBe("Everything is live. Production runs revision 9, your latest.");
    expect(actionLabel({ kind: "fix", count: 1 })).toBe("Fix it");
    expect(actionLabel({ kind: "review", count: 2 })).toBe("Review 2 items");
    expect(actionLabel({ kind: "try" })).toBe("Try your app");
    expect(actionLabel({ kind: "deploy", count: 1, live })).toBe("Deploy 1 change");
    expect(actionLabel({ kind: "all-good", live })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Where the app runs.

describe("deployState", () => {
  const env = (envName: "preview" | "production", deployedRev: number | null) => ({ envName, deployedRev });
  const sandbox = (status: "active" | "expired" | "promoted", revision: number) => ({ status, revision });

  it("treats production as live when it runs something, else preview, else a running sandbox", () => {
    expect(deployState([env("preview", 4), env("production", 2)], sandbox("active", 5), true).live).toEqual({ env: "production", revision: 2 });
    expect(deployState([env("preview", 4), env("production", null)], sandbox("active", 5), true).live).toEqual({ env: "preview", revision: 4 });
    expect(deployState([], sandbox("active", 5), true).live).toEqual({ env: "sandbox", revision: 5 });
    expect(deployState([], sandbox("expired", 5), true).live).toBeNull();
  });

  it("is never tried only with no sandbox deploy recorded and nothing running anywhere", () => {
    expect(deployState([], null, false).tried).toBe(false);
    expect(deployState([env("preview", null), env("production", null)], null, false).tried).toBe(false);
    expect(deployState([], null, true).tried).toBe(true);
    expect(deployState([env("production", 3)], null, false).tried).toBe(true);
  });

  it("lists the rail's stops: the environments the project has, and the sandbox once it was used", () => {
    expect(deployState([env("preview", 4), env("production", null)], null, false).stops).toEqual([
      { env: "production", revision: null },
      { env: "preview", revision: 4 },
    ]);
    expect(deployState([], sandbox("expired", 5), true).stops).toEqual([{ env: "sandbox", revision: null }]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Where a Fix jumps.

describe("fixTarget (AD-2)", () => {
  const issue = (over: Partial<StudioValidationIssue>): StudioValidationIssue => ({
    id: "i",
    code: "X",
    severity: "error",
    category: "brick",
    message: "",
    nav: "bricks",
    selection: null,
    ...over,
  });

  it("opens the brick, the data table, or the workflow with its step", () => {
    expect(fixTarget(issue({ brickId: "billing", selection: { kind: "brick", id: "billing" } }), "acme")).toEqual({
      to: "/p/$project/bricks/$brickId",
      params: { project: "acme", brickId: "billing" },
      search: {},
    });
    expect(fixTarget(issue({ nav: "data", entityName: "invoices" }), "acme")).toMatchObject({ to: "/p/$project/data/$table", params: { table: "invoices" } });
    expect(fixTarget(issue({ nav: "workflows", workflowId: "wf-1", nodeId: "n-2" }), "acme")).toEqual({
      to: "/p/$project/workflows/$workflowId",
      params: { project: "acme", workflowId: "wf-1" },
      search: { step: "n-2" },
    });
    expect(fixTarget(issue({ nav: "workflows", selection: { kind: "node", id: "n-3", workflowId: "wf-2" } }), "acme")).toMatchObject({
      params: { workflowId: "wf-2" },
      search: { step: "n-3" },
    });
  });

  it("opens the page that holds that kind of object when the issue names none, carrying the environment", () => {
    expect(fixTarget(issue({ nav: "overview" }), "acme")).toEqual({ to: "/p/$project/bricks", params: { project: "acme" }, search: {} });
    expect(fixTarget(issue({ nav: "workflows" }), "acme", "production")).toEqual({
      to: "/p/$project/workflows",
      params: { project: "acme" },
      search: { env: "production" },
    });
  });

  it("puts errors (they block a deploy) before warnings", () => {
    const list = [issue({ id: "w", severity: "warning" }), issue({ id: "e" })];
    expect(sortIssues(list).map((i) => i.id)).toEqual(["e", "w"]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Recent activity.

describe("Recent activity rows", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const change = (over: Partial<TimelineChange> = {}): TimelineChange => ({
    kind: "change",
    id: "rev:4",
    at: "2026-12-06T11:55:00.000Z",
    actor: { type: "human", id: "usr_1" },
    authorKey: "user:usr_1",
    revision: 4,
    parentRevision: 3,
    summary: "",
    ops: [{ opId: "o", type: "add_entity", entity: { name: "invoices", fields: [] } } as unknown as Op],
    ...over,
  });
  const deploy = (over: Partial<TimelineDeploy> = {}): TimelineDeploy => ({
    kind: "deploy",
    id: "deploy:d1",
    at: "2026-12-06T09:00:00.000Z",
    actor: { type: "agent", id: "agent:tok", client: "Claude Code" },
    authorKey: "agent:Claude Code",
    deployId: "d1",
    revision: 3,
    env: "production",
    status: "succeeded",
    action: "environment.deploy",
    ...over,
  });

  it("names what a change did and what a deploy shipped where", () => {
    expect(activityTitle(change())).toMatch(/invoices/);
    expect(activityTitle(change({ summary: "Revert to revision 2" }))).toBe("Went back to revision 2");
    expect(activityTitle(deploy())).toBe("Deployed revision 3 to production");
    expect(activityTitle(deploy({ status: "failed", env: "sandbox" }))).toBe("Deploying revision 3 to the sandbox failed");
    expect(activityTitle(deploy({ action: "environment.rollback" }))).toBe("Rolled back production to revision 3");
  });

  it("says who (You or the agent's name) and when", () => {
    expect(activityRow(change(), "usr_1", now)).toMatchObject({ id: "rev:4", secondary: "You · revision 4", meta: "5 min ago" });
    expect(activityRow(deploy(), "usr_1", now)).toMatchObject({ secondary: "Claude Code · deploy", meta: "3 h ago" });
  });

  it("knows an empty project", () => {
    expect(isEmptyProject({ bricks: [], entities: [], workflows: [] })).toBe(true);
    expect(isEmptyProject({ bricks: [{}], entities: [], workflows: [] })).toBe(false);
    expect(isEmptyProject(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The data hooks (AD-7).

describe("the deploy-state hooks refresh on frames, never by polling", () => {
  it("cache one entry per project", () => {
    expect(environmentsKey("acme")).toEqual(["p", "acme", "environments"]);
    expect(sandboxKey("acme")).toEqual(["p", "acme", "sandbox"]);
  });

  it("refresh on a deploy's outcome, not on its progress steps, and once on a reconnect", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    expect(isDeployOutcomeFrame({ type: "deploy", event: "step" })).toBe(false);
    expect(isDeployOutcomeFrame({ type: "deploy", event: "step_started" })).toBe(false);
    expect(isDeployOutcomeFrame({ type: "deploy", event: "deploy_finished" })).toBe(true);
    expect(isDeployOutcomeFrame({ type: "deploy", event: "completed" })).toBe(true);
    expect(isDeployOutcomeFrame({ type: "revision" })).toBe(false);

    invalidateEnvironmentsOnFrame(client, "acme", { type: "deploy", event: "step" });
    invalidateSandboxOnFrame(client, "acme", { type: "deploy", event: "step" });
    expect(spy).not.toHaveBeenCalled();
    invalidateEnvironmentsOnFrame(client, "acme", { type: "deploy", event: "deploy_failed" });
    invalidateSandboxOnFrame(client, "acme", { type: "deploy", event: "deploy_failed" });
    expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([environmentsKey("acme"), sandboxKey("acme")]);

    // A reconnect with nothing cached yet: the first load reads the current state anyway.
    spy.mockClear();
    invalidateEnvironmentsOnFrame(client, "acme", { type: "connected" });
    expect(spy).not.toHaveBeenCalled();
    client.setQueryData(environmentsKey("acme"), []);
    invalidateEnvironmentsOnFrame(client, "acme", { type: "connected" });
    expect(spy).toHaveBeenCalledWith({ queryKey: environmentsKey("acme") }, { cancelRefetch: false });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The page.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const blueprint: BlueprintState = {
  schemaVersion: 2,
  project: "acme",
  identity: "stub",
  bricks: [{ id: "credit-wallet", config: {} }],
  entities: [{ name: "invoices", fields: [] }],
  workflows: [{ id: "wf-billing", name: "Invoice billing", nodes: [], edges: [] }],
  secretRefs: [],
} as unknown as BlueprintState;

interface Api {
  environments?: unknown;
  sandbox?: unknown;
  proposals?: unknown[];
  approvals?: unknown[];
  approvalsFails?: boolean;
  /** Holds the approvals answer until it resolves. */
  approvalsGate?: Promise<void>;
  timelineFails?: boolean;
}

function mockApi(api: Api = {}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/environments")) return json(api.environments ?? { environments: [{ envName: "preview", deployedRev: 3 }], sandbox: null });
    if (url.includes("/sandbox")) return json(api.sandbox ?? { sandbox: null, lastDeploy: { deployId: "sbxdep_1", status: "succeeded", steps: [] } });
    if (url.includes("/proposals")) return json({ proposals: api.proposals ?? [] });
    if (url.includes("/approvals")) {
      if (api.approvalsGate) await api.approvalsGate;
      if (api.approvalsFails) return json({ error: { code: "INTERNAL_ERROR", message: "boom" } }, 500);
      return json({ approvals: api.approvals ?? [] });
    }
    if (url.includes("/revisions")) {
      if (api.timelineFails) return json({ error: { code: "INTERNAL_ERROR", message: "boom" } }, 500);
      return json({
        revisions: [
          {
            revision: 3,
            parentRevision: 2,
            author: { type: "human", id: "usr_1" },
            summary: "",
            semanticHash: "h",
            createdAt: new Date().toISOString(),
            ops: [{ opId: "o", type: "add_entity", entity: { name: "invoices", fields: [] } }],
          },
        ],
        hasMore: false,
      });
    }
    if (url.includes("/activity")) return json({ events: [] });
    return json({});
  });
}

function signInAs(role: StudioOrgRole, state: BlueprintState = blueprint, revision = 3) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "a@example.com", name: "A" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme",
    projectState: state,
    currentRevision: revision,
    readiness: { ready: true, needs: [] },
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <OverviewPage project="acme" />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/p/acme/overview"] }) });
  render(<RouterProvider router={router as never} />);
  return router;
}

const nextActionOf = () => screen.getByTestId("overview-status").getAttribute("data-next-action");

describe("the Overview page", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  });

  it("is all good when the live environment runs the latest revision, with a quiet secondary action only", async () => {
    signInAs("owner");
    mockApi();
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("all-good"));
    expect(screen.getByTestId("overview-status-sentence").textContent).toBe("Everything is live. Preview runs revision 3, your latest.");
    expect(screen.queryByTestId("overview-next-action")).toBeNull();
    expect(screen.getByTestId("overview-secondary-action").textContent).toContain("See recent changes");
    expect(screen.getByTestId("overview-rail-preview").getAttribute("data-revision")).toBe("3");
    expect(screen.queryByTestId("overview-needs-attention")).toBeNull();
  });

  it("offers Deploy n changes when the latest isn't live, and it opens the deploy entry point", async () => {
    signInAs("owner", blueprint, 9);
    mockApi({ environments: { environments: [{ envName: "preview", deployedRev: 6 }], sandbox: null } });
    const opened = vi.fn();
    window.addEventListener(OPEN_DEPLOY_EVENT, opened);
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("deploy"));
    const action = screen.getByTestId("overview-next-action");
    expect(action.textContent).toContain("Deploy 3 changes");
    expect(screen.getByTestId("overview-rail-latest").getAttribute("data-revision")).toBe("9");
    expect(screen.getByTestId("overview-rail-preview").textContent).toContain("3 changes behind");
    fireEvent.click(action);
    expect(opened).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_DEPLOY_EVENT, opened);
  });

  it("offers Try your app when no sandbox deploy was ever recorded and nothing runs", async () => {
    signInAs("owner");
    mockApi({ environments: { environments: [] }, sandbox: { sandbox: null, lastDeploy: null } });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    expect(screen.getByTestId("overview-next-action").textContent).toContain("Try your app");
  });

  it("puts Inbox items before never tried, and Review leads to the Inbox", async () => {
    signInAs("owner");
    mockApi({
      environments: { environments: [] },
      sandbox: { sandbox: null, lastDeploy: null },
      proposals: [
        { proposalId: "prop_1", status: "pending" },
        { proposalId: "prop_2", status: "pending" },
      ],
    });
    const router = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("review"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/acme/inbox"));
  });

  it("names a blocking issue, lists every issue with Fix (code only under Details), and Fix opens the object", async () => {
    signInAs("owner", { ...blueprint, bricks: [{ id: "checkout-gateway", config: {} }] } as BlueprintState);
    useStudioStore.setState({
      readiness: {
        ready: false,
        needs: [
          { code: "MISSING_CAPABILITY_PROVIDER", message: "needs payments", path: "bricks.checkout-gateway.requires.payments" },
          { code: "SOMETHING_BRAND_NEW", message: "new", path: "metadata" },
        ],
      },
    } as never);
    mockApi();
    const router = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("fix"));
    expect(screen.getByTestId("overview-status-sentence").textContent).toMatch(/checkout-gateway brick needs another brick/);
    const known = screen.getByTestId("readiness-need-MISSING_CAPABILITY_PROVIDER");
    const unknown = screen.getByTestId("readiness-need-SOMETHING_BRAND_NEW");
    expect(unknown.textContent).toContain("Something in the project needs attention.");
    expect(within(unknown).getByText("Details")).toBeDefined();
    expect(unknown.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(known.textContent).not.toMatch(/^MISSING/);
    // An unknown code keeps its sentence and Details, with no jump that could land somewhere unrelated.
    expect(within(unknown).queryByRole("button", { name: /Fix/ })).toBeNull();
    fireEvent.click(within(known).getByRole("button", { name: /Fix/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/acme/bricks/checkout-gateway"));
    // The store's jump: the inspector opens on its tab with the field highlighted, so the highlight is seen.
    expect(useStudioStore.getState()).toMatchObject({ highlightedInspectorField: "requires", rightDockOpen: true, rightDockTab: "inspector" });
    // Selecting something else clears the highlight; selecting the same brick again keeps it.
    useStudioStore.getState().selectItem({ kind: "brick", id: "checkout-gateway" });
    expect(useStudioStore.getState().highlightedInspectorField).toBe("requires");
    useStudioStore.getState().selectItem({ kind: "entity", id: "invoices" });
    expect(useStudioStore.getState().highlightedInspectorField).toBeNull();
  });

  it("lists what's in the app with links to each object's page", async () => {
    signInAs("owner");
    mockApi();
    renderPage();
    const bricks = await screen.findByTestId("overview-contents-bricks");
    expect(bricks.getAttribute("data-count")).toBe("1");
    expect(within(screen.getByTestId("overview-contents-tables")).getByRole("link", { name: "invoices" }).getAttribute("href")).toBe("/p/acme/data/invoices");
    expect(within(screen.getByTestId("overview-contents-workflows")).getByRole("link", { name: "Invoice billing" }).getAttribute("href")).toBe(
      "/p/acme/workflows/wf-billing",
    );
  });

  it("shows the latest timeline rows, and a timeline error inline with Retry while the rest of the page stays", async () => {
    signInAs("owner");
    mockApi();
    renderPage();
    const activity = await screen.findByTestId("overview-activity");
    await waitFor(() => expect(within(activity).getAllByRole("option")).toHaveLength(1));
    cleanup();

    signInAs("owner");
    mockApi({ timelineFails: true });
    renderPage();
    const failed = await screen.findByTestId("overview-activity");
    await waitFor(() => expect(within(failed).getByRole("button", { name: /Try again/ })).toBeDefined());
    expect(screen.getByTestId("overview-contents")).toBeDefined();
    await waitFor(() => expect(nextActionOf()).toBe("all-good"));
  });

  it("shows a viewer the sentence with the action disabled and the reason", async () => {
    signInAs("viewer", blueprint, 9);
    mockApi({ environments: { environments: [{ envName: "preview", deployedRev: 6 }], sandbox: null } });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("deploy"));
    const action = screen.getByTestId("overview-next-action");
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(action.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Viewers can't deploy. Ask an owner, admin or builder.");
  });

  it("shows an empty project a minimal placeholder that leads to Bricks", async () => {
    signInAs("owner", { ...blueprint, bricks: [], entities: [], workflows: [] } as BlueprintState, 0);
    mockApi();
    const router = renderPage();
    const empty = await screen.findByTestId("overview-empty-state");
    expect(screen.queryByTestId("overview-status")).toBeNull();
    fireEvent.click(within(empty).getByRole("button", { name: /Open Bricks/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/acme/bricks"));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Review fixes (story 8.8 review).

describe("review fixes: the deploy state's logic", () => {
  it("never guesses a sandbox's revision: an active sandbox without one is unknown, never Everything is live (fix 9)", () => {
    for (const revision of [0, undefined, null, -1, 2.5]) {
      const state = deployState([], { status: "active", revision } as never, true);
      expect(state.live).toBeNull();
      expect(state.liveUnknown).toBe(true);
      expect(state.stops).toEqual([{ env: "sandbox", revision: null, unknown: true }]);
      const action = nextAction({ blocking: 0, inbox: 0, latestRevision: 1, deploys: state });
      expect(action).toEqual({ kind: "unknown", why: "revision" });
      expect(statusSentence(action)).not.toMatch(/Everything is live/);
      expect(actionLabel(action)).toBeNull();
    }
    // A live preview or production still decides, whatever the sandbox says.
    expect(deployState([{ envName: "preview", deployedRev: 4 }], { status: "active", revision: 0 } as never, true).liveUnknown).toBe(false);
  });

  it("deploys the not-live changes to the environment they count against (fix 5)", () => {
    expect(deployEnvOf({ env: "production", revision: 3 })).toBe("production");
    expect(deployEnvOf({ env: "preview", revision: 3 })).toBe("preview");
    expect(deployEnvOf({ env: "sandbox", revision: 3 })).toBe("preview");
    expect(deployEnvOf(null)).toBe("preview");
  });
});

/** Renders Overview with the live sync hook mounted, as the shell mounts it. */
function renderWithLiveSync() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Live() {
    useLiveProjectSync(false, { proposals: false });
    return null;
  }
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <Live />
        <OverviewPage project="acme" />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/p/acme/overview"] }) });
  render(<RouterProvider router={router as never} />);
  return client;
}

const requestsTo = (spy: ReturnType<typeof mockApi>, part: string) => spy.mock.calls.filter(([input]) => String(input).includes(part)).length;

describe("review fixes: the Overview page", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  });

  it("a promote from the deploy plan (no deploy frame) updates the rail and the action without a reload (fix 1)", async () => {
    signInAs("owner", blueprint, 9);
    const api: Api = { environments: { environments: [{ envName: "preview", deployedRev: 6 }], sandbox: null } };
    mockApi(api);
    renderWithLiveSync();
    await waitFor(() => expect(nextActionOf()).toBe("deploy"));
    // The plan promoted revision 9: the server says so, and the shell's onDeployed sends its event.
    api.environments = { environments: [{ envName: "preview", deployedRev: 9 }], sandbox: null };
    act(() => {
      window.dispatchEvent(new CustomEvent(ENVIRONMENTS_UPDATED_EVENT));
    });
    await waitFor(() => expect(nextActionOf()).toBe("all-good"));
    expect(screen.getByTestId("overview-rail-preview").getAttribute("data-revision")).toBe("9");
  });

  it("waits for the approvals too: one approval and no suggested change is Review 1 item from the first answer, no flip (fix 2)", async () => {
    signInAs("owner");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = mockApi({ approvals: [{ approvalId: "apr_1", status: "pending" }], approvalsGate: gate });
    renderPage();
    await screen.findByTestId("overview-status");
    const seen: Array<string | null> = [nextActionOf()];
    const observer = new MutationObserver(() => seen.push(nextActionOf()));
    observer.observe(screen.getByTestId("view-overview"), { attributes: true, subtree: true, childList: true });
    // Everything else has loaded (the environments say all good), but the approvals are still on their way.
    await waitFor(() => expect(requestsTo(spy, "/environments")).toBe(1));
    await waitFor(() => expect(requestsTo(spy, "/proposals")).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(nextActionOf()).toBe("loading");
    release();
    await waitFor(() => expect(nextActionOf()).toBe("review"));
    observer.disconnect();
    expect([...new Set(seen.filter((v) => v !== "loading"))]).toEqual(["review"]);
    expect(screen.getByTestId("overview-next-action").textContent).toContain("Review 1 item");
  });

  it("says when the approvals couldn't load, as for suggested changes (fix 2)", async () => {
    signInAs("owner");
    mockApi({ approvalsFails: true });
    renderPage();
    const callout = await screen.findByTestId("overview-inbox-error");
    expect(callout.textContent).toContain("Studio couldn't check your Inbox.");
    expect(within(callout).getByRole("button", { name: /Try again/ })).toBeDefined();
  });

  it("shows exactly one primary action: with a Fix, changes not live are a fact, never a competing deploy button (fix 3)", async () => {
    signInAs("owner", { ...blueprint, bricks: [{ id: "checkout-gateway", config: {} }] } as BlueprintState, 9);
    useStudioStore.setState({
      readiness: { ready: false, needs: [{ code: "MISSING_CAPABILITY_PROVIDER", message: "x", path: "bricks.checkout-gateway.requires.payments" }] },
    } as never);
    mockApi({ environments: { environments: [{ envName: "preview", deployedRev: 6 }], sandbox: null } });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("fix"));
    await waitFor(() => expect(screen.getByTestId("overview-rail-not-live").textContent).toContain("3 changes are not live yet."));
    const status = screen.getByTestId("overview-status");
    expect(
      within(status)
        .getAllByRole("button")
        .map((b) => b.textContent?.trim()),
    ).toEqual(["Fix it"]);
  });

  it("with only an unknown-code blocking issue, Fix it shows the list instead of jumping (fix 4)", async () => {
    signInAs("owner");
    useStudioStore.setState({ readiness: { ready: false, needs: [{ code: "SOMETHING_BRAND_NEW", message: "new", path: "metadata" }] } } as never);
    mockApi();
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const router = renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("fix"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    expect(scrolled).toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/p/acme/overview");
  });

  it("opens the deploy plan on the environment the changes count against, for this project (fixes 5, 8)", async () => {
    const details: OpenDeployDetail[] = [];
    const listener = (e: Event) => details.push((e as CustomEvent<OpenDeployDetail>).detail);
    window.addEventListener(OPEN_DEPLOY_EVENT, listener);
    signInAs("owner", blueprint, 9);
    mockApi({
      environments: {
        environments: [
          { envName: "preview", deployedRev: 9 },
          { envName: "production", deployedRev: 6 },
        ],
        sandbox: null,
      },
    });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("deploy"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    cleanup();
    vi.restoreAllMocks();
    signInAs("owner", blueprint, 9);
    mockApi({ environments: { environments: [{ envName: "preview", deployedRev: 6 }], sandbox: null } });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("deploy"));
    fireEvent.click(screen.getByTestId("overview-next-action"));
    window.removeEventListener(OPEN_DEPLOY_EVENT, listener);
    expect(details).toEqual([
      { project: "acme", envName: "production" },
      { project: "acme", envName: "preview" },
    ]);
  });

  it("shares one environments request with the shell, and asks the sandbox endpoint only when the payload can't tell (fix 7)", async () => {
    signInAs("owner");
    const spy = mockApi();
    const client = renderWithLiveSync();
    // The shell's top bar loads the environments through the same cache while Overview's load is in flight.
    await act(async () => {
      await fetchEnvironments(client, "acme", "org_1");
    });
    await waitFor(() => expect(nextActionOf()).toBe("all-good"));
    expect(requestsTo(spy, "/environments")).toBe(1);
    // The payload carries the sandbox (null) and a deployed revision: no /sandbox request.
    expect(requestsTo(spy, "/sandbox")).toBe(0);
    cleanup();
    vi.restoreAllMocks();

    signInAs("owner");
    const second = mockApi({ environments: { environments: [] }, sandbox: { sandbox: null, lastDeploy: null } });
    renderPage();
    await waitFor(() => expect(nextActionOf()).toBe("try"));
    expect(requestsTo(second, "/sandbox")).toBe(1);
  });
});

describe("review fix 12: the live sync hook's deploy-state wiring", () => {
  it("passes deploy frames and the environments-updated event to the environments and sandbox queries", () => {
    signInAs("owner");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
    const sockets: Array<{ emit: (frame: unknown) => void }> = [];
    class FakeSocket {
      listeners: Record<string, Array<(event?: unknown) => void>> = {};
      close = vi.fn();
      constructor() {
        sockets.push(this);
      }
      addEventListener(type: string, listener: (event?: unknown) => void) {
        (this.listeners[type] ??= []).push(listener);
      }
      emit(frame: unknown) {
        for (const listener of this.listeners.message ?? []) listener({ data: JSON.stringify(frame) });
      }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const client = new QueryClient();
    const seed = () => {
      client.setQueryData(environmentsKey("acme"), { environments: [] });
      client.setQueryData(sandboxKey("acme"), { sandbox: null, lastDeploy: null });
    };
    const invalidated = () => [client.getQueryState(environmentsKey("acme"))?.isInvalidated, client.getQueryState(sandboxKey("acme"))?.isInvalidated];
    seed();
    function Live() {
      useLiveProjectSync(true, { proposals: false });
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <Live />
      </QueryClientProvider>,
    );
    expect(invalidated()).toEqual([false, false]);
    act(() => sockets[0]!.emit({ type: "deploy", event: "step", project: "acme" }));
    expect(invalidated()).toEqual([false, false]);
    act(() => sockets[0]!.emit({ type: "deploy", event: "deploy_finished", project: "acme" }));
    expect(invalidated()).toEqual([true, true]);

    seed();
    expect(invalidated()).toEqual([false, false]);
    act(() => {
      window.dispatchEvent(new CustomEvent(ENVIRONMENTS_UPDATED_EVENT));
    });
    expect(invalidated()).toEqual([true, true]);
    vi.unstubAllGlobals();
  });
});

describe("review fix 8: the shell's open-deploy listener", () => {
  const token = {
    tokenRef: "cf_tok_test",
    orgId: "org_1",
    accountId: "acc_test",
    accountName: "Test account",
    tokenLast4: "0000",
    scopes: [],
    status: "active",
    createdAt: "2026-12-01T00:00:00Z",
    lastVerifiedAt: "2026-12-01T00:00:00Z",
  };

  it("opens the deploy plan on the named environment for its own project, ignores another project's, and refreshes on close", async () => {
    signInAs("owner");
    useStudioStore.setState({
      projects: [{ project: "acme", orgId: "org_1", revision: 3, semanticHash: "h", updatedAt: "2026-12-04T00:00:00.000Z" }],
    } as never);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/environments")) return json({ project: "acme", orgId: "org_1", activeToken: token, environments: [], sandbox: null });
      return json({ error: { code: "NOT_FOUND", message: "x" } }, 404);
    });
    render(<StudioShell />);
    act(() => openDeploy({ project: "another-project", envName: "production" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("deploy-plan-modal")).toBeNull();

    act(() => openDeploy({ project: "acme", envName: "production" }));
    const modal = await screen.findByTestId("deploy-plan-modal");
    expect(within(modal).getByTestId("deploy-plan-env-tab-production").getAttribute("aria-selected")).toBe("true");

    const updated = vi.fn();
    window.addEventListener(ENVIRONMENTS_UPDATED_EVENT, updated);
    fireEvent.click(within(modal).getByTestId("close-deploy-plan-modal"));
    expect(updated).toHaveBeenCalled();
    window.removeEventListener(ENVIRONMENTS_UPDATED_EVENT, updated);
  });
});
