import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SIDEBAR_GROUPS, SIDEBAR_ITEMS, inboxCount, isSidebarItemCurrent, oldestPendingProposalId, sidebarTarget } from "../src/shell/sidebar-items.ts";
import type { SidebarContext, SidebarItemId } from "../src/shell/sidebar-items.ts";
import { forgetPlaces, rememberPlace, rememberedPlace } from "../src/shell/sidebar-memory.ts";
import { Sidebar } from "../src/shell/sidebar.tsx";
import type { SidebarProps } from "../src/shell/sidebar.tsx";
import { formatCount } from "../src/ui/count-badge.tsx";

// Story 7.13: the grouped sidebar. Its items and groups, where each item links (stand-ins to the nearest existing view),
// which item is current, and the Inbox count; rendered under a memory router, expanded and collapsed.

afterEach(cleanup);

const CTX: SidebarContext = { project: "acme saas", org: "org_acme" };

describe("sidebar items", () => {
  it("has EXPERIENCE.md's twelve items in Build, Review and Ship, with Settings pinned", () => {
    expect(SIDEBAR_GROUPS.map((g) => g.label)).toEqual(["Build", "Review", "Ship"]);
    const byGroup = (group: string) => SIDEBAR_ITEMS.filter((i) => i.group === group).map((i) => i.label);
    expect(byGroup("build")).toEqual(["Overview", "Bricks", "Data", "Workflows"]);
    expect(byGroup("review")).toEqual(["Inbox", "History"]);
    expect(byGroup("ship")).toEqual(["Deploys", "Monitor", "Connections", "Agents", "Connected apps"]);
    expect(byGroup("pinned")).toEqual(["Settings"]);
    expect(SIDEBAR_ITEMS.filter((i) => i.page === null).map((i) => i.id)).toEqual(["inbox", "deploys", "monitor", "agents", "settings"]);
  });

  it("links each item to its page, and each stand-in to the nearest existing view", () => {
    const to = (id: SidebarItemId, ctx = CTX) => {
      const t = sidebarTarget(id, ctx);
      return { to: t.to, params: t.params, search: t.search };
    };
    const project = { project: "acme saas" };
    expect(to("overview")).toEqual({ to: "/p/$project/overview", params: project, search: {} });
    expect(to("bricks")).toEqual({ to: "/p/$project/bricks", params: project, search: {} });
    expect(to("data")).toEqual({ to: "/p/$project/data", params: project, search: {} });
    expect(to("workflows")).toEqual({ to: "/p/$project/workflows", params: project, search: {} });
    expect(to("history")).toEqual({ to: "/p/$project/history", params: project, search: {} });
    expect(to("connections")).toEqual({ to: "/p/$project/connections", params: project, search: {} });
    expect(to("connected-apps")).toEqual({ to: "/o/$org/connected", params: { org: "org_acme" }, search: {} });
    // stand-ins
    expect(to("inbox")).toEqual({ to: "/p/$project/history", params: project, search: {} });
    expect(to("inbox", { ...CTX, oldestPending: "prop_1" })).toEqual({ to: "/p/$project/history", params: project, search: { proposal: "prop_1" } });
    expect(to("deploys")).toEqual({ to: "/p/$project/connections", params: project, search: {} });
    expect(to("monitor")).toEqual({ to: "/p/$project/workflows", params: project, search: { drawer: "logs" } });
    expect(to("agents")).toEqual({ to: "/p/$project/overview", params: project, search: {} });
    expect(to("settings")).toEqual({ to: "/p/$project/connections", params: project, search: {} });
  });

  it("carries the environment and an open review from page to page", () => {
    const ctx = { ...CTX, env: "production" as const, reviewing: "prop_9", oldestPending: "prop_1" };
    expect(sidebarTarget("data", ctx).search).toEqual({ env: "production", proposal: "prop_9" });
    expect(sidebarTarget("monitor", ctx).search).toEqual({ env: "production", proposal: "prop_9", drawer: "logs" });
    expect(sidebarTarget("inbox", ctx).search).toEqual({ env: "production", proposal: "prop_1" });
    expect(sidebarTarget("connected-apps", ctx).search).toEqual({ env: "production", proposal: "prop_9" });
  });

  it("goes back to the last place on a page, with the environment and review taken from now", () => {
    forgetPlaces();
    expect(rememberedPlace("acme saas", "org_acme", "workflows")).toBeUndefined();
    rememberPlace(
      "/p/$project/workflows/$workflowId",
      { project: "acme saas", workflowId: "wf-billing" },
      {
        step: "node-pick",
        env: "sandbox",
        proposal: "prop_old",
        newProject: "1",
      },
    );
    rememberPlace("/p/$project/data/$table", { project: "other", table: "invoices" }, { tab: "ledger" });
    rememberPlace("/o/$org/connected", { org: "org_acme" }, {});
    rememberPlace("/_gallery", {}, {});
    const place = rememberedPlace("acme saas", "org_acme", "workflows");
    // what is remembered: the path and the page's own search, not the environment, the review or a one-off flag
    expect(place).toEqual({
      to: "/p/$project/workflows/$workflowId",
      params: { project: "acme saas", workflowId: "wf-billing" },
      search: { step: "node-pick" },
    });
    // per project
    expect(rememberedPlace("acme saas", "org_acme", "data")).toBeUndefined();
    expect(rememberedPlace("other", "org_acme", "data")?.to).toBe("/p/$project/data/$table");
    // Connected apps is the org's
    expect(rememberedPlace(null, "org_acme", "connected")?.to).toBe("/o/$org/connected");
    const ctx = { ...CTX, env: "production" as const, reviewing: "prop_9" };
    expect(sidebarTarget("workflows", ctx, place)).toEqual({
      to: "/p/$project/workflows/$workflowId",
      params: { project: "acme saas", workflowId: "wf-billing" },
      search: { step: "node-pick", env: "production", proposal: "prop_9" },
    });
    // a stand-in keeps its fixed target
    expect(sidebarTarget("monitor", CTX, place)).toEqual({ to: "/p/$project/workflows", params: { project: "acme saas" }, search: { drawer: "logs" } });
    forgetPlaces();
    expect(rememberedPlace("acme saas", "org_acme", "workflows")).toBeUndefined();
  });

  it("makes only the item whose own page is shown current; stand-ins never are", () => {
    const current = (page: Parameters<typeof isSidebarItemCurrent>[1]) => SIDEBAR_ITEMS.filter((i) => isSidebarItemCurrent(i, page)).map((i) => i.id);
    expect(current("overview")).toEqual(["overview"]);
    expect(current("connections")).toEqual(["connections"]);
    expect(current("history")).toEqual(["history"]);
    expect(current("workflows")).toEqual(["workflows"]);
    expect(current("connected")).toEqual(["connected-apps"]);
    expect(current(null)).toEqual([]);
  });

  it("counts pending suggested changes and approval requests, and finds the oldest pending change", () => {
    const proposals = [
      { proposalId: "p3", status: "pending", createdAt: "2026-12-04T10:00:00.000Z" },
      { proposalId: "p1", status: "pending", createdAt: "2026-12-04T08:00:00.000Z" },
      { proposalId: "p0", status: "accepted", createdAt: "2026-12-04T07:00:00.000Z" },
      { proposalId: "p2", status: "pending", createdAt: "2026-12-04T09:00:00.000Z" },
    ];
    const approvals = [{ status: "pending" }, { status: "approved" }];
    expect(inboxCount(proposals, approvals)).toBe(4);
    expect(inboxCount([], [])).toBe(0);
    expect(oldestPendingProposalId(proposals)).toBe("p1");
    expect(oldestPendingProposalId([{ proposalId: "p0", status: "rejected", createdAt: "x" }])).toBeNull();
    expect(formatCount(4)).toBe("4");
    expect(formatCount(99)).toBe("99");
    expect(formatCount(120)).toBe("99+");
  });
});

function renderSidebar(props: Partial<SidebarProps> = {}) {
  const all: SidebarProps = { context: { ...CTX, oldestPending: "prop_1" }, shownPage: "overview", inboxCount: 4, collapsed: false, ...props };
  const rootRoute = createRootRoute({ component: () => <Sidebar {...all} /> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/p/acme%20saas/overview"] }) });
  render(<RouterProvider router={router as never} />);
}

describe("Sidebar", () => {
  it("is a nav landmark with labelled groups, links to every target, and marks the current item", async () => {
    renderSidebar({ shownPage: "connections" });
    const nav = await screen.findByRole("navigation", { name: "Studio" });
    for (const g of ["Build", "Review", "Ship"]) expect(within(nav).getByRole("group", { name: g })).toBeDefined();
    const href = (id: string) => screen.getByTestId(`sidebar-item-${id}`).getAttribute("href");
    expect(href("overview")).toBe("/p/acme%20saas/overview");
    expect(href("inbox")).toBe("/p/acme%20saas/history?proposal=prop_1");
    expect(href("monitor")).toBe("/p/acme%20saas/workflows?drawer=logs");
    expect(href("deploys")).toBe("/p/acme%20saas/connections");
    expect(href("settings")).toBe("/p/acme%20saas/connections");
    expect(href("agents")).toBe("/p/acme%20saas/overview");
    expect(href("connected-apps")).toBe("/o/org_acme/connected");
    const current = nav.querySelectorAll('[aria-current="page"]');
    expect(Array.from(current).map((el) => el.getAttribute("data-testid"))).toEqual(["sidebar-item-connections"]);
    // a stand-in on the page it links to stays unlit, though the router sees its URL as active
    expect(screen.getByTestId("sidebar-item-settings").getAttribute("aria-current")).toBeNull();
  });

  it("shows the Inbox count as a badge, 99+ above 99, and nothing at 0", async () => {
    renderSidebar({ inboxCount: 4 });
    expect((await screen.findByTestId("sidebar-item-inbox")).textContent).toBe("Inbox4 to review");
    cleanup();
    renderSidebar({ inboxCount: 120 });
    expect((await screen.findByTestId("sidebar-item-inbox")).textContent).toBe("Inbox99+ to review");
    cleanup();
    renderSidebar({ inboxCount: 0 });
    expect((await screen.findByTestId("sidebar-item-inbox")).textContent).toBe("Inbox");
  });

  it("collapsed: icons only, the label kept as the accessible name, the count as a dot with its number read", async () => {
    renderSidebar({ collapsed: true, inboxCount: 7 });
    const nav = await screen.findByRole("navigation", { name: "Studio" });
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    const inbox = screen.getByRole("link", { name: /^Inbox, 7 to review$/ });
    expect(inbox.querySelector('[data-slot="nav-count-dot"]')).not.toBeNull();
    expect(inbox.querySelector('[data-slot="count-badge"]')).toBeNull();
    expect(screen.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
  });

  it("links a real item to its remembered place, but the current item to its page's root", async () => {
    const workflows = {
      to: "/p/$project/workflows/$workflowId",
      params: { project: "acme saas", workflowId: "wf-billing" },
      search: { step: "node-pick" },
    } as const;
    renderSidebar({ shownPage: "bricks", places: { workflows } });
    expect((await screen.findByTestId("sidebar-item-workflows")).getAttribute("href")).toBe("/p/acme%20saas/workflows/wf-billing?step=node-pick");
    expect(screen.getByTestId("sidebar-item-monitor").getAttribute("href")).toBe("/p/acme%20saas/workflows?drawer=logs");
    cleanup();
    renderSidebar({ shownPage: "workflows", places: { workflows } });
    expect((await screen.findByTestId("sidebar-item-workflows")).getAttribute("href")).toBe("/p/acme%20saas/workflows");
  });

  it("names its landmark", async () => {
    renderSidebar({ label: "Studio (collapsed example)" });
    expect(await screen.findByRole("navigation", { name: "Studio (collapsed example)" })).toBeDefined();
  });

  it("disables the project's items when there is no project", async () => {
    renderSidebar({ context: { project: null, org: "org_acme" }, shownPage: null });
    const overview = await screen.findByTestId("sidebar-item-overview");
    expect(overview.getAttribute("aria-disabled")).toBe("true");
    expect(overview.getAttribute("href")).toBeNull();
    expect(screen.getByTestId("sidebar-item-connected-apps").getAttribute("href")).toBe("/o/org_acme/connected");
  });
});
