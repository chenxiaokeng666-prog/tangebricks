// Story 11.6: the Monitor page. A new project deployed to Preview (the fake deploy client of the e2e backend), with
// health seeded through the health API (the app's own records over 24 hours and 7 days, and Cloudflare's analytics for
// the 7-day window only), opens at /p/$project/monitor?env=preview&window=7d on six cards with the seeded 7-day values;
// choosing 24 hours drops `window` from the URL and shows the 24-hour values with the partial callout (Cloudflare's
// analytics are missing there); Production, never deployed, teaches what Monitor is for. Axe and the tells check run on
// the page.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { holdAcmeCloudflareTokens, releaseAcmeCloudflareTokens } from "./acme-cloudflare-tokens.ts";
import { e2eOwnerApi } from "./project-token.ts";
import { currentProject, newProject } from "./shell-helpers.ts";
import { measureTells } from "./tells.ts";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByTestId("auth-email-input").fill(email);
  await page.getByTestId("auth-password-input").fill(password);
  await page.getByTestId("auth-submit-button").click();
  await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });
}

async function checkPage(page: Page) {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  const axe = await new AxeBuilder({ page }).include("[data-testid=view-monitor]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const serious = axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
  expect(
    serious.map((v) => v.id),
    JSON.stringify(serious.map((v) => v.nodes.map((n) => [n.target, n.failureSummary]))),
  ).toEqual([]);
  expect(await measureTells(page, "[data-testid=view-monitor]")).toEqual([]);
}

/** Core-auth with its secret bound, so the project deploys (as the Deploys spec). */
async function seedDeployable(project: string) {
  const seeded = await e2eOwnerApi(`/api/projects/${project}/ops`, {
    summary: "A deployable app",
    ops: [
      { opId: "m-auth", type: "enable_brick", brickId: "core-auth", config: { authProfile: "paid" } },
      { opId: "m-identity", type: "set_identity", identity: "core-auth" },
    ],
  });
  expect(seeded.status, JSON.stringify(seeded.body)).toBeLessThan(300);
  const secret = await e2eOwnerApi(`/api/projects/${project}/secrets`, {
    ref: `sec_better_auth_secret_${project.replace(/-/g, "_")}`,
    kind: "brick_secret",
    label: "BETTER_AUTH_SECRET",
    appOrBrick: "core-auth",
    value: "e2e-story-11-6-auth-secret-0123456789abcdef",
    bindTarget: { targetKind: "brick", targetId: "core-auth", secretName: "BETTER_AUTH_SECRET" },
  });
  expect(secret.status, JSON.stringify(secret.body)).toBeLessThan(300);
}

const minuteAgo = (minutes: number) => {
  const at = new Date(Date.now() - minutes * 60_000);
  at.setUTCSeconds(0, 0);
  return at.toISOString();
};

/**
 * Preview's health, through the health API's seed: two hours ago 80 requests (4 server errors), 3 runs (1 failed) and
 * 160 queries; three days ago 1,200 requests, 1 failed run and 2,400 queries; a queue with 7 waiting and 1 failed
 * message; and Cloudflare's analytics for the 7-day window only, counting more than the app recorded (1,500 requests,
 * 9 server errors), so the 7-day cards prove they show the reconciled numbers.
 */
async function seedHealth(project: string) {
  const run = (id: string, status: "succeeded" | "failed", at: string) => ({
    runId: `run_${project.replace(/-/g, "_")}_${id}`,
    workflowId: "wf_e2e_monitor",
    revision: 1,
    triggerType: "webhook",
    workspaceId: "ws_default",
    status,
    durationMs: 40,
    retries: 0,
    startedAt: at,
    endedAt: at,
  });
  const res = await e2eOwnerApi(`/api/projects/${project}/environments/preview/health/seed`, {
    workspaceId: "ws_default",
    window: "7d",
    rollups: [
      {
        bucketMinute: minuteAgo(120),
        routePrefix: "/api/entities/invoices",
        brickId: "dynamic-entities",
        requestCount: 80,
        error4xxCount: 0,
        error5xxCount: 4,
        latencySamplesMs: [20, 40, 60, 90, 150],
        d1QueryCount: 160,
        d1LatencyMs: 4,
        d1ErrorCount: 0,
      },
      {
        bucketMinute: minuteAgo(3 * 24 * 60),
        routePrefix: "/api/notify/push",
        brickId: "in-app-notifications",
        requestCount: 1200,
        error4xxCount: 0,
        error5xxCount: 0,
        latencySamplesMs: [10, 14, 22, 34, 65],
        d1QueryCount: 2400,
        d1LatencyMs: 3,
        d1ErrorCount: 0,
      },
    ],
    runs: [
      run("ok_1", "succeeded", minuteAgo(120)),
      run("ok_2", "succeeded", minuteAgo(110)),
      run("fail_1", "failed", minuteAgo(100)),
      run("fail_old", "failed", minuteAgo(3 * 24 * 60)),
    ],
    queues: [{ queueName: "px-outbound-queue", pendingCount: 7, dlqCount: 1, updatedAt: minuteAgo(5) }],
    cloudflareAnalytics: { workersInvocationsAdaptive: { requests: 1500, errors: 9, p50Ms: 30, p95Ms: 120, p99Ms: 150 } },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

test.describe("Monitor page (story 11.6)", () => {
  // Acme's deploy tokens are shared: this spec takes its turn (see acme-cloudflare-tokens.ts).
  test.afterEach(releaseAcmeCloudflareTokens);

  test("shows six cards from the seeded health API, follows the window in the URL, the partial callout and the never-deployed state", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, "alice@example.com", "password12345");
    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");
    const project = await currentProject(page);

    // Deploy the project to Preview through the API, then seed its health.
    await seedDeployable(project);
    const orgs = (await e2eOwnerApi("/api/orgs", undefined, "GET")).body as { orgs?: Array<{ id: string; slug?: string }> };
    const acme = orgs.orgs?.find((o) => o.slug === "acme") ?? orgs.orgs?.[0];
    await holdAcmeCloudflareTokens();
    const saved = await e2eOwnerApi(`/api/orgs/${acme!.id}/cloudflare-tokens/verify-and-save`, {
      token: "cf_scoped_valid_token_e2e_story116_4411",
      accountName: "E2E Story 11.6 Account",
      projectId: project,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    const deployed = await e2eOwnerApi(`/api/projects/${project}/environments/preview/deploy`, {});
    expect(deployed.status, JSON.stringify(deployed.body)).toBeLessThan(300);
    await seedHealth(project);

    // Preview over 7 days: six cards with the seeded values; Cloudflare's analytics are in, so no partial callout.
    await page.goto(`/p/${project}/monitor?env=preview&window=7d`);
    const view = page.getByTestId("view-monitor");
    await expect(view).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
    await expect(view).toHaveAttribute("data-window", "7d");
    await expect(page.getByTestId("monitor-cards").locator("[data-slot=health-card]")).toHaveCount(6);
    // Reconciled with Cloudflare's analytics: their larger counts win over the app's own 1,280 requests and 4 errors.
    await expect(page.getByTestId("monitor-card-value-requests")).toHaveText("1,500");
    await expect(page.getByTestId("monitor-card-value-errors")).toHaveText("9");
    await expect(page.getByTestId("monitor-card-errors")).toContainText("0.6% of requests");
    await expect(page.getByTestId("monitor-card-value-failures")).toHaveText("2");
    await expect(page.getByTestId("monitor-card-failures")).toContainText("of 4 runs");
    await expect(page.getByTestId("monitor-card-value-queues")).toHaveText("7");
    await expect(page.getByTestId("monitor-card-queues")).toContainText("Failed messages");
    await expect(page.getByTestId("monitor-card-value-database")).toHaveText("2,560");
    // p95 of the app's own samples (they win over Cloudflare's 120 ms): [10, 14, 20, 22, 34, 40, 60, 65, 90, 150] interpolated
    // at 0.95 is 90 × 0.45 + 150 × 0.55 = 123.
    await expect(page.getByTestId("monitor-card-value-latency")).toHaveText("123");
    await expect(page.getByTestId("monitor-partial")).toHaveCount(0);
    await expect(page.getByTestId("monitor-window-7d")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("sidebar-item-monitor")).toHaveAttribute("aria-current", "page");
    await checkPage(page);

    // 24 hours: the URL drops `window` (the default), the cards read the 24-hour summary, and Cloudflare's analytics
    // are missing there, so the partial callout says so while the cards still show.
    await page.getByTestId("monitor-window-24h").click();
    await expect.poll(() => new URL(page.url()).searchParams.has("window")).toBe(false);
    await expect(view).toHaveAttribute("data-window", "24h");
    await expect(page.getByTestId("monitor-card-value-requests")).toHaveText("80");
    // p95 of [20, 40, 60, 90, 150] at 0.95: 90 × 0.2 + 150 × 0.8 = 138.
    await expect(page.getByTestId("monitor-card-value-latency")).toHaveText("138");
    await expect(page.getByTestId("monitor-card-errors")).toContainText("Failing");
    await expect(page.getByTestId("monitor-card-failures")).toContainText("of 3 runs");
    await expect(page.getByTestId("monitor-partial")).toContainText("Cloudflare's analytics aren't in these numbers.");
    await checkPage(page);

    // The tabs: Logs in the URL, Runs by omission.
    await page.getByRole("tab", { name: "Logs" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("logs");
    await expect(page.getByTestId("monitor-tab-panel-logs")).toBeVisible();
    await page.getByRole("tab", { name: "Runs" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.has("tab")).toBe(false);

    // Production was never deployed: the teaching empty state, with its deploy.
    await page.goto(`/p/${project}/monitor?env=production`);
    await expect(view).toHaveAttribute("data-state", "not-deployed", { timeout: 15_000 });
    const empty = page.getByTestId("monitor-not-deployed");
    await expect(empty).toContainText("Nothing runs in Production yet.");
    await expect(empty.getByRole("button", { name: "Deploy to Production" })).toBeEnabled();
    await checkPage(page);
  });

  test("corrects an unknown window and tab by omission", async ({ page }) => {
    await signIn(page, "alice@example.com", "password12345");
    await newProject(page);
    const project = await currentProject(page);
    await page.goto(`/p/${project}/monitor?window=30d&tab=metrics`);
    await expect(page.getByTestId("view-monitor")).toHaveAttribute("data-window", "24h", { timeout: 15_000 });
    await expect.poll(() => new URL(page.url()).search).toBe("");
    await expect(page.getByTestId("view-monitor")).toHaveAttribute("data-tab", "runs");
  });
});
