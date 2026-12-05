// Story 8.7: History as one timeline. Every row of the plan's I/O matrix: the timeline (changes and deploys in one list,
// newest first; each row its author, plain title, type and time), the author, type and time filters in the URL (a
// reload keeps them, an unknown value is dropped), a selected row's plain diff with the selection in the path (a reload
// restores it; an unknown revision says so), Revert to this on an older revision (a confirm naming what changes, then a
// new revision at the top), Undo on the latest only, the conflict card when the server refuses, compare any two (the
// same revision twice is prevented), the audit log tab, a viewer (Revert and Undo disabled with the reason; retention per
// its gate), the arrow keys, and the loading, error and empty states. Axe and the tells run on the page in each state.
//
// The deploys come from the activity endpoint's deploy events. A local deploy needs a Cloudflare account, so this spec
// answers that one request with a deploy event of its own (the revisions, the diffs and the reverts are the real server).
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { e2eProjectToken } from "./project-token.ts";
import { countTells, measureTells } from "./tells.ts";

const API = "http://127.0.0.1:8787";
const PROJECT = `history-${Date.now().toString(36)}`;
const EMPTY_PROJECT = `history-empty-${Date.now().toString(36)}`;
const VIEW = '[data-testid="view-history"]';
/** The project's activity (the timeline's deploys) and revisions requests, matched by path whatever their query. */
const ACTIVITY = (url: URL) => url.pathname === `/api/projects/${PROJECT}/activity`;
const REVISIONS = (url: URL) => url.pathname === `/api/projects/${PROJECT}/revisions`;
const DEPLOY_ID = "dep_e2e_history";

const path = (page: Page) => new URL(page.url()).pathname;
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key);

async function signIn(page: Page, url: string, who: { email: string; password: string } = { email: "alice@example.com", password: "password12345" }) {
  await page.goto(url);
  await expect(page).toHaveURL(/\/sign-in\?redirect=/);
  await page.getByTestId("auth-email-input").fill(who.email);
  await page.getByTestId("auth-password-input").fill(who.password);
  await page.getByTestId("auth-submit-button").click();
  // The project may not exist yet (seed runs after the first sign-in): then the not-found page shows.
  await expect(page.getByTestId("studio-shell").or(page.getByTestId("not-found-page"))).toBeVisible({ timeout: 15_000 });
}

interface Seeded {
  /** When revision 2 and revision 3 were made, for a deploy between them. */
  deployAt: string;
}

let seeded: Seeded | null = null;
/**
 * The spec's project in Acme (so the seeded viewer sees it too): Alice adds the invoices table (r1), Claude Desktop adds
 * a workflow (r2), Alice adds the customers table (r3). An empty project beside it.
 */
async function seed(page: Page): Promise<Seeded> {
  if (seeded) return seeded;
  await e2eProjectToken(EMPTY_PROJECT);
  const token = await e2eProjectToken(PROJECT);
  const human = async (summary: string, ops: unknown[]) => {
    const res = await page.request.post(`/api/projects/${PROJECT}/ops`, { data: { summary, ops } });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await human("Add the invoices table", [
    { opId: "h-1", type: "add_entity", entity: { name: "invoices", workspaceScoped: true, fields: [{ name: "title", type: "text", required: true }] } },
  ]);
  const agent = await fetch(`${API}/api/projects/${PROJECT}/ops`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      mode: "apply",
      summary: "Add the billing workflow",
      ops: [
        {
          opId: "h-2",
          type: "add_workflow",
          workflow: {
            id: "wf-billing",
            name: "Invoice Billing Flow",
            nodes: [{ id: "node-trigger", type: "trigger.manual", label: "Manual Trigger", data: {} }],
            edges: [],
          },
        },
      ],
    }),
  });
  expect(agent.ok, await agent.text()).toBe(true);
  // A deploy of revision 2, between revision 2 and revision 3.
  await new Promise((done) => setTimeout(done, 1_100));
  const deployAt = new Date().toISOString();
  await new Promise((done) => setTimeout(done, 1_100));
  await human("Add the customers table", [
    { opId: "h-3", type: "add_entity", entity: { name: "customers", workspaceScoped: true, fields: [{ name: "email", type: "text", required: true }] } },
  ]);
  seeded = { deployAt };
  return seeded;
}

/** Answers the timeline's deploy request with one deploy of revision 2 to production, by Alice. */
async function stubDeploys(page: Page, at: string) {
  await page.route(ACTIVITY, (route) =>
    route.fulfill({
      json: {
        project: PROJECT,
        total: 1,
        filters: { author: "all", type: "deploy", window: "all" },
        events: [
          {
            id: `deploy_${DEPLOY_ID}`,
            type: "deploy",
            action: "environment.deploy",
            project: PROJECT,
            revision: 2,
            timestamp: at,
            actor: { type: "human", id: "alice-deployer", displayId: "user:alice-deployer" },
            summary: "Deployed r2 to production [succeeded]",
            details: { deployId: DEPLOY_ID, env: "production", status: "succeeded" },
          },
        ],
      },
    }),
  );
}

const list = (page: Page) => page.locator(VIEW).getByRole("listbox", { name: "Changes and deploys" });
const rows = (page: Page) => list(page).getByRole("option");
/** The row whose second line ends with "revision <n>". */
const revisionRow = (page: Page, n: number) => rows(page).filter({ has: page.getByText(new RegExp(`· revision ${n}$`)) });

async function pick(page: Page, field: string, option: string | RegExp) {
  await page.locator(VIEW).getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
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

async function envRevision(page: Page): Promise<number> {
  return Number(((await page.getByTestId("env-chip").getAttribute("data-current-revision")) ?? "r0").slice(1));
}

test.describe("Story 8.7: History as one timeline", () => {
  test("one timeline; filter by author; revert to an earlier revision; undo; compare two; the audit log; reload on a row", async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    const { deployAt } = await seed(page);
    await stubDeploys(page, deployAt);

    // The sidebar's History item opens the page.
    await page.goto(`/p/${PROJECT}/overview`);
    await page.getByTestId("sidebar-item-history").click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history`);
    await expect(page.getByTestId("sidebar-item-history")).toHaveAttribute("aria-current", "page");

    // One list, newest first: each row its plain title, type, author, revision and age.
    await expect(rows(page)).toHaveCount(4, { timeout: 15_000 });
    await expect(rows(page).nth(0)).toContainText("Add the customers data table");
    await expect(rows(page).nth(0)).toContainText("Change · You · revision 3");
    await expect(rows(page).nth(0)).toContainText(/Just now|\d+ min ago/);
    await expect(rows(page).nth(1)).toContainText("Deployed revision 2 to production");
    await expect(rows(page).nth(1)).toContainText("Deploy · alice-deployer");
    await expect(rows(page).nth(2)).toContainText("Add the Invoice Billing Flow workflow");
    await expect(rows(page).nth(2)).toContainText("Change · Claude Desktop · revision 2");
    await expect(rows(page).nth(3)).toContainText("Add the invoices data table");
    await expectAxeClean(page);
    await expectNoTells(page);

    // Filter by author: the URL holds it, a reload keeps it.
    await pick(page, "Author", "Claude Desktop");
    await expect.poll(() => param(page, "author")).toBe("agent:Claude Desktop");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).nth(0)).toContainText("revision 2");
    await page.reload();
    await expect(rows(page)).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator(VIEW).getByRole("combobox", { name: "Author" })).toContainText("Claude Desktop");
    // An author the timeline does not know is dropped from the URL.
    await page.goto(`/p/${PROJECT}/history?author=agent%3ANobody&since=bogus`);
    await expect(rows(page)).toHaveCount(4, { timeout: 15_000 });
    await expect.poll(() => new URL(page.url()).search).toBe("");

    // Type: deploys only; the deploy row is selected by `?deploy=`, and leads to its revision.
    await pick(page, "Type", "Deploys");
    await expect.poll(() => param(page, "type")).toBe("deploys");
    await expect(rows(page)).toHaveCount(1);
    await rows(page).nth(0).click();
    await expect.poll(() => param(page, "deploy")).toBe(DEPLOY_ID);
    await expect(page.getByTestId("history-detail")).toHaveAttribute("data-kind", "deploy");
    await expect(page.getByTestId("history-detail-title")).toHaveText("Deployed revision 2 to production");
    await page.getByTestId("history-show-revision").click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history/2`);
    expect(param(page, "deploy")).toBeNull();
    // Time: the last 24 hours keeps everything here.
    await pick(page, "Type", "Changes and deploys");
    await pick(page, "Time", "Last 24 hours");
    await expect.poll(() => param(page, "since")).toBe("24h");
    await expect(rows(page)).toHaveCount(4);
    await pick(page, "Time", "Any time");
    await expect.poll(() => param(page, "since")).toBeNull();

    // The selected row's plain diff; Undo is not offered on an older revision.
    await revisionRow(page, 1).click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history/1`);
    await expect(page.getByTestId("history-detail-diff")).toContainText("Adds the table Invoices", { timeout: 15_000 });
    await expect(page.getByTestId("history-undo")).toHaveCount(0);

    // Revert to this: a confirm naming what changes, then a new revision at the top, selected.
    const before = await envRevision(page);
    expect(before).toBe(3);
    await page.getByTestId("history-revert").click();
    const confirm = page.getByRole("dialog", { name: "Go back to revision 1?" });
    await expect(confirm).toContainText("Studio makes a new revision that deletes the table Customers");
    await expect(confirm).toContainText("The 2 changes made after revision 1 stay in History.");
    await confirm.getByRole("button", { name: "Revert to revision 1" }).click();
    await expect.poll(() => path(page), { timeout: 15_000 }).toBe(`/p/${PROJECT}/history/4`);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r4", { timeout: 15_000 });
    await expect(rows(page).nth(0)).toContainText("Went back to revision 1", { timeout: 15_000 });
    await expect(page.getByTestId("history-detail")).toHaveAttribute("data-revision", "4");
    await expect(page.getByTestId("history-announcement")).toHaveText("Revision 4 created.");
    const state = (await (await page.request.get(`/api/projects/${PROJECT}`)).json()) as { state: { entities: Array<{ name: string }> } };
    expect(state.state.entities.map((e) => e.name)).toEqual(["invoices"]);

    // Undo on the latest revision only: it puts back what the revert removed.
    await page.getByTestId("history-undo").click();
    await expect.poll(() => path(page), { timeout: 15_000 }).toBe(`/p/${PROJECT}/history/5`);
    await expect(rows(page).nth(0)).toContainText("Went back to revision 3", { timeout: 15_000 });
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r5", { timeout: 15_000 });

    // Compare any two: the same revision is not offered; one in the URL is dropped.
    await page.locator(VIEW).getByRole("combobox", { name: "Compare with" }).click();
    await expect(page.getByRole("option", { name: /^Revision 5:/ })).toHaveCount(0);
    await page.getByRole("option", { name: /^Revision 1:/ }).click();
    await expect.poll(() => param(page, "compare")).toBe("1");
    await expect(page.getByTestId("history-compare")).toContainText("From revision 1 to revision 5");
    await expect(page.getByTestId("history-compare-diff")).toContainText("Adds the table Customers", { timeout: 15_000 });
    await page.goto(`/p/${PROJECT}/history/5?compare=5`);
    await expect(page.getByTestId("history-detail")).toHaveAttribute("data-revision", "5", { timeout: 15_000 });
    await expect.poll(() => param(page, "compare")).toBeNull();

    // A reload restores the selected row; the arrow keys move through the list with the detail following.
    await page.goto(`/p/${PROJECT}/history/5?compare=1`);
    await page.reload();
    await expect(page.getByTestId("history-detail")).toHaveAttribute("data-revision", "5", { timeout: 15_000 });
    await expect(rows(page).nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("history-compare-diff")).toBeVisible({ timeout: 15_000 });
    await expectAxeClean(page);
    await expectNoTells(page);
    await rows(page).nth(0).focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history/4`);
    await expect(rows(page).nth(1)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history/3`);
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/history/4`);

    // An unknown revision says so, beside the list.
    await page.goto(`/p/${PROJECT}/history/999`);
    await expect(page.getByTestId("history-missing")).toContainText("This change no longer exists", { timeout: 15_000 });
    await expect(list(page)).toBeVisible();

    // The audit log is a tab: the reverts are there, in plain words with their action names.
    await page.goto(`/p/${PROJECT}/history`);
    await page.locator(VIEW).getByRole("tab", { name: "Audit log" }).click();
    await expect.poll(() => param(page, "tab")).toBe("audit");
    const audit = page.getByTestId("history-audit");
    await expect(audit.locator('[data-action="project.revert"]').first()).toContainText("Went back to an earlier revision", { timeout: 15_000 });
    await expect(audit.locator('[data-action="project.revert"]').first()).toContainText("project.revert");
    await page.reload();
    await expect(page.getByTestId("history-audit")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(VIEW).getByRole("tab", { name: "Audit log" })).toHaveAttribute("aria-selected", "true");
    await expectAxeClean(page);
    await expectNoTells(page);
  });

  test("a refused revert shows the conflict card; the loading and error states; the empty history teaches", async ({ page }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    const { deployAt } = await seed(page);
    await stubDeploys(page, deployAt);

    // A refusal: the conflict card with the copy's sentence and the code under Details; nothing changes.
    await page.goto(`/p/${PROJECT}/history`);
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await rows(page).nth(0).click();
    await expect(page.getByTestId("history-undo")).toBeVisible();
    const latest = await envRevision(page);
    await page.route(`**/api/projects/${PROJECT}/revert`, (route) =>
      route.fulfill({ status: 409, json: { error: { code: "CONFLICT", message: `Base revision ${latest} does not match current revision ${latest + 1}` } } }),
    );
    await page.getByTestId("history-undo").click();
    const card = page.getByTestId("history-conflict");
    await expect(card).toContainText("This change wasn't undone.");
    await expect(card).toContainText("Someone else changed the project at the same time. Review the latest version, then make your change again.");
    await expect(card.getByText("CONFLICT", { exact: false })).toBeHidden();
    await card.getByText("Details").click();
    await expect(card.locator("details code")).toContainText("CONFLICT");
    await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
    await expectAxeClean(page);
    await expectNoTells(page);
    await page.unroute(`**/api/projects/${PROJECT}/revert`);
    expect(await envRevision(page)).toBe(latest);

    // Loading, then an error with Retry and Details, then the list.
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    await page.route(REVISIONS, async (route) => {
      await held;
      await route.fulfill({ status: 503, json: { error: { code: "REQUEST_FAILED", message: "upstream timeout" } } });
    });
    await page.goto(`/p/${PROJECT}/history`);
    await expect(page.locator(`${VIEW} [data-slot="list"][data-state="loading"]`)).toBeVisible({ timeout: 15_000 });
    release();
    const error = page.locator(`${VIEW} [data-slot="list"][data-state="error"]`);
    await expect(error).toContainText("The server couldn't finish that just now. Try again in a moment.", { timeout: 15_000 });
    await expectNoTells(page);
    await page.unroute(REVISIONS);
    await error.getByRole("button", { name: "Try again" }).click();
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });

    // Empty: the teaching empty state; with filters, a way to clear them.
    await page.goto(`/p/${EMPTY_PROJECT}/history`);
    const empty = page.locator(`${VIEW} [data-slot="empty-state"]`);
    await expect(empty).toContainText("Every change to your app and every deploy shows here.", { timeout: 15_000 });
    await expectAxeClean(page);
    await expectNoTells(page);
    await page.goto(`/p/${PROJECT}/history?type=deploys&since=24h`);
    await page.unroute(ACTIVITY);
    await page.route(ACTIVITY, (route) => route.fulfill({ json: { project: PROJECT, events: [], total: 0, filters: {} } }));
    await page.reload();
    await expect(empty).toContainText("Nothing in the history matches these filters.", { timeout: 15_000 });
    await empty.getByRole("button", { name: "Clear filters" }).click();
    await expect.poll(() => new URL(page.url()).search).toBe("");
    await expect(rows(page).first()).toBeVisible();
  });

  test("a viewer sees Revert and Undo disabled with the reason, and retention per its gate; a builder saves retention", async ({ page, browser }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    await seed(page);

    // A builder saves the retention settings, moved here unchanged.
    await page.goto(`/p/${PROJECT}/history?tab=retention`);
    const panel = page.getByTestId("retention-settings-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("retention-run-days-input").fill("30");
    await page.getByTestId("retention-settings-save-button").click();
    await expect(page.getByTestId("retention-save-status")).toHaveText("Retention and redaction settings saved.", { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId("retention-run-days-input")).toHaveValue("30", { timeout: 15_000 });
    await expectAxeClean(page);
    await expectNoTells(page);

    const viewerContext = await browser.newContext({ baseURL: "http://127.0.0.1:4173", extraHTTPHeaders: { origin: "http://127.0.0.1:4173" } });
    const viewer = await viewerContext.newPage();
    await signIn(viewer, `/p/${PROJECT}/history`, { email: "viewer@example.com", password: "viewerpass123" });
    await expect(rows(viewer).first()).toBeVisible({ timeout: 15_000 });
    const reason = "Viewers can't change this project. Ask an owner, admin or builder.";
    await rows(viewer).nth(0).click();
    await expect(viewer.getByTestId("history-undo")).toHaveAttribute("aria-disabled", "true");
    await expect(viewer.getByTestId("history-detail").getByText(reason).filter({ visible: true })).toHaveCount(1);
    await revisionRow(viewer, 1).click();
    await expect(viewer.getByTestId("history-revert")).toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await expect(viewer.getByTestId("history-detail").getByText(reason).filter({ visible: true })).toHaveCount(1);
    await expectAxeClean(viewer);
    await expectNoTells(viewer);

    await viewer.locator(VIEW).getByRole("tab", { name: "Data retention" }).click();
    await expect(viewer.getByTestId("retention-run-days-input")).toBeDisabled({ timeout: 15_000 });
    await expect(viewer.getByTestId("retention-settings-save-button")).toHaveAttribute("aria-disabled", "true");
    await expect(
      viewer.getByTestId("retention-settings-panel").getByText("Viewers can't change data retention. Ask an owner, admin or builder.").first(),
    ).toBeVisible();
    await expectAxeClean(viewer);
    await expectNoTells(viewer);
    await viewerContext.close();
  });
});
