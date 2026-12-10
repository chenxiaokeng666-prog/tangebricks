import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHONE_INBOX_COPY } from "../src/copy/phone.ts";
import { proposalsKey } from "../src/data/proposals.ts";
import { PhoneInboxItem } from "../src/phone/inbox/item.tsx";
import { PhoneInboxList } from "../src/phone/inbox/list.tsx";
import { phonePageFor } from "../src/phone/routes.ts";
import { useStudioStore } from "../src/store.ts";

// Story 12.4: the phone Inbox. The list (To review and Done, each item a link to its own screen with the agent, the plain
// title, the server's Risky tag, the age and a request's expiry) and the item screen (a suggestion's plain summary and
// changes as rows; a request's one-line action and bound plan; the risk reasons; Back to Inbox). Loading, empty, error,
// expired, missing and viewer states. Read-only: no decision buttons until 12.5.

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const suggestion = {
  proposalId: "prop_1",
  project: "acme",
  baseRev: 1,
  actor: { type: "agent", id: "agent:claude-code", client: "Claude Code" },
  ops: [{ opId: "o1", type: "enable_brick", brickId: "audit-trail", config: {} }],
  summary: "Turn on the audit trail",
  plainSummary: "Adds the audit trail brick, which records who changed what.",
  status: "pending",
  risk: { level: "normal", reasons: [] },
  createdAt: iso(5 * 60_000),
};

function request(over: Record<string, unknown> = {}) {
  return {
    approvalId: "apr_1",
    orgId: "org_1",
    projectId: "acme",
    action: "deploy",
    env: "production",
    target: null,
    blueprintRev: 4,
    planFingerprint: "f".repeat(64),
    status: "pending",
    requestedBy: { tokenId: "tok_1", clientName: "Claude Code", userId: null },
    decidedBy: null,
    summary: { planAction: "update", revision: 4 },
    createdAt: iso(60_000),
    decidedAt: null,
    consumedAt: null,
    expiresAt: new Date(NOW + 50 * 60_000).toISOString(),
    risk: { level: "risky", reasons: ["It deploys to production."] },
    ...over,
  };
}

interface Api {
  proposals?: unknown[];
  pending?: unknown[];
  all?: unknown[];
  proposalsFail?: boolean;
  approvalsFail?: boolean;
  hold?: Promise<void>;
}

let calls: string[] = [];

function mockApi(api: Api) {
  calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (api.hold) await api.hold;
    if (url.includes("/proposals")) {
      return api.proposalsFail
        ? Response.json({ error: { code: "INTERNAL_ERROR", message: "boom" } }, { status: 500 })
        : Response.json({ proposals: api.proposals ?? [] });
    }
    if (url.includes("/approvals")) {
      if (api.approvalsFail) return Response.json({ error: { code: "INTERNAL_ERROR", message: "boom" } }, { status: 500 });
      return Response.json({ approvals: url.includes("status=pending") ? (api.pending ?? []) : (api.all ?? api.pending ?? []) });
    }
    return Response.json({});
  });
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <Outlet />
      </QueryClientProvider>
    ),
  });
  const list = createRoute({ getParentRoute: () => root, path: "/p/$project/inbox", component: () => <PhoneInboxList project="acme" /> });
  const item = createRoute({ getParentRoute: () => root, path: "/p/$project/inbox/$itemId", component: () => <PhoneInboxItem project="acme" /> });
  const router = createRouter({ routeTree: root.addChildren([list, item]), history: createMemoryHistory({ initialEntries: [path] }) });
  render(<RouterProvider router={router as never} />);
  return { client, router };
}

const rows = () => screen.getAllByTestId("phone-inbox-row");

beforeEach(() => {
  useStudioStore.setState({
    user: { id: "usr_1", name: "Alice", email: "alice@example.com" },
    orgs: [{ id: "org_1", name: "Acme", slug: "acme", role: "owner" }],
    activeOrgId: "org_1",
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStudioStore.setState({ user: null, orgs: [], activeOrgId: null } as never);
});

describe("the phone pages are registered", () => {
  it("Inbox and its item have phone pages; Bricks still says Open on desktop", () => {
    expect(phonePageFor("/p/$project/inbox")).toBe(PhoneInboxList);
    expect(phonePageFor("/p/$project/inbox/$itemId")).toBe(PhoneInboxItem);
    expect(phonePageFor("/p/$project/bricks")).toBeNull();
  });
});

describe("the phone Inbox list", () => {
  it("lists both kinds newest first, as links, with the agent, the Risky tag, the expiry and the age; no decision buttons", async () => {
    mockApi({ proposals: [suggestion], pending: [request()] });
    renderAt("/p/acme/inbox");
    await waitFor(() => expect(rows()).toHaveLength(2));
    const [first, second] = rows();
    expect(first!.getAttribute("data-item-id")).toBe("apr_1");
    expect(first!.getAttribute("href")).toBe("/p/acme/inbox/apr_1");
    expect(first!.textContent).toContain("Claude Code · Approval request");
    expect(within(first!).getByTestId("phone-inbox-row-tags").textContent).toContain("Risky");
    expect(within(first!).getByTestId("phone-inbox-row-tags").textContent).toMatch(/Expires in/);
    expect(first!.textContent).toContain("1 min ago");
    expect(second!.getAttribute("data-item-id")).toBe("prop_1");
    expect(within(second!).getByTestId("phone-inbox-row-title").textContent).toBe("Turn on the audit trail");
    expect(within(second!).getByTestId("phone-inbox-row-tags").textContent).not.toContain("Risky");
    expect(screen.getByTestId("phone-inbox-show-pending").textContent).toContain("2");
    expect(screen.queryAllByRole("button", { name: /accept|reject|approve/i })).toEqual([]);
    // The pending view reads only the pending listing.
    expect(calls.filter((u) => u.includes("/approvals") && !u.includes("status=pending"))).toEqual([]);
  });

  it("Done lists what was decided (the full listing), with the outcome", async () => {
    mockApi({
      proposals: [suggestion, { ...suggestion, proposalId: "prop_2", status: "accepted", summary: "Add invoices" }],
      all: [request({ approvalId: "apr_2", status: "expired", expiresAt: iso(60_000) })],
    });
    const { router } = renderAt("/p/acme/inbox?show=done");
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(router.state.location.search).toEqual({ show: "done" });
    expect(rows().map((r) => r.getAttribute("data-item-id"))).toEqual(["apr_2", "prop_2"]);
    expect(rows()[0]!.textContent).toContain("Expired");
    expect(rows()[1]!.textContent).toContain("Accepted");
    // The row keeps the search: Back from the item lands on Done again.
    expect(rows()[0]!.getAttribute("href")).toBe("/p/acme/inbox/apr_2?show=done");
  });

  it("switches between To review and Done in the URL", async () => {
    mockApi({ proposals: [suggestion] });
    const { router } = renderAt("/p/acme/inbox");
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(screen.getByTestId("phone-inbox-show-pending").getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByTestId("phone-inbox-show-done"));
    await waitFor(() => expect(router.state.location.search).toEqual({ show: "done" }));
    await waitFor(() => expect(screen.getByTestId("phone-inbox-empty").textContent).toContain(PHONE_INBOX_COPY.emptyDoneTitle));
  });

  it("loading shows skeleton rows; an empty Inbox says so", async () => {
    let release: () => void = () => undefined;
    mockApi({ hold: new Promise<void>((resolve) => (release = resolve)) });
    renderAt("/p/acme/inbox");
    await waitFor(() => expect(screen.getByRole("status", { name: PHONE_INBOX_COPY.loading })).toBeTruthy());
    await act(async () => release());
    await waitFor(() => expect(screen.getByTestId("phone-inbox-empty").textContent).toContain(PHONE_INBOX_COPY.emptyPendingTitle));
  });

  it("a failed suggestions listing is the list's error with Retry; failed requests are said while suggestions stay", async () => {
    mockApi({ proposalsFail: true });
    renderAt("/p/acme/inbox");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-error")).toBeTruthy());
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
    cleanup();
    mockApi({ proposals: [suggestion], approvalsFail: true });
    renderAt("/p/acme/inbox");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-approvals-error")).toBeTruthy());
    expect(rows()).toHaveLength(1);
  });

  it("an inbox frame's refresh (the key invalidated) brings a new item in without a reload", async () => {
    mockApi({ proposals: [suggestion] });
    const { client } = renderAt("/p/acme/inbox");
    await waitFor(() => expect(rows()).toHaveLength(1));
    vi.restoreAllMocks();
    mockApi({ proposals: [suggestion, { ...suggestion, proposalId: "prop_3", summary: "Add a webhook", createdAt: new Date().toISOString() }] });
    await act(async () => client.invalidateQueries({ queryKey: proposalsKey("acme") }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]!.getAttribute("data-item-id")).toBe("prop_3");
  });
});

describe("the phone Inbox item screen", () => {
  it("a suggestion: the byline, title, plain summary and its changes as rows, a back link, and where to decide", async () => {
    mockApi({ proposals: [suggestion] });
    renderAt("/p/acme/inbox/prop_1");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-suggestion")).toBeTruthy());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Turn on the audit trail");
    expect(screen.getByTestId("phone-inbox-plain-summary").textContent).toBe(suggestion.plainSummary);
    expect(screen.getAllByTestId("phone-inbox-change").map((row) => row.textContent)).toEqual(["Added Brick Turn on"]);
    expect(screen.getByTestId("phone-inbox-change-groups").textContent).toMatch(/audit/i);
    // Plain rows: nothing to tick or expand on the phone.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.getByTestId("phone-inbox-back").getAttribute("href")).toBe("/p/acme/inbox");
    expect(screen.getByTestId("phone-inbox-decide-note").textContent).toBe(PHONE_INBOX_COPY.decideOnDesktop);
    expect(screen.queryAllByRole("button", { name: /accept|reject|approve/i })).toEqual([]);
    expect(screen.queryByTestId("phone-inbox-risk")).toBeNull();
  });

  it("a risky request: the one-line action, the reasons, the expiry and the bound plan; Back goes to the list", async () => {
    mockApi({ proposals: [], pending: [request()] });
    const { router } = renderAt("/p/acme/inbox/apr_1");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-approval")).toBeTruthy());
    expect(screen.getByTestId("phone-inbox-approval-sentence").textContent).toMatch(/Claude Code/);
    expect(screen.getByTestId("phone-inbox-risk").textContent).toContain("It deploys to production.");
    expect(screen.getByTestId("phone-inbox-approval").textContent).toMatch(/Expires in/);
    expect(screen.getByTestId("phone-inbox-bound-plan").textContent).toMatch(/Environments*Production/);
    expect(screen.getByTestId("phone-inbox-bound-plan").textContent).toContain("Revision 4");
    fireEvent.click(screen.getByTestId("phone-inbox-back"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/acme/inbox"));
  });

  it("an expired request says so; it is found in the full listing when the pending one doesn't hold it", async () => {
    mockApi({ proposals: [], pending: [], all: [request({ status: "expired", expiresAt: iso(60_000) })] });
    renderAt("/p/acme/inbox/apr_1");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-expired")).toBeTruthy());
    expect(screen.getByTestId("phone-inbox-approval").getAttribute("data-status")).toBe("expired");
    expect(screen.queryByTestId("phone-inbox-decide-note")).toBeNull();
  });

  it("an item that no longer exists says so; one whose requests couldn't load says that instead", async () => {
    mockApi({ proposals: [], pending: [], all: [] });
    renderAt("/p/acme/inbox/prop_gone");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-missing").textContent).toContain(PHONE_INBOX_COPY.missingTitle));
    cleanup();
    mockApi({ proposals: [], approvalsFail: true });
    renderAt("/p/acme/inbox/apr_1");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-item-failed")).toBeTruthy());
  });

  it("a viewer reads the item and what their role can't do", async () => {
    useStudioStore.setState({ orgs: [{ id: "org_1", name: "Acme", slug: "acme", role: "viewer" }] } as never);
    mockApi({ proposals: [suggestion] });
    renderAt("/p/acme/inbox/prop_1");
    await waitFor(() => expect(screen.getByTestId("phone-inbox-decide-note")).toBeTruthy());
    const note = screen.getByTestId("phone-inbox-decide-note");
    expect(note.hasAttribute("data-allowed")).toBe(false);
    expect(note.textContent).toContain(PHONE_INBOX_COPY.viewerTitle);
  });
});
