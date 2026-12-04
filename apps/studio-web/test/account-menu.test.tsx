// Story 7.14: the account menu (who is signed in, Switch org, Members not yet, Sign out) and the sign-out. Sign out ends
// the server session first; only then is every client trace wiped (the store, the react-query cache, the sidebar's
// remembered places, Studio's browser storage, the palette's recent items, and through the store the live project
// WebSocket). A sign-out the server did not confirm changes nothing and says so, with Retry.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioShell } from "../src/components/StudioShell.tsx";
import { registerStudioNavigator } from "../src/navigation.ts";
import { AccountMenu, MEMBERS_DISABLED_REASON, accountHeaderLines } from "../src/shell/account-menu.tsx";
import { forgetPlaces, rememberPlace, rememberedPlace } from "../src/shell/sidebar-memory.ts";
import { finishSignOut, isSigningOut, signOutEverywhere, wipeClientState } from "../src/shell/sign-out.ts";
import { useStudioStore } from "../src/store.ts";
import { PRESET_BLUEPRINTS } from "../src/types.ts";
import { useLiveProjectSync } from "../src/useLiveProjectSync.ts";
import { openMenu } from "./top-bar-helpers.ts";

const ORGS = [
  { id: "org_a", name: "Acme", role: "Owner" },
  { id: "org_v", name: "Viewers", role: "Viewer" },
];

function signedIn() {
  useStudioStore.getState().resetStore({
    authChecked: true,
    user: { id: "usr_1", email: "asha@example.com", name: "Asha" },
    orgs: [
      { id: "org_a", slug: "a", name: "Acme", role: "owner" },
      { id: "org_v", slug: "v", name: "Viewers", role: "viewer" },
    ],
    activeOrgId: "org_a",
    projects: [{ project: "acme-saas", orgId: "org_a", revision: 2, semanticHash: "h", updatedAt: "2026-12-04T00:00:00.000Z" }],
    activeProjectId: "acme-saas",
    currentRevision: 2,
    projectState: { ...PRESET_BLUEPRINTS["b2b-workspace-app"]!, project: "acme-saas" },
  });
}

/** Leaves a trace in every place the wipe clears. */
function leaveTraces(queryClient: QueryClient) {
  queryClient.setQueryData(["p", "acme-saas", "revisions"], [{ revision: 2 }]);
  rememberPlace("/p/$project/workflows/$workflowId", { project: "acme-saas", workflowId: "wf-billing" }, { step: "node-pick" });
  sessionStorage.setItem("studio:proposalOps:acme-saas:prop_1", "[]");
  localStorage.setItem("px_studio_data_browser_ws_acme-saas", "ws_alpha");
  localStorage.setItem("studio:inspector-width", "400");
}

// Sonner captures the pointer on its toasts; jsdom has no pointer capture.
beforeEach(() => {
  Element.prototype.setPointerCapture ??= function setPointerCapture() {};
  Element.prototype.releasePointerCapture ??= function releasePointerCapture() {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  finishSignOut();
  forgetPlaces();
  sessionStorage.clear();
  localStorage.clear();
});

describe("the account menu", () => {
  it("names who is signed in on its trigger, and opens on the header, Switch org, Members (off, with why) and Sign out", async () => {
    const onSignOut = vi.fn();
    render(<AccountMenu userName="Asha" email="asha@example.com" orgs={ORGS} activeOrgId="org_a" onSwitchOrg={vi.fn()} onSignOut={onSignOut} />);
    expect(screen.getByRole("button", { name: "Account: Asha" })).toBeTruthy();
    const menu = await openMenu("account-menu-trigger");

    const header = within(menu).getByTestId("account-menu-header");
    expect([...header.children].map((el) => el.textContent)).toEqual(["Asha", "asha@example.com", "Owner in Acme"]);
    // Not a link and not an item: the arrows skip it, and the menu reads it as its description.
    expect(header.closest("a")).toBeNull();
    expect(header.getAttribute("role")).toBeNull();
    expect(menu.getAttribute("aria-describedby")).toBe(header.id);

    const items = [...menu.querySelectorAll('[role^="menuitem"]')].map((el) => el.getAttribute("data-testid"));
    expect(items).toEqual(["account-org-org_a", "account-org-org_v", "account-members", "account-sign-out"]);
    expect(within(menu).getByRole("group", { name: "Switch org" })).toBeTruthy();

    const members = within(menu).getByTestId("account-members");
    expect(members.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(members.getAttribute("aria-describedby") ?? "")?.textContent).toBe(MEMBERS_DISABLED_REASON);
    expect(members.textContent).toContain("Members and roles arrive with Settings");

    await userEvent.setup().click(within(menu).getByTestId("account-sign-out"));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("says the role in the current org, and leaves out what it does not know", () => {
    expect(accountHeaderLines("v@example.com", ORGS[1])).toEqual(["v@example.com", "Viewer in Viewers"]);
    expect(accountHeaderLines("", undefined)).toEqual([]);
  });

  it("Esc closes it and returns focus to the avatar", async () => {
    render(<AccountMenu userName="Asha" email="asha@example.com" orgs={ORGS} activeOrgId="org_a" onSwitchOrg={vi.fn()} onSignOut={vi.fn()} />);
    const user = userEvent.setup();
    screen.getByTestId("account-menu-trigger").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("account-menu-trigger"));
  });
});

describe("signing out", () => {
  beforeEach(signedIn);

  it("ends the server session first, then wipes the store, the query cache, remembered places and Studio's storage", async () => {
    const queryClient = new QueryClient();
    leaveTraces(queryClient);
    const order: string[] = [];
    const request = vi.fn(async () => {
      order.push(`request (user ${useStudioStore.getState().user?.id ?? "none"})`);
    });
    const toSignIn = vi.fn(() => {
      order.push(`sign-in (user ${useStudioStore.getState().user?.id ?? "none"}, signing out ${isSigningOut()})`);
    });

    const result = await signOutEverywhere({ queryClient, toSignIn, request });

    expect(result).toEqual({ ok: true });
    expect(order).toEqual(["request (user usr_1)", "sign-in (user none, signing out true)"]);
    const state = useStudioStore.getState();
    expect(state.user).toBeNull();
    expect(state.orgs).toEqual([]);
    expect(state.projects).toEqual([]);
    expect(state.activeProjectId).toBeNull();
    expect(state.projectState).toBeNull();
    expect(state.authChecked).toBe(true);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(rememberedPlace("acme-saas", "org_a", "workflows")).toBeUndefined();
    expect(sessionStorage.getItem("studio:proposalOps:acme-saas:prop_1")).toBeNull();
    expect(localStorage.getItem("px_studio_data_browser_ws_acme-saas")).toBeNull();
    // A layout preference is not the user's data: it stays.
    expect(localStorage.getItem("studio:inspector-width")).toBe("400");
    // The sign-in page ends the sign-out; a signed-out visitor is again sent there with their URL.
    finishSignOut();
    expect(isSigningOut()).toBe(false);
  });

  it("a failed sign-out (offline or 5xx) changes nothing: the user, the cache, the places and the storage stay", async () => {
    const queryClient = new QueryClient();
    leaveTraces(queryClient);
    const toSignIn = vi.fn();
    const result = await signOutEverywhere({ queryClient, toSignIn, request: () => Promise.reject(new TypeError("Failed to fetch")) });

    expect(result).toEqual({ ok: false, error: "Failed to fetch" });
    expect(toSignIn).not.toHaveBeenCalled();
    expect(isSigningOut()).toBe(false);
    expect(useStudioStore.getState().user?.id).toBe("usr_1");
    expect(useStudioStore.getState().projects).toHaveLength(1);
    expect(queryClient.getQueryData(["p", "acme-saas", "revisions"])).toEqual([{ revision: 2 }]);
    expect(rememberedPlace("acme-saas", "org_a", "workflows")).toBeDefined();
    expect(sessionStorage.getItem("studio:proposalOps:acme-saas:prop_1")).toBe("[]");
    expect(localStorage.getItem("px_studio_data_browser_ws_acme-saas")).toBe("ws_alpha");
  });

  it("calls Better Auth's sign-out and treats a 5xx as not signed out", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ message: "boom" }), { status: 500 }));
    const result = await signOutEverywhere({ queryClient: null, toSignIn: vi.fn() });
    expect(result).toEqual({ ok: false, error: "boom" });
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/sign-out", expect.objectContaining({ method: "POST", credentials: "include" }));
    expect(useStudioStore.getState().user?.id).toBe("usr_1");
  });

  it("a second click while one runs shares it: one request", async () => {
    let release: () => void = () => undefined;
    const request = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const first = signOutEverywhere({ queryClient: null, toSignIn: vi.fn(), request });
    const second = signOutEverywhere({ queryClient: null, toSignIn: vi.fn(), request });
    release();
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("closes the live project WebSocket", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
    const sockets: Array<{ url: string; close: ReturnType<typeof vi.fn> }> = [];
    class FakeSocket {
      url: string;
      close = vi.fn();
      constructor(url: string) {
        this.url = url;
        sockets.push(this);
      }
      addEventListener() {}
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    function Live() {
      useLiveProjectSync(true, { proposals: false });
      return null;
    }
    render(<Live />);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toContain("/api/projects/acme-saas/ws");
    act(() => wipeClientState(null));
    expect(sockets[0]!.close).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

describe("Sign out in the shell", () => {
  let unregister: () => void = () => undefined;
  beforeEach(() => {
    signedIn();
    unregister = registerStudioNavigator(() => undefined);
  });
  afterEach(() => unregister());

  function renderShell(queryClient: QueryClient) {
    render(
      <QueryClientProvider client={queryClient}>
        <StudioShell />
      </QueryClientProvider>,
    );
  }

  it("when the server does not sign out, keeps the user signed in and says so in a toast with Retry", async () => {
    let fail = true;
    const signOutCalls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/auth/sign-out") {
        signOutCalls.push(url);
        if (fail) throw new TypeError("Failed to fetch");
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(["p", "acme-saas", "revisions"], [{ revision: 2 }]);
    renderShell(queryClient);
    const user = userEvent.setup();

    const menu = await openMenu("account-menu-trigger");
    await user.click(within(menu).getByTestId("account-sign-out"));
    expect(await screen.findByText("Couldn't sign out")).toBeTruthy();
    expect(screen.getByText("You're still signed in. Check your connection and try again.")).toBeTruthy();
    expect(useStudioStore.getState().user?.id).toBe("usr_1");
    expect(screen.getByTestId("studio-topbar")).toBeTruthy();
    expect(queryClient.getQueryData(["p", "acme-saas", "revisions"])).toBeDefined();

    // Retry, now that the server answers: signed out, everything wiped.
    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(useStudioStore.getState().user).toBeNull());
    expect(signOutCalls).toHaveLength(2);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });
});
