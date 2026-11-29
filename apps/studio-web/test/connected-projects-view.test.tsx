// Story 2.14: the Connected screen. A made-up app (`https://shop.example`) whose stubbed status says auth: brick and
// wallet: shadow: the timeline shows auth "on bricks since" its first brick hour with brick and app error rates, wallet
// as shadow, and the bricks it uses linked to the catalog. Error states, the add form and keyboard reach are covered.
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createStudioQueryClient } from "../src/api.ts";
import type { ConnectedProjectOverview, ConnectedProjectSummary } from "../src/api.ts";
import { ConnectedProjectsView } from "../src/components/ConnectedProjectsView.tsx";
import { useStudioStore } from "../src/store.ts";
import type { StudioOrgRole } from "../src/types.ts";

const project: ConnectedProjectSummary = {
  id: "cpj_shop",
  orgId: "org_acme",
  name: "Shop",
  baseUrl: "https://shop.example",
  statusKeyHint: "••••9c21",
  tokenRef: "tok_ref_1",
  dataset: "shop_route_handlers",
  createdBy: "usr_owner",
  createdAt: "2026-11-28T09:00:00.000Z",
};

function overview(overrides: Partial<ConnectedProjectOverview> = {}): ConnectedProjectOverview {
  return {
    project,
    window: "7d",
    status: {
      version: 1,
      project: "shop",
      generatedAt: "2026-11-28T10:00:00.000Z",
      bricks: [
        { id: "core-auth", version: "1.0.0" },
        { id: "made-up-brick", version: "0.1.0" },
      ],
      switch: { variable: "ROUTE_SWITCH", groups: { auth: "brick", wallet: "shadow" } },
      shadow: [{ group: "wallet", exact: true, compared: 40, differing: 0, checkedAt: "2026-11-28T09:55:00.000Z" }],
    },
    traffic: {
      window: "7d",
      groups: [
        { group: "auth", handlers: { app: { total: 100, errors: 10 }, brick: { total: 900, errors: 9 }, shadow: { total: 0, errors: 0 } } },
        { group: "wallet", handlers: { app: { total: 0, errors: 0 }, brick: { total: 0, errors: 0 }, shadow: { total: 400, errors: 0 } } },
      ],
    },
    timeline: [
      { group: "auth", state: "brick", since: "2026-11-20T09:00:00.000Z" },
      {
        group: "wallet",
        state: "shadow",
        since: "2026-11-26T13:00:00.000Z",
        shadow: { group: "wallet", exact: true, compared: 40, differing: 0, checkedAt: "2026-11-28T09:55:00.000Z" },
      },
    ],
    ...overrides,
  };
}

let projects: ConnectedProjectSummary[] = [];
let overviewBody: ConnectedProjectOverview = overview();
const requests: Array<{ method: string; url: string; body?: any }> = [];
const tokenRow = (tokenRef: string, accountName: string, status: "active" | "revoked", last4: string) => ({
  tokenRef,
  orgId: "org_acme",
  accountId: "a".repeat(32),
  accountName,
  tokenLast4: last4,
  scopes: [] as string[],
  status,
  createdAt: "x",
  lastVerifiedAt: null,
});
let orgTokens: Array<ReturnType<typeof tokenRow>> = [];
let tokensFail = false;

function setRole(role: StudioOrgRole) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_owner", email: "owner@example.com", name: "Owner" },
    orgs: [{ id: "org_acme", slug: "acme", name: "Acme Labs", role }],
    activeOrgId: "org_acme",
    activeProjectId: "acme-billing",
  });
}

function renderView() {
  return render(
    <QueryClientProvider client={createStudioQueryClient()}>
      <ConnectedProjectsView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  projects = [project];
  orgTokens = [tokenRow("tok_ref_1", "Main", "active", "abcd"), tokenRow("tok_ref_old", "Old", "revoked", "zzzz")];
  overviewBody = overview();
  requests.length = 0;
  tokensFail = false;
  setRole("owner");
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, url, body });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/cloudflare-tokens") && method === "POST") {
      const saved = tokenRow("tok_ref_analytics", body.accountName ?? "Analytics", "active", String(body.token).slice(-4));
      orgTokens = [saved, ...orgTokens];
      return json(saved, 201);
    }
    if (url.endsWith("/cloudflare-tokens")) {
      if (tokensFail) return json({ error: { code: "TOKENS_DOWN", message: "Cloudflare tokens could not be listed" } }, 500);
      return json({ tokens: orgTokens });
    }
    if (url.includes("/overview")) return json(overviewBody);
    if (url.endsWith("/connected-projects") && method === "POST") {
      if (body.dataset === "taken") return json({ error: { code: "INVALID_DATASET", message: "dataset must be lower-case letters" } }, 400);
      const created = { ...project, id: "cpj_new", name: body.name, baseUrl: body.baseUrl, dataset: body.dataset, tokenRef: body.tokenRef };
      projects = [created, ...projects];
      return json(created, 201);
    }
    if (url.endsWith("/connected-projects")) return json({ orgId: "org_acme", projects });
    if (method === "PATCH") {
      if (body.statusKey === "refused key")
        return json({ error: { code: "INVALID_STATUS_KEY", message: "statusKey must be 1 to 512 visible ASCII characters" } }, 400);
      const id = url.split("/").pop();
      const current = projects.find((p) => p.id === id)!;
      const updated = {
        ...current,
        ...(body.statusKey ? { statusKeyHint: `••••${String(body.statusKey).slice(-4)}` } : {}),
        ...(body.tokenRef ? { tokenRef: body.tokenRef } : {}),
      };
      projects = projects.map((p) => (p.id === id ? updated : p));
      return json(updated);
    }
    if (method === "DELETE") {
      projects = projects.filter((p) => !url.endsWith(p.id));
      return json({ ok: true });
    }
    return json({ error: { code: "NOT_FOUND", message: "not found" } }, 404);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Connected projects view", () => {
  test("the timeline: auth on bricks since its first brick hour with brick and app error rates, wallet shadow, bricks linked to the catalog", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-open-cpj_shop"));

    const authRow = await screen.findByTestId("connected-timeline-row-auth");
    expect(within(authRow).getByTestId("connected-state-auth").textContent).toBe("On bricks");
    expect(within(authRow).getByTestId("connected-since-auth").textContent).toBe("On bricks since 2026-11-20 09:00 UTC");
    expect(within(authRow).getByTestId("connected-errors-brick-auth").textContent).toBe("brick 1.0%");
    expect(within(authRow).getByTestId("connected-errors-app-auth").textContent).toBe("app 10%");
    expect(within(authRow).getByTestId("connected-share-auth").textContent).toContain("brick 90%");

    const walletRow = screen.getByTestId("connected-timeline-row-wallet");
    expect(within(walletRow).getByTestId("connected-state-wallet").textContent).toBe("Shadow");
    expect(within(walletRow).getByTestId("connected-shadow-wallet").textContent).toContain("exact over 40 compared");

    // A brick the catalog knows is a link into it; one it does not is plain text.
    const link = screen.getByTestId("connected-brick-link-core-auth");
    expect(link.textContent).toBe("core-auth@1.0.0");
    expect(screen.getByTestId("connected-brick-made-up-brick").textContent).toBe("made-up-brick@0.1.0");
    fireEvent.click(link);
    expect(useStudioStore.getState().activeNav).toBe("bricks");
    expect(useStudioStore.getState().selection).toEqual({ kind: "brick", id: "core-auth" });

    // Only Studio's own API was called; the app's URL never.
    expect(requests.every((r) => r.url.startsWith("/api/"))).toBe(true);
    expect(requests.some((r) => r.url.includes("shop.example"))).toBe(false);
  });

  test("window switch and manual refresh refetch the overview", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-open-cpj_shop"));
    await screen.findByTestId("connected-timeline");
    fireEvent.click(screen.getByTestId("connected-window-30d"));
    await waitFor(() => expect(requests.some((r) => r.url.includes("window=30d"))).toBe(true));
    await waitFor(() => expect((screen.getByTestId("connected-refresh") as HTMLButtonElement).disabled).toBe(false));
    const before = requests.filter((r) => r.url.includes("/overview")).length;
    fireEvent.click(screen.getByTestId("connected-refresh"));
    await waitFor(() => expect(requests.filter((r) => r.url.includes("/overview")).length).toBe(before + 1));
  });

  test("status unavailable and analytics forbidden show their messages, with the rest still rendered", async () => {
    overviewBody = overview({
      status: { error: "STATUS_UNAVAILABLE" },
      traffic: { error: "ANALYTICS_FORBIDDEN" },
      timeline: [{ group: "auth", state: "unknown", since: null }],
    });
    renderView();
    fireEvent.click(await screen.findByTestId("connected-open-cpj_shop"));
    expect((await screen.findByTestId("connected-status-error")).textContent).toContain("status endpoint did not answer");
    expect(screen.getByTestId("connected-traffic-error").textContent).toContain("Account Analytics: Read");
    expect(screen.getByTestId("connected-state-auth").textContent).toBe("Unknown");
  });

  test("add: the token picker lists active vault tokens only; the key is sent once to Studio and the new project opens", async () => {
    renderView();
    const tokenSelect = (await screen.findByTestId("connected-input-token")) as HTMLSelectElement;
    await waitFor(() => expect(tokenSelect.value).toBe("tok_ref_1"));
    expect([...tokenSelect.options].map((o) => o.value)).toEqual(["tok_ref_1"]);

    fireEvent.change(screen.getByTestId("connected-input-name"), { target: { value: "Shop 2" } });
    fireEvent.change(screen.getByTestId("connected-input-base-url"), { target: { value: "https://shop2.example" } });
    fireEvent.change(screen.getByTestId("connected-input-status-key"), { target: { value: "a-made-up-status-key-123" } });
    fireEvent.change(screen.getByTestId("connected-input-dataset"), { target: { value: "shop2_handlers" } });
    fireEvent.submit(screen.getByTestId("connected-add-form"));

    await screen.findByTestId("connected-project-cpj_new");
    const post = requests.find((r) => r.method === "POST");
    expect(post?.url).toBe("/api/orgs/org_acme/connected-projects");
    expect(post?.body).toEqual({
      name: "Shop 2",
      baseUrl: "https://shop2.example",
      statusKey: "a-made-up-status-key-123",
      tokenRef: "tok_ref_1",
      dataset: "shop2_handlers",
    });
    expect((screen.getByTestId("connected-input-status-key") as HTMLInputElement).value).toBe("");
    expect(screen.getByTestId("connected-open-cpj_new").getAttribute("aria-pressed")).toBe("true");
  });

  test("add: a refusal from Studio is shown as an alert", async () => {
    renderView();
    await waitFor(() => expect((screen.getByTestId("connected-input-token") as HTMLSelectElement).value).toBe("tok_ref_1"));
    fireEvent.change(screen.getByTestId("connected-input-name"), { target: { value: "X" } });
    fireEvent.change(screen.getByTestId("connected-input-base-url"), { target: { value: "https://x.example" } });
    fireEvent.change(screen.getByTestId("connected-input-status-key"), { target: { value: "k" } });
    fireEvent.change(screen.getByTestId("connected-input-dataset"), { target: { value: "taken" } });
    fireEvent.submit(screen.getByTestId("connected-add-form"));
    const alert = await screen.findByTestId("connected-add-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("dataset must be lower-case letters");
  });

  test("with no token, the screen saves a least-privilege analytics token with the plain route: never verify-and-save, no deploy environment", async () => {
    orgTokens = [];
    renderView();
    expect((await screen.findByTestId("connected-no-tokens")).textContent).toContain("Account Analytics: Read");
    expect(screen.queryByTestId("connected-open-cf-modal")).toBeNull();
    fireEvent.change(screen.getByTestId("connected-token-account-id"), { target: { value: "c".repeat(32) } });
    fireEvent.change(screen.getByTestId("connected-token-account-name"), { target: { value: "Analytics" } });
    fireEvent.change(screen.getByTestId("connected-token-value"), { target: { value: "made-up-analytics-token-9911" } });
    fireEvent.submit(screen.getByTestId("connected-token-form"));

    const select = screen.getByTestId("connected-input-token") as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("tok_ref_analytics"));
    const tokenPost = requests.find((r) => r.method === "POST" && r.url.endsWith("/cloudflare-tokens"));
    expect(tokenPost?.url).toBe("/api/orgs/org_acme/cloudflare-tokens");
    expect(tokenPost?.body).toMatchObject({ accountId: "c".repeat(32), accountName: "Analytics", token: "made-up-analytics-token-9911" });

    fireEvent.change(screen.getByTestId("connected-input-name"), { target: { value: "Shop 3" } });
    fireEvent.change(screen.getByTestId("connected-input-base-url"), { target: { value: "https://shop3.example" } });
    fireEvent.change(screen.getByTestId("connected-input-status-key"), { target: { value: "a-made-up-status-key-456" } });
    fireEvent.change(screen.getByTestId("connected-input-dataset"), { target: { value: "shop3_handlers" } });
    fireEvent.submit(screen.getByTestId("connected-add-form"));
    await screen.findByTestId("connected-project-cpj_new");
    expect(requests.find((r) => r.method === "POST" && r.url.endsWith("/connected-projects"))?.body.tokenRef).toBe("tok_ref_analytics");

    expect(requests.some((r) => r.url.includes("verify-and-save"))).toBe(false);
    expect(requests.some((r) => r.url.includes("/environments"))).toBe(false);
  });

  test("replace key: write-only, sends only the new key, shows the new hint, and the project stays", async () => {
    renderView();
    const toggle = await screen.findByTestId("connected-replace-cpj_shop");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const keyInput = screen.getByTestId("connected-replace-status-key-cpj_shop") as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");
    fireEvent.change(keyInput, { target: { value: "a-made-up-rotated-key-w999" } });
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));

    await waitFor(() => expect(screen.getByTestId("connected-replace-saved-cpj_shop").textContent).toBe("Replaced. Key on file: ••••w999."));
    const patch = requests.find((r) => r.method === "PATCH");
    expect(patch?.url).toBe("/api/orgs/org_acme/connected-projects/cpj_shop");
    expect(patch?.body).toEqual({ statusKey: "a-made-up-rotated-key-w999" });
    expect((screen.getByTestId("connected-replace-status-key-cpj_shop") as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(screen.getByTestId("connected-project-cpj_shop").textContent).toContain("key ••••w999"));
    expect(requests.some((r) => r.method === "DELETE" || (r.method === "POST" && r.url.endsWith("/connected-projects")))).toBe(false);
  });

  test("replace token: lists active vault tokens, analytics-only first and labelled, marks the current one, and sends only the chosen reference", async () => {
    orgTokens = [...orgTokens, { ...tokenRow("tok_ref_2", "Rotated", "active", "ef01"), scopes: ["analytics:read"] }];
    renderView();
    fireEvent.click(await screen.findByTestId("connected-replace-cpj_shop"));
    const select = screen.getByTestId("connected-replace-token-cpj_shop") as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.value)).toEqual(["", "tok_ref_2", "tok_ref_1"]));
    expect(select.value).toBe("");
    expect(select.options[1]!.textContent).toBe("Rotated (…ef01) · analytics only");
    expect(select.options[2]!.textContent).toBe("Main (…abcd) (current)");
    fireEvent.change(select, { target: { value: "tok_ref_2" } });
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));
    await waitFor(() => expect(requests.some((r) => r.method === "PATCH")).toBe(true));
    expect(requests.find((r) => r.method === "PATCH")?.body).toEqual({ tokenRef: "tok_ref_2" });
    await waitFor(() => expect(screen.getByTestId("connected-replace-saved-cpj_shop").textContent).toBe("Replaced. Key on file: ••••9c21."));
  });

  test("replace with nothing entered asks for a value and sends nothing; a refusal from Studio is an alert", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-replace-cpj_shop"));
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));
    expect((await screen.findByTestId("connected-replace-empty-cpj_shop")).getAttribute("role")).toBe("alert");
    expect(requests.some((r) => r.method === "PATCH")).toBe(false);

    fireEvent.change(screen.getByTestId("connected-replace-status-key-cpj_shop"), { target: { value: "refused key" } });
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));
    const alert = await screen.findByTestId("connected-replace-error-cpj_shop");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("1 to 512 visible ASCII characters");
    expect(screen.queryByTestId("connected-replace-empty-cpj_shop")).toBeNull();
  });

  test("the empty-form alert clears once a key is typed or a token chosen", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-replace-cpj_shop"));
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));
    await screen.findByTestId("connected-replace-empty-cpj_shop");
    fireEvent.change(screen.getByTestId("connected-replace-status-key-cpj_shop"), { target: { value: "x" } });
    expect(screen.queryByTestId("connected-replace-empty-cpj_shop")).toBeNull();

    fireEvent.change(screen.getByTestId("connected-replace-status-key-cpj_shop"), { target: { value: "" } });
    fireEvent.submit(screen.getByTestId("connected-replace-form-cpj_shop"));
    await screen.findByTestId("connected-replace-empty-cpj_shop");
    await waitFor(() => expect((screen.getByTestId("connected-replace-token-cpj_shop") as HTMLSelectElement).options.length).toBe(2));
    fireEvent.change(screen.getByTestId("connected-replace-token-cpj_shop"), { target: { value: "tok_ref_1" } });
    expect(screen.queryByTestId("connected-replace-empty-cpj_shop")).toBeNull();
  });

  test("a token list that fails to load shows its error in the replace form", async () => {
    tokensFail = true;
    renderView();
    fireEvent.click(await screen.findByTestId("connected-replace-cpj_shop"));
    const alert = await screen.findByTestId("connected-replace-tokens-error-cpj_shop", {}, { timeout: 5_000 });
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Cloudflare tokens could not be listed");
  });

  test("both status-key fields ask password managers not to fill or save them", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-replace-cpj_shop"));
    for (const testId of ["connected-input-status-key", "connected-replace-status-key-cpj_shop"]) {
      const el = screen.getByTestId(testId);
      expect(el.getAttribute("autocomplete")).toBe("new-password");
      expect(el.getAttribute("data-1p-ignore")).toBe("true");
      expect(el.getAttribute("data-lpignore")).toBe("true");
    }
  });

  test("a revoked token or an unreadable key points to Replace key or token, not to removing the project", async () => {
    overviewBody = overview({ status: { error: "STATUS_KEY_UNREADABLE" }, traffic: { error: "TOKEN_UNAVAILABLE" } });
    renderView();
    fireEvent.click(await screen.findByTestId("connected-open-cpj_shop"));
    expect((await screen.findByTestId("connected-status-error")).textContent).toContain("Replace key or token");
    expect(screen.getByTestId("connected-traffic-error").textContent).toContain("Replace key or token");
    expect(screen.getByTestId("connected-traffic-error").textContent).not.toMatch(/remove the project/i);
  });

  test("remove asks for confirmation, then removes", async () => {
    renderView();
    fireEvent.click(await screen.findByTestId("connected-remove-cpj_shop"));
    fireEvent.click(screen.getByTestId("connected-remove-confirm-cpj_shop"));
    await screen.findByTestId("connected-list-empty");
    expect(requests.some((r) => r.method === "DELETE" && r.url === "/api/orgs/org_acme/connected-projects/cpj_shop")).toBe(true);
  });

  test("a viewer sees the list but no add form, no remove and no overview", async () => {
    setRole("viewer");
    renderView();
    fireEvent.click(await screen.findByTestId("connected-open-cpj_shop"));
    expect(screen.getByTestId("connected-overview-forbidden")).toBeTruthy();
    expect(screen.queryByTestId("connected-add")).toBeNull();
    expect(screen.queryByTestId("connected-remove-cpj_shop")).toBeNull();
    expect(screen.queryByTestId("connected-replace-cpj_shop")).toBeNull();
    expect(requests.some((r) => r.url.includes("/overview"))).toBe(false);
  });

  test("every control is a native, labelled, keyboard-reachable element", async () => {
    renderView();
    await screen.findByTestId("connected-open-cpj_shop");
    for (const testId of [
      "connected-input-name",
      "connected-input-base-url",
      "connected-input-status-key",
      "connected-input-dataset",
      "connected-input-token",
    ]) {
      const el = screen.getByTestId(testId);
      expect(el.getAttribute("tabindex")).not.toBe("-1");
      expect(el.id).toBeTruthy();
      expect(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)).toBeTruthy();
    }
    for (const testId of ["connected-open-cpj_shop", "connected-remove-cpj_shop", "connected-replace-cpj_shop", "connected-add-submit"]) {
      expect(screen.getByTestId(testId).tagName).toBe("BUTTON");
    }
    fireEvent.click(screen.getByTestId("connected-replace-cpj_shop"));
    for (const testId of ["connected-replace-status-key-cpj_shop", "connected-replace-token-cpj_shop"]) {
      const el = screen.getByTestId(testId);
      expect(el.getAttribute("tabindex")).not.toBe("-1");
      expect(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)).toBeTruthy();
    }
    expect(screen.getByTestId("connected-replace-submit-cpj_shop").tagName).toBe("BUTTON");
  });
});
