import {
  AppWindowIcon,
  ClockCounterClockwiseIcon,
  CubeIcon,
  DatabaseIcon,
  FlowArrowIcon,
  GearSixIcon,
  PlugsIcon,
  PulseIcon,
  RobotIcon,
  RocketLaunchIcon,
  SquaresFourIcon,
  TrayIcon,
} from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";
import type { StudioSearch } from "../navigation.ts";
import type { StudioNavTab } from "../types.ts";

// Story 7.13 (EXPERIENCE.md Shell, component-specs 6): the sidebar's items, its groups, and where each item links.
//
// Every item of EXPERIENCE.md's Shell table is here, in its group. Seven have a page today (story 7.8's routes) and
// link to it. The other five have no page until a later epic, so each one links to the nearest existing view (epic
// decision 2026-12-04) and is a stand-in: it is never shown as the current item, even on the page it links to.
//
//   Inbox          -> History, opening the oldest pending suggested change (`?proposal=`) when there is one (epic 8)
//   Deploys        -> Connections, which holds the environment cards and the deploy history (epic 11)
//   Monitor        -> Workflows with the logs drawer open (`?drawer=logs`) (epic 11)
//   Agents         -> Overview, which holds the connect-an-agent snippet (epic 11)
//   Settings       -> Connections (epic 11)
//
// When a later epic gives one of these its page, set its `page` and its target here, and it becomes a real item.

export type SidebarItemId =
  "overview" | "bricks" | "data" | "workflows" | "inbox" | "history" | "deploys" | "monitor" | "connections" | "agents" | "connected-apps" | "settings";

export type SidebarGroupId = "build" | "review" | "ship";

/** The labelled groups, top to bottom. Settings sits under them, pinned at the bottom, in no group. */
export const SIDEBAR_GROUPS: ReadonlyArray<{ id: SidebarGroupId; label: string }> = [
  { id: "build", label: "Build" },
  { id: "review", label: "Review" },
  { id: "ship", label: "Ship" },
];

export interface SidebarItem {
  id: SidebarItemId;
  label: string;
  icon: Icon;
  /** Its group, or "pinned" for Settings at the bottom. */
  group: SidebarGroupId | "pinned";
  /** The page that is this item's own (it is current there); null for a stand-in. */
  page: StudioNavTab | null;
}

export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  { id: "overview", label: "Overview", icon: SquaresFourIcon, group: "build", page: "overview" },
  { id: "bricks", label: "Bricks", icon: CubeIcon, group: "build", page: "bricks" },
  { id: "data", label: "Data", icon: DatabaseIcon, group: "build", page: "data" },
  { id: "workflows", label: "Workflows", icon: FlowArrowIcon, group: "build", page: "workflows" },
  { id: "inbox", label: "Inbox", icon: TrayIcon, group: "review", page: null },
  { id: "history", label: "History", icon: ClockCounterClockwiseIcon, group: "review", page: "history" },
  { id: "deploys", label: "Deploys", icon: RocketLaunchIcon, group: "ship", page: null },
  { id: "monitor", label: "Monitor", icon: PulseIcon, group: "ship", page: null },
  { id: "connections", label: "Connections", icon: PlugsIcon, group: "ship", page: "connections" },
  { id: "agents", label: "Agents", icon: RobotIcon, group: "ship", page: null },
  { id: "connected-apps", label: "Connected apps", icon: AppWindowIcon, group: "ship", page: "connected" },
  { id: "settings", label: "Settings", icon: GearSixIcon, group: "pinned", page: null },
];

/** Only the item whose own page is shown is current; a stand-in never is. */
export function isSidebarItemCurrent(item: SidebarItem, shownPage: StudioNavTab | null): boolean {
  return item.page !== null && item.page === shownPage;
}

/** The Inbox count: pending suggested changes plus pending approval requests. */
export function inboxCount(proposals: ReadonlyArray<{ status: string }>, approvals: ReadonlyArray<{ status: string }>): number {
  return proposals.filter((p) => p.status === "pending").length + approvals.filter((a) => a.status === "pending").length;
}

/** The pending suggested change waiting longest (the earliest `createdAt`), which the Inbox item opens; null when none. */
export function oldestPendingProposalId(proposals: ReadonlyArray<{ proposalId: string; status: string; createdAt: string }>): string | null {
  let oldest: { proposalId: string; createdAt: string } | null = null;
  for (const p of proposals) {
    if (p.status !== "pending") continue;
    if (!oldest || p.createdAt < oldest.createdAt) oldest = p;
  }
  return oldest?.proposalId ?? null;
}

/** What the links are built from. */
export interface SidebarContext {
  project: string;
  /** The org of the org-level pages (Connected apps). */
  org: string;
  /** The environment the pages are viewed in, carried from page to page; omitted for Preview (AD-2). */
  env?: "production" | "sandbox";
  /** The suggested change under review, carried from page to page as the old tabs did. */
  reviewing?: string;
  /** The oldest pending suggested change, which Inbox opens. */
  oldestPending?: string;
}

/** A page's search, as one bag of optional strings (the routes' schemas take any of them). */
type PageSearch = StudioSearch;

/** Where an item links: a typed route, its params and its search. */
export type SidebarTarget =
  | { to: "/p/$project/overview"; params: { project: string }; search: PageSearch }
  | { to: "/p/$project/bricks"; params: { project: string }; search: PageSearch }
  | { to: "/p/$project/bricks/$brickId"; params: { project: string; brickId: string }; search: PageSearch }
  | { to: "/p/$project/data"; params: { project: string }; search: PageSearch }
  | { to: "/p/$project/data/$table"; params: { project: string; table: string }; search: PageSearch }
  | { to: "/p/$project/workflows"; params: { project: string }; search: PageSearch }
  | { to: "/p/$project/workflows/$workflowId"; params: { project: string; workflowId: string }; search: PageSearch }
  | { to: "/p/$project/history"; params: { project: string }; search: PageSearch }
  | { to: "/p/$project/history/$revision"; params: { project: string; revision: string }; search: PageSearch }
  | { to: "/p/$project/connections"; params: { project: string }; search: PageSearch }
  | { to: "/o/$org/connected"; params: { org: string }; search: PageSearch };

/** The search an item always carries: the environment and the suggested change under review (not remembered). */
const CARRIED_KEYS = ["env", "proposal"] as const;

function clean(search: PageSearch): PageSearch {
  const out: PageSearch = {};
  for (const [key, value] of Object.entries(search) as Array<[keyof PageSearch, string | undefined]>) {
    if (value) out[key] = value;
  }
  return out;
}

/**
 * Where an item links. A real item goes back to the last place visited on its page (`remembered`, see
 * sidebar-memory.ts) when there is one, with the environment and the suggested change under review taken from now; the
 * caller passes none for the page shown now, so clicking the current item goes to its page's root. A stand-in always
 * links to its fixed target.
 */
export function sidebarTarget(id: SidebarItemId, ctx: SidebarContext, remembered?: SidebarTarget): SidebarTarget {
  const params = { project: ctx.project };
  const carried = clean({ env: ctx.env, proposal: ctx.reviewing });
  const item = SIDEBAR_ITEMS.find((candidate) => candidate.id === id);
  if (remembered && item?.page) {
    const kept = { ...remembered.search };
    for (const key of CARRIED_KEYS) delete kept[key];
    return { ...remembered, search: clean({ ...kept, ...carried }) } as SidebarTarget;
  }
  switch (id) {
    case "overview":
    case "agents":
      return { to: "/p/$project/overview", params, search: carried };
    case "bricks":
      return { to: "/p/$project/bricks", params, search: carried };
    case "data":
      return { to: "/p/$project/data", params, search: carried };
    case "workflows":
      return { to: "/p/$project/workflows", params, search: carried };
    case "monitor":
      return { to: "/p/$project/workflows", params, search: clean({ ...carried, drawer: "logs" }) };
    case "history":
      return { to: "/p/$project/history", params, search: carried };
    case "inbox":
      return { to: "/p/$project/history", params, search: clean({ env: ctx.env, proposal: ctx.oldestPending }) };
    case "connections":
    case "deploys":
    case "settings":
      return { to: "/p/$project/connections", params, search: carried };
    case "connected-apps":
      return { to: "/o/$org/connected", params: { org: ctx.org }, search: carried };
  }
}
