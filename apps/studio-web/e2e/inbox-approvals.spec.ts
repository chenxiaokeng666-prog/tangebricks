// Story 8.5: approval requests in Inbox, and the old review surfaces gone. Every row of the plan's I/O matrix that a
// browser shows: approval requests listed beside suggested changes (agent, title, kind, the Risky tag and the expiry),
// opening one by URL, its detail (the sentence, the facts, the bound plan), Approve (the request moves to Done as
// Approved), Reject (Done as Rejected), a request past its expiry (Done as Expired, its actions disabled with the
// reason), the Kind filter in the URL (a reload keeps it, an unknown value is corrected), a viewer (actions disabled
// with the role helper's reason), and no Right Dock ledger tab, approvals bar or proposal review bar anywhere. Axe and
// the tells run on the page.
//
// (Named to run after brick-editing.spec.ts, which counts Acme's projects: this spec adds one.)
// The approvals list is answered by a stub (the real request, MCP refusal and single-use retry run end to end in
// proposals-and-approvals.spec.ts); the stub keeps the decisions it is sent, so a reload shows them.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { e2eProjectToken } from "./project-token.ts";
import { countTells, measureTells } from "./tells.ts";

const PROJECT = `approvals-inbox-${Date.now().toString(36)}`;
const VIEW = '[data-testid="view-inbox"]';
const HOUR = 3_600_000;

const path = (page: Page) => new URL(page.url()).pathname;
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);
const rows = (page: Page) => page.locator(VIEW).getByRole("option");
const detail = (page: Page) => page.getByTestId("approval-detail");

async function signIn(page: Page, url: string, who: { email: string; password: string } = { email: "alice@example.com", password: "password12345" }) {
  await page.goto(url);
  await expect(page).toHaveURL(/\/sign-in\?redirect=/);
  await page.getByTestId("auth-email-input").fill(who.email);
  await page.getByTestId("auth-password-input").fill(who.password);
  await page.getByTestId("auth-submit-button").click();
  // The project may not exist yet (it is made after the first sign-in): then the not-found page shows.
  await expect(page.getByTestId("studio-shell").or(page.getByTestId("not-found-page"))).toBeVisible({ timeout: 15_000 });
}

type Approval = Record<string, unknown> & { approvalId: string; status: string };

/** Three requests: a deploy to preview, a risky promote to production, and one that expired an hour ago. */
function approvals(): Approval[] {
  const now = Date.now();
  const base = {
    orgId: "org_e2e",
    projectId: PROJECT,
    target: null,
    planFingerprint: "3f2a9c0d".repeat(8),
    requestedBy: { tokenId: "mcp_e2e_8_5", clientName: "Claude Code", userId: null },
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
  };
  return [
    {
      ...base,
      approvalId: "apr_e2e_8_5_deploy",
      action: "deploy",
      env: "preview",
      blueprintRev: 4,
      status: "pending",
      summary: { planAction: "update", revision: 4, deployedRev: 3 },
      createdAt: new Date(now - 5 * 60_000).toISOString(),
      expiresAt: new Date(now + 3 * HOUR).toISOString(),
      risk: { level: "normal", reasons: [] },
    },
    {
      ...base,
      approvalId: "apr_e2e_8_5_promote",
      action: "promote",
      env: "production",
      blueprintRev: 4,
      status: "pending",
      summary: { planAction: "update", revision: 4, deployedRev: 2 },
      createdAt: new Date(now - 2 * 60_000).toISOString(),
      expiresAt: new Date(now + 5 * HOUR).toISOString(),
      risk: { level: "risky", reasons: ["It changes your live production app."] },
    },
    {
      ...base,
      approvalId: "apr_e2e_8_5_old",
      action: "deploy",
      env: "preview",
      blueprintRev: 3,
      // the server reports a request past its expiry as expired when it lists it (studio-api approvals `rowStatus`)
      status: "expired",
      summary: { planAction: "update", revision: 3, deployedRev: 2 },
      createdAt: new Date(now - 26 * HOUR).toISOString(),
      expiresAt: new Date(now - HOUR).toISOString(),
      risk: { level: "normal", reasons: [] },
    },
  ];
}

/** Answers the project's approvals list from `records`, and applies Approve and Reject to them. Returns the POSTs sent. */
async function stubApprovals(page: Page, records: Approval[]): Promise<string[]> {
  const decisions: string[] = [];
  await page.route(new RegExp(`/api/projects/${PROJECT}/approvals(/[^/?]+/(approve|reject))?(\\?.*)?$`), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const decided = url.pathname.match(/\/approvals\/([^/]+)\/(approve|reject)$/);
    if (req.method() === "POST" && decided) {
      const [, id, decision] = decided;
      decisions.push(`${id}:${decision}`);
      const record = records.find((r) => r.approvalId === id);
      if (!record) return route.fulfill({ status: 404, json: { error: { code: "APPROVAL_NOT_FOUND", message: "No such approval." } } });
      record.status = decision === "approve" ? "approved" : "rejected";
      record.decidedBy = "alice";
      record.decidedAt = new Date().toISOString();
      return route.fulfill({ json: { project: PROJECT, approval: record } });
    }
    if (req.method() === "GET") return route.fulfill({ json: { approvals: records } });
    return route.continue();
  });
  return decisions;
}

async function expectAxeClean(page: Page) {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  const axe = await new AxeBuilder({ page }).include(VIEW).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoTells(page: Page) {
  const findings = await measureTells(page, VIEW);
  expect(countTells(findings), findings.map((f) => `${f.tell} ${f.signature} "${f.sample}"`).join("\n")).toEqual({});
}

/** None of the review surfaces story 8.5 removed is on the page. */
async function expectNoOldSurfaces(page: Page) {
  for (const id of ["right-dock-tab-ledger", "right-dock-ledger-panel", "pending-approvals", "proposal-review-bar", "pending-proposals-banner"]) {
    await expect(page.getByTestId(id)).toHaveCount(0);
  }
}

test.describe("Story 8.5: approval requests in Inbox", () => {
  test("lists approval requests, approves one, rejects another, shows the expired one as Expired, and keeps the Kind filter in the URL", async ({ page }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    await e2eProjectToken(PROJECT);
    const decisions = await stubApprovals(page, approvals());

    // The pending list: the two waiting requests, newest first, each with its agent and kind; the risky one is tagged,
    // and each shows when it expires. The expired one is not waiting any more.
    await page.goto(`/p/${PROJECT}/inbox`);
    await expect(rows(page)).toHaveCount(2, { timeout: 15_000 });
    await expect(rows(page).nth(0)).toContainText("Promote to production");
    await expect(rows(page).nth(0)).toContainText("Claude Code · Approval request");
    await expect(rows(page).nth(0)).toContainText("Risky");
    await expect(rows(page).nth(0)).toContainText(/Expires in [45] h/);
    await expect(rows(page).nth(1)).toContainText("Deploy to preview");
    await expect(rows(page).nth(1)).not.toContainText("Risky");
    await expect(page.getByTestId("sidebar-item-inbox")).toHaveAccessibleName("Inbox 2 to review");
    await expectNoOldSurfaces(page);
    await expectAxeClean(page);
    await expectNoTells(page);

    // Opening the deploy: the URL names it, and the detail leads with the sentence, the facts and the bound plan.
    await rows(page).nth(1).click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/apr_e2e_8_5_deploy`);
    await expect(detail(page)).toHaveAttribute("data-approval-id", "apr_e2e_8_5_deploy");
    await expect(page.getByTestId("approval-detail-sentence")).toHaveText("Claude Code asks to deploy revision 4 to preview.");
    await expect(page.getByTestId("approval-fact-env")).toHaveText("Preview");
    await expect(detail(page).getByRole("region", { name: "The plan this request is bound to" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Decide on this approval request" })).toContainText("Your agent runs it after you approve.");
    await expectAxeClean(page);
    await expectNoTells(page);

    // Approve: the request is done as Approved, and leaves the waiting list.
    await page.getByTestId("approval-approve").click();
    await expect(detail(page)).toHaveAttribute("data-status", "approved", { timeout: 15_000 });
    await expect(page.getByTestId("approval-detail-outcome")).toContainText("Approved");
    await expect(page.getByTestId("approval-approve")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);

    // Reject the risky promote, opened straight from its URL; its risk reasons show before the decision.
    await page.goto(`/p/${PROJECT}/inbox/apr_e2e_8_5_promote`);
    await expect(detail(page)).toHaveAttribute("data-approval-id", "apr_e2e_8_5_promote", { timeout: 15_000 });
    await expect(page.getByTestId("approval-detail-risk")).toContainText("It changes your live production app.");
    await page.getByTestId("approval-reject").click();
    await expect(detail(page)).toHaveAttribute("data-status", "rejected", { timeout: 15_000 });
    await expect(page.getByTestId("approval-detail-outcome")).toContainText("Rejected");
    expect(decisions).toEqual(["apr_e2e_8_5_deploy:approve", "apr_e2e_8_5_promote:reject"]);

    // Done: all three, the expired one as Expired with its actions disabled and the reason said.
    await page.goto(`/p/${PROJECT}/inbox?show=done`);
    await expect(rows(page)).toHaveCount(3, { timeout: 15_000 });
    const expired = rows(page).filter({ hasText: "Expired" });
    await expect(expired).toHaveCount(1);
    await expired.click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/apr_e2e_8_5_old`);
    await expect(detail(page)).toHaveAttribute("data-status", "expired");
    await expect(page.getByTestId("approval-approve")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("approval-reject")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("region", { name: "Decide on this approval request" })).toContainText(
      "This request expired. Ask the agent to request it again.",
    );
    await expectAxeClean(page);
    await expectNoTells(page);

    // The Kind filter is in the URL: approvals only, kept on reload; suggestions only shows none here.
    await page.goto(`/p/${PROJECT}/inbox?show=done`);
    await page.locator(VIEW).getByRole("radio", { name: "Approvals" }).click();
    await expect.poll(() => param(page, "kind")).toBe("approvals");
    await expect(rows(page)).toHaveCount(3);
    await page.reload();
    await expect(page.locator(VIEW)).toHaveAttribute("data-kind", "approvals", { timeout: 15_000 });
    await expect(page.locator(VIEW).getByRole("radio", { name: "Approvals" })).toBeChecked();
    await expect(rows(page)).toHaveCount(3);
    await page.locator(VIEW).getByRole("radio", { name: "Suggestions" }).click();
    await expect.poll(() => param(page, "kind")).toBe("suggestions");
    await expect(rows(page)).toHaveCount(0);
    await page.locator(VIEW).getByRole("radio", { name: "All" }).click();
    await expect.poll(() => param(page, "kind")).toBeNull();
    // an unknown value is corrected to the default
    await page.goto(`/p/${PROJECT}/inbox?kind=everything`);
    await expect(page.locator(VIEW)).toHaveAttribute("data-kind", "all", { timeout: 15_000 });
    await expect.poll(() => param(page, "kind")).toBeNull();
    await expectNoOldSurfaces(page);
  });

  test("a viewer sees Approve and Reject disabled with the reason", async ({ browser }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ baseURL: "http://127.0.0.1:4173", extraHTTPHeaders: { origin: "http://127.0.0.1:4173" } });
    const viewer = await context.newPage();
    await e2eProjectToken(PROJECT);
    await stubApprovals(viewer, approvals());
    await signIn(viewer, `/p/${PROJECT}/inbox/apr_e2e_8_5_deploy`, { email: "viewer@example.com", password: "viewerpass123" });
    await expect(detail(viewer)).toHaveAttribute("data-approval-id", "apr_e2e_8_5_deploy", { timeout: 15_000 });
    await expect(viewer.getByTestId("approval-approve")).toHaveAttribute("aria-disabled", "true");
    await expect(viewer.getByTestId("approval-reject")).toHaveAttribute("aria-disabled", "true");
    await expect(viewer.getByRole("region", { name: "Decide on this approval request" })).toContainText("Viewers can't approve or reject approval requests.");
    await expectNoOldSurfaces(viewer);
    await expectAxeClean(viewer);
    await expectNoTells(viewer);
    await context.close();
  });
});
