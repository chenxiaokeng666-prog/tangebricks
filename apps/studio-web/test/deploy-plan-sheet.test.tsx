// Story 11.3: the deploy plan sheet. The plan's counts, the "Before you deploy" checks from the plan response with a
// missing secret's inline add, the Cloudflare token line from the tokens API (its last real check, Re-check) and none for
// the sandbox, what changes and the SQL, the deploy's progress, the hand-off to the full plan, the error state, and the
// role checks.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VIEW } from "../src/navigation.ts";
import { PLAN_SHEET_COPY } from "../src/copy/deploys.ts";
import { DeployPlanSheet } from "../src/pages/deploys/plan-sheet.tsx";
import type { DeployPlanSheetProps } from "../src/pages/deploys/plan-sheet.tsx";
import { useStudioStore } from "../src/store.ts";

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

function planBody(overrides: Record<string, unknown> = {}) {
  return {
    project: "acme",
    orgId: "org_1",
    envName: "preview",
    revision: 9,
    deployedRev: 7,
    action: "update",
    worker: { scriptName: "px-acme-preview", currentBuildHash: "old0000000000", nextBuildHash: "new0123456789ab", changed: true },
    d1: {
      databaseName: "px-acme-db",
      createDatabase: false,
      pendingMigrations: ["0002_invoices.sql"],
      pendingMigrationSql: { "0002_invoices.sql": "CREATE TABLE invoices (id TEXT PRIMARY KEY);" },
      destructiveWarnings: [],
    },
    queues: [],
    cronTriggers: { currentCrons: [], nextCrons: [], schedulesCount: 0, changed: false },
    workflows: [{ workflowName: "low-balance", className: "LowBalance", action: "create" }],
    secrets: [{ name: "STRIPE_SECRET_KEY", requiredByBrick: "checkout-gateway", status: "missing" }],
    blockers: [{ code: "MISSING_REQUIRED_SECRETS", message: "m", remediation: "r" }],
    preflight: {
      tokenPermissions: { ok: true, accountId: "acct", accountName: "Acme", tokenRef: "tok_1", scopes: [] },
      readiness: { ok: true, ready: true, issues: [] },
      secrets: { ok: false, items: [] },
    },
    environment: { envName: "preview", target: { type: "byoc", accountId: "acct", tokenRef: "tok_1", envName: "preview" } },
    ...overrides,
  };
}

const TOKENS = {
  orgId: "org_1",
  tokens: [
    {
      tokenRef: "tok_1",
      orgId: "org_1",
      accountId: "acct",
      accountName: "Acme",
      tokenLast4: "4411",
      scopes: [],
      status: "active",
      createdAt: iso(600),
      lastVerifiedAt: iso(5),
    },
  ],
};

type Handler = (body: unknown) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let routes: Record<string, Handler> = {};
let calls: Array<{ method: string; path: string; body: unknown }> = [];
const fetchBefore = globalThis.fetch;

function route(method: string, path: string, handler: Handler | unknown, status = 200) {
  routes[`${method} ${path}`] = typeof handler === "function" ? (handler as Handler) : () => ({ status, body: handler });
}

function signIn(role: "owner" | "viewer") {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "asha@example.com", name: "Asha" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    projects: [{ project: "acme", orgId: "org_1", revision: 9, semanticHash: "h", updatedAt: iso(0) }],
    activeProjectId: "acme",
    currentRevision: 9,
    activeNav: "deploys",
    view: { ...DEFAULT_VIEW },
  });
}

function renderSheet(props: Partial<DeployPlanSheetProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const all: DeployPlanSheetProps = {
    open: true,
    project: "acme",
    orgId: "org_1",
    envName: "preview",
    onClose: vi.fn(),
    onOpenFullPlan: vi.fn(),
    onFix: vi.fn(),
    ...props,
  };
  render(
    <QueryClientProvider client={client}>
      <DeployPlanSheet {...all} />
    </QueryClientProvider>,
  );
  return all;
}

beforeEach(() => {
  routes = {};
  calls = [];
  route("POST", "/api/projects/acme/environments/preview/plan", planBody());
  route("GET", "/api/orgs/org_1/cloudflare-tokens", TOKENS);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://studio.test");
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, body });
    const handler = routes[`${method} ${url.pathname}`];
    if (!handler) return new Promise<Response>(() => {});
    const answer = await handler(body);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = fetchBefore;
});

const sheet = () => screen.getByTestId("deploy-plan-sheet");
const isDisabled = (el: HTMLElement) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";

describe("Deploy plan sheet (story 11.3)", () => {
  it("shows the counts, the checks from the plan, the token's last real check, what changes and the SQL", async () => {
    signIn("owner");
    renderSheet();
    expect(screen.getByRole("status", { name: "Working out the deploy plan" })).toBeDefined();
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("ready"));

    const counts = screen.getByTestId("deploy-plan-counts");
    expect(within(counts).getByText("Will create").nextElementSibling?.textContent).toContain("1");
    expect(within(counts).getByText("Will change").nextElementSibling?.textContent).toContain("2");
    expect(within(counts).getByText("Will remove").nextElementSibling?.textContent).toContain("0");

    const secret = screen.getByTestId("deploy-plan-check-secret-STRIPE_SECRET_KEY");
    expect(secret.textContent).toContain("The checkout-gateway brick needs the secret STRIPE_SECRET_KEY.");
    expect(secret.textContent).toContain("Missing");
    expect(sheet().textContent).not.toContain("MISSING_REQUIRED_SECRETS");

    const token = await screen.findByTestId("deploy-plan-token-line");
    expect(token.textContent).toContain("The Cloudflare token for Acme (ending 4411) works.");
    expect(token.textContent).toContain("Last checked 5 min ago");
    expect(sheet().textContent).not.toContain("4/4");

    const plan = screen.getByRole("region", { name: "The deploy plan" });
    expect(plan.textContent).toContain("px-acme-preview");
    expect(plan.textContent).toContain("low-balance");
    expect(within(plan).getByLabelText("SQL of 0002_invoices.sql").textContent).toContain("CREATE TABLE invoices");

    // Blocked: the footer says why, and Deploy says so too.
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Fix the checks marked Blocked or Missing to deploy");
    expect(isDisabled(screen.getByTestId("deploy-plan-deploy"))).toBe(true);
  });

  it("adds a missing secret inline, then plans again", async () => {
    signIn("owner");
    const meta = (ref: string) => ({
      id: ref,
      ref,
      kind: "brick_secret",
      label: "STRIPE_SECRET_KEY",
      appOrBrick: "checkout-gateway",
      envScope: "all",
      keyHint: "only",
      status: "valid",
      usedBy: [],
      updatedAt: iso(0),
    });
    let secrets: Array<ReturnType<typeof meta>> = [];
    route("GET", "/api/projects/acme/secrets", () => ({ status: 200, body: { secrets } }));
    route("POST", "/api/projects/acme/secrets", (body: unknown) => {
      secrets = [meta((body as { ref: string }).ref)];
      route(
        "POST",
        "/api/projects/acme/environments/preview/plan",
        planBody({ secrets: [{ name: "STRIPE_SECRET_KEY", requiredByBrick: "checkout-gateway", status: "present" }], blockers: [] }),
      );
      return { status: 200, body: { ok: true, secret: secrets[0] } };
    });
    renderSheet();
    const input = await screen.findByTestId("deploy-plan-secret-input-STRIPE_SECRET_KEY");
    fireEvent.change(input, { target: { value: "sk_test_example_only" } });
    fireEvent.click(screen.getByTestId("deploy-plan-secret-save-STRIPE_SECRET_KEY"));
    await waitFor(() => expect(screen.getByTestId("deploy-plan-check-secret-STRIPE_SECRET_KEY").textContent).toContain("is set"));
    const saved = calls.find((c) => c.method === "POST" && c.path === "/api/projects/acme/secrets")!;
    expect(saved.body).toMatchObject({
      ref: "sec_stripe_secret_key",
      kind: "brick_secret",
      appOrBrick: "checkout-gateway",
      bindTarget: { targetKind: "brick", targetId: "checkout-gateway", secretName: "STRIPE_SECRET_KEY" },
    });
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview.");
  });

  it("re-checks the token with Cloudflare and shows the new check", async () => {
    signIn("owner");
    route("POST", "/api/orgs/org_1/cloudflare-tokens/tok_1/recheck", () => {
      route("GET", "/api/orgs/org_1/cloudflare-tokens", { ...TOKENS, tokens: [{ ...TOKENS.tokens[0], lastVerifiedAt: iso(0) }] });
      return { status: 200, body: { ok: true, token: TOKENS.tokens[0], verification: { ok: true, missingPermissionLabels: [] } } };
    });
    renderSheet();
    fireEvent.click(await screen.findByTestId("deploy-plan-token-recheck"));
    await waitFor(() => expect(screen.getByTestId("deploy-plan-token-line").textContent).toContain("Last checked just now"));
  });

  it("deploys and shows the progress, then the server's steps", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    route("POST", "/api/projects/acme/environments/preview/deploy", async () => {
      await gate;
      return {
        status: 200,
        body: {
          ok: true,
          deployId: "dep_1",
          envName: "preview",
          revision: 9,
          noChanges: false,
          steps: [
            {
              stepOrder: 1,
              stepName: "worker_bundle",
              resourceKind: "worker",
              resourceName: "px-acme-preview",
              action: "update",
              status: "succeeded",
              summary: "",
              timestamp: "",
              durationMs: 900,
            },
          ],
          deployment: { url: "https://px-acme-preview.example.workers.dev", buildHash: "new" },
        },
      };
    });
    const updated = vi.fn();
    window.addEventListener("studio:environments-updated", updated);
    renderSheet();
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview."));
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("deploying"));
    expect(screen.getByTestId("deploy-plan-progress").textContent).toContain("Running");
    release();
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("deployed"));
    const progress = screen.getByTestId("deploy-plan-progress");
    expect(progress.textContent).toContain("Upload your app");
    expect(progress.textContent).toContain("Preview now runs revision r9.");
    expect(updated).toHaveBeenCalled();
    expect(screen.queryByTestId("deploy-plan-deploy")).toBeNull();
    expect(screen.getByTestId("deploy-plan-cancel").textContent).toBe("Close");
    window.removeEventListener("studio:environments-updated", updated);
  });

  it("shows a refused deploy as a failed step in plain words, and plans again", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    route("POST", "/api/projects/acme/environments/preview/deploy", { ok: false, error: { code: "CLOUDFLARE_UNREACHABLE", message: "upstream 502" } }, 502);
    renderSheet();
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview."));
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("failed"));
    const progress = screen.getByTestId("deploy-plan-progress");
    expect(progress.textContent).toContain("Cloudflare didn't answer.");
    expect(progress.textContent).not.toMatch(/^CLOUDFLARE_UNREACHABLE/);
    fireEvent.click(within(progress).getByRole("button", { name: "Plan again" }));
    await waitFor(() => expect(screen.queryByTestId("deploy-plan-progress")).toBeNull());
  });

  it("after a refusal, Deploy waits for Plan again, which uses the plan the refusal carried", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    route(
      "POST",
      "/api/projects/acme/environments/preview/deploy",
      { ok: false, error: { code: "CLOUDFLARE_UNREACHABLE", message: "upstream 502" }, plan: planBody({ secrets: [], blockers: [], revision: 10 }) },
      502,
    );
    renderSheet();
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview."));
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("failed"));
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("The last deploy didn't finish. Plan again before you deploy");
    expect(isDisabled(screen.getByTestId("deploy-plan-deploy"))).toBe(true);
    const plansBefore = calls.filter((c) => c.path.endsWith("/plan")).length;
    fireEvent.click(within(screen.getByTestId("deploy-plan-progress")).getByRole("button", { name: "Plan again" }));
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r10 to Preview."));
    expect(calls.filter((c) => c.path.endsWith("/plan")).length).toBe(plansBefore);
    expect(isDisabled(screen.getByTestId("deploy-plan-deploy"))).toBe(false);
  });

  it("a deploy left running by a closed sheet shows in the next one, which can't start a second", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    route("POST", "/api/projects/acme/environments/preview/deploy", async () => {
      await gate;
      return {
        status: 200,
        body: { ok: true, deployId: "dep_1", envName: "preview", revision: 9, noChanges: false, steps: [], deployment: { url: "u", buildHash: "b" } },
      };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props: DeployPlanSheetProps = {
      open: true,
      project: "acme",
      orgId: "org_1",
      envName: "preview",
      onClose: vi.fn(),
      onOpenFullPlan: vi.fn(),
      onFix: vi.fn(),
    };
    const view = render(
      <QueryClientProvider client={client}>
        <DeployPlanSheet key="first" {...props} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview."));
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("deploying"));
    // closed mid-deploy (the shell unmounts it), then opened again
    view.rerender(<QueryClientProvider client={client}>{null}</QueryClientProvider>);
    view.rerender(
      <QueryClientProvider client={client}>
        <DeployPlanSheet key="second" {...props} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("deploying"));
    expect(screen.getByTestId("deploy-plan-progress").textContent).toContain("Running");
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe(PLAN_SHEET_COPY.deployingReason);
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    expect(calls.filter((c) => c.path.endsWith("/deploy"))).toHaveLength(1);
    release();
    await waitFor(() => expect(sheet().getAttribute("data-state")).not.toBe("deploying"));
    expect(calls.filter((c) => c.path.endsWith("/deploy"))).toHaveLength(1);
  });

  it("hands an unacknowledged major upgrade to the full plan", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", { error: { code: "UPGRADE_MAJOR_REQUIRES_ACK", message: "ack" } }, 409);
    const props = renderSheet();
    const callout = await screen.findByTestId("deploy-plan-full-plan-callout");
    expect(callout.textContent).toContain("This deploy includes a major brick upgrade.");
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("This deploy needs the full plan");
    fireEvent.click(within(callout).getByRole("button", { name: "Open the full plan" }));
    expect(props.onOpenFullPlan).toHaveBeenCalledWith("preview");
  });

  it("hands a deploy refused for a major upgrade to the full plan", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    route("POST", "/api/projects/acme/environments/preview/deploy", { ok: false, error: { code: "UPGRADE_MAJOR_REQUIRES_ACK", message: "ack" } }, 422);
    const props = renderSheet();
    await waitFor(() => expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Deploys revision r9 to Preview."));
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    const callout = await screen.findByTestId("deploy-plan-full-plan-callout");
    expect(screen.queryByTestId("deploy-plan-progress")).toBeNull();
    fireEvent.click(within(callout).getByRole("button", { name: "Open the full plan" }));
    expect(props.onOpenFullPlan).toHaveBeenCalledWith("preview");
  });

  it("shows a refused plan in plain words with Try again", async () => {
    signIn("owner");
    route("POST", "/api/projects/acme/environments/preview/plan", { error: { code: "DEPLOY_TARGET_NOT_CONNECTED", message: "no target" } }, 400);
    renderSheet();
    const error = await screen.findByTestId("deploy-plan-error");
    expect(error.textContent).toContain("No Cloudflare account is connected for this environment.");
    expect(within(error).getByRole("button", { name: "Try again" })).toBeDefined();
  });

  it("opens a readiness need's fix", async () => {
    signIn("owner");
    route(
      "POST",
      "/api/projects/acme/environments/preview/plan",
      planBody({
        secrets: [],
        blockers: [{ code: "READINESS_NOT_READY", message: "m", remediation: "r" }],
        preflight: {
          tokenPermissions: { ok: true, accountId: "acct", accountName: "Acme", tokenRef: "tok_1", scopes: [] },
          readiness: { ok: false, ready: false, issues: [{ code: "INVALID_BRICK_CONFIG", message: "bad", path: "bricks.credit-wallet.config" }] },
          secrets: { ok: true, items: [] },
        },
      }),
    );
    const props = renderSheet();
    fireEvent.click(await screen.findByRole("button", { name: "Open the settings" }));
    expect(props.onFix).toHaveBeenCalledWith({ to: "/p/$project/bricks/$brickId", params: { project: "acme", brickId: "credit-wallet" }, search: {} });
  });

  it("shows no token line for the sandbox", async () => {
    signIn("owner");
    renderSheet({ envName: "sandbox" });
    expect(sheet().getAttribute("data-env")).toBe("sandbox");
    expect(screen.getByTestId("deploy-plan-sandbox-note").textContent).toContain("Studio doesn't plan sandbox deploys");
    expect(screen.queryByTestId("deploy-plan-token-line")).toBeNull();
    expect(calls.some((c) => c.path.includes("cloudflare-tokens") || c.path.endsWith("/plan"))).toBe(false);
  });

  it("asks for the role: a viewer's Deploy and fixes are disabled with the reason", async () => {
    signIn("viewer");
    route("POST", "/api/projects/acme/environments/preview/plan", planBody({ secrets: [], blockers: [] }));
    renderSheet();
    await waitFor(() => expect(sheet().getAttribute("data-state")).toBe("ready"));
    expect(screen.getByTestId("deploy-plan-reason").textContent).toBe("Viewers can't deploy. Ask an owner, admin or builder.");
    fireEvent.click(screen.getByTestId("deploy-plan-deploy"));
    expect(calls.some((c) => c.path.endsWith("/deploy"))).toBe(false);
  });
});
