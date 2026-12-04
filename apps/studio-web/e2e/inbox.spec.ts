// Story 8.1: the Inbox tracer. Every row of the plan's I/O matrix: the pending list (newest first; agent, title, age and
// change count per row), opening an item by click, Enter and the arrow keys with the URL following and a reload
// restoring it, an unknown id, Accept all (a revision is created and the item moves to done), a refused accept (the copy
// module's sentence; the item stays), Reject, a suggestion arriving live (no reload), `?show=done`, a viewer (actions
// disabled with the role helper's reason), the teaching empty state, and the loading and error states. Axe and the tells
// run on the page in each state they are measured in.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { e2eProjectToken } from "./project-token.ts";
import { countTells, measureTells } from "./tells.ts";

const API = "http://127.0.0.1:8787";
const PROJECT = `inbox-${Date.now().toString(36)}`;
const EMPTY_PROJECT = `inbox-empty-${Date.now().toString(36)}`;
const VIEW = '[data-testid="view-inbox"]';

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

let seeded = false;
/** The spec's project in Acme (so the seeded viewer sees it too), with a workflow to suggest changes to; and an empty one. */
async function seed() {
  if (seeded) return;
  await e2eProjectToken(PROJECT);
  await e2eProjectToken(EMPTY_PROJECT);
  const token = await e2eProjectToken(PROJECT);
  const res = await fetch(`${API}/api/projects/${PROJECT}/ops`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      mode: "apply",
      summary: "Seed the inbox project",
      ops: [
        {
          opId: "i-1",
          type: "add_workflow",
          workflow: {
            id: "wf-billing",
            name: "Invoice Billing Flow",
            nodes: [
              { id: "node-trigger", type: "trigger.manual", label: "Manual Trigger", data: {} },
              { id: "node-pick", type: "transform.pick", label: "Pick Invoice Title", data: { path: "title" } },
            ],
            edges: [{ id: "edge-1", source: "node-trigger", target: "node-pick", sourceHandle: "out", targetHandle: "in" }],
          },
        },
      ],
    }),
  });
  expect(res.ok, await res.text()).toBe(true);
  seeded = true;
}

let proposals = 0;
/** An agent's suggested change through MCP (a pending proposal) with `n` changes; returns its id. */
async function propose(summary: string, changes = 1): Promise<string> {
  const token = await e2eProjectToken(PROJECT);
  const revision = ((await (await fetch(`${API}/api/projects/${PROJECT}`, { headers: { authorization: `Bearer ${token}` } })).json()) as { revision: number })
    .revision;
  proposals += 1;
  const ops = Array.from({ length: changes }, (_, i) => ({
    opId: `i-prop-${proposals}-${i}`,
    type: "update_node",
    workflowId: "wf-billing",
    nodeId: "node-pick",
    data: { path: `invoice.title${proposals}${i}` },
  }));
  const res = await fetch(`${API}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 8100 + proposals,
      method: "tools/call",
      params: { name: "apply_ops", arguments: { project: PROJECT, baseRev: revision, mode: "propose", summary, ops } },
    }),
  });
  expect(res.status).toBe(200);
  const rpc = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  expect(rpc.result.isError, rpc.result.content[0]?.text).not.toBe(true);
  return (JSON.parse(rpc.result.content[0]!.text) as { proposalId: string }).proposalId;
}

const rows = (page: Page) => page.locator(VIEW).getByRole("option");

async function expectAxeClean(page: Page) {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  const axe = await new AxeBuilder({ page }).include(VIEW).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function expectNoTells(page: Page) {
  const findings = await measureTells(page, VIEW);
  expect(countTells(findings), findings.map((f) => `${f.tell} ${f.signature} "${f.sample}"`).join("\n")).toEqual({});
}

test.describe("Story 8.1: the Inbox tracer", () => {
  test("lists pending suggestions newest first, opens them by click and keyboard with the URL following, and accepts all", async ({ page }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    await seed();
    const older = await propose("Pick the invoice number instead");
    const newer = await propose("Pick the invoice total and the currency\nThe agent read the billing brief.", 2);

    // The sidebar's Inbox item is the real page now, and current on it.
    await page.goto(`/p/${PROJECT}/overview`);
    await page.getByTestId("sidebar-item-inbox").click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox`);
    await expect(page.getByTestId("sidebar-item-inbox")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("sidebar-item-inbox")).not.toHaveAttribute("data-stand-in");

    // Pending list: newest first; each row the title, the agent and change count, and the age.
    await expect(rows(page)).toHaveCount(2, { timeout: 15_000 });
    await expect(rows(page).nth(0)).toContainText("Pick the invoice total and the currency");
    await expect(rows(page).nth(0)).toContainText("Claude Desktop · 2 changes");
    await expect(rows(page).nth(0)).toContainText(/Just now|\d+ min ago/);
    await expect(rows(page).nth(1)).toContainText("Pick the invoice number instead");
    await expect(rows(page).nth(1)).toContainText("Claude Desktop · 1 change");
    await expect(page.getByRole("tab", { name: /To review/ })).toContainText("2");

    // Click: the detail on the right, the raw id in the path.
    await rows(page).nth(0).click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${newer}`);
    const detail = page.getByTestId("inbox-detail");
    await expect(detail).toHaveAttribute("data-proposal-id", newer);
    await expect(page.getByTestId("inbox-detail-title")).toHaveText("Pick the invoice total and the currency");
    await expect(page.getByTestId("inbox-detail-summary")).toContainText("The agent read the billing brief.");
    await expect(page.getByTestId("inbox-detail-agent")).toHaveText("Claude Desktop");
    await expect(page.getByTestId("inbox-detail-changes").getByRole("listitem")).toHaveText([
      "Change the step node-pick in wf-billing",
      "Change the step node-pick in wf-billing",
    ]);
    await expect(page.getByTestId("inbox-accept-all")).toHaveText("Accept all 2 changes");

    // A click on another row adds a history entry: Back returns to the item before.
    await rows(page).nth(1).click();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${older}`);
    await expect(detail).toHaveAttribute("data-proposal-id", older);
    await page.goBack();
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${newer}`);
    await expect(detail).toHaveAttribute("data-proposal-id", newer);

    // Keyboard: Down moves to the next row and the detail follows; Up comes back. Arrow moves replace the history
    // entry, so Back afterwards leaves the item the arrows started from behind as well.
    await rows(page).nth(0).focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${older}`);
    await expect(detail).toHaveAttribute("data-proposal-id", older);
    await expect(rows(page).nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${newer}`);

    // Enter opens a focused row that is not selected yet (focus alone selects nothing).
    await rows(page).nth(1).focus();
    await expect(rows(page).nth(1)).toBeFocused();
    await expect(rows(page).nth(1)).toHaveAttribute("aria-selected", "false");
    expect(path(page)).toBe(`/p/${PROJECT}/inbox/${newer}`);
    await page.keyboard.press("Enter");
    await expect.poll(() => path(page)).toBe(`/p/${PROJECT}/inbox/${older}`);
    await expect(rows(page).nth(1)).toHaveAttribute("aria-selected", "true");

    // A reload restores the selection.
    await page.reload();
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-proposal-id", older, { timeout: 15_000 });
    await expect(rows(page).nth(1)).toHaveAttribute("aria-selected", "true");

    await expectAxeClean(page);
    await expectNoTells(page);

    // Accept all: a revision is created, the item moves to done and stays open as Accepted.
    const before = Number(((await page.getByTestId("env-chip").getAttribute("data-current-revision")) ?? "r0").slice(1));
    await page.getByTestId("inbox-accept-all").click();
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-status", "accepted", { timeout: 15_000 });
    await expect(page.getByTestId("inbox-detail-outcome")).toContainText("Accepted");
    await expect(page.getByTestId("inbox-detail-outcome")).toContainText(`as revision ${before + 1}`);
    // The actions left: focus is on the item's heading, not the page, and the outcome was said aloud.
    await expect(page.getByTestId("inbox-detail-title")).toBeFocused();
    await expect(page.getByTestId("inbox-detail-announcement")).toHaveText(`Accepted. Revision ${before + 1} created.`);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", `r${before + 1}`, { timeout: 15_000 });
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).nth(0)).toContainText("Pick the invoice total and the currency");
    const state = (await (await page.request.get(`/api/projects/${PROJECT}`)).json()) as {
      state: { workflows: Array<{ id: string; nodes: Array<{ id: string; data: Record<string, unknown> }> }> };
    };
    const node = state.state.workflows.find((w) => w.id === "wf-billing")!.nodes.find((n) => n.id === "node-pick")!;
    expect(String(node.data.path)).toMatch(/^invoice\.title\d+0$/);

    // Show done: the accepted item is listed there, with what happened.
    await page.getByRole("tab", { name: /Done/ }).click();
    await expect.poll(() => param(page, "show")).toBe("done");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).nth(0)).toContainText("Accepted");
    await expect(rows(page).nth(0)).toContainText("Pick the invoice number instead");
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-proposal-id", older);
    // done items have no actions
    await expect(page.getByTestId("inbox-accept-all")).toHaveCount(0);
    await expectNoTells(page);
  });

  test("reject, a refused accept, a suggestion arriving live, an unknown id, and the loading and error states", async ({ page }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${PROJECT}/overview`);
    await seed();
    const target = await propose("Pick the customer email");

    // Unknown id: the list stays, with "This item no longer exists".
    await page.goto(`/p/${PROJECT}/inbox/prop_does_not_exist`);
    await expect(page.getByTestId("inbox-missing")).toContainText("This item no longer exists", { timeout: 15_000 });
    await expect(page.locator(VIEW).getByRole("listbox")).toBeVisible();

    // A refused accept: the copy module's sentence, and the item stays pending.
    await page.goto(`/p/${PROJECT}/inbox/${target}`);
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-proposal-id", target, { timeout: 15_000 });
    await page.route(`**/api/projects/${PROJECT}/proposals/${target}/accept`, (route) =>
      route.fulfill({ status: 422, json: { error: { code: "VALIDATION_FAILED", message: "bad_ref: node-pick" } } }),
    );
    await page.getByTestId("inbox-accept-all").click();
    await expect(page.getByTestId("inbox-detail-error")).toContainText("The change would leave the project broken. Fix the issues it lists, then try again.");
    await expect(page.getByTestId("inbox-detail-error")).not.toContainText("VALIDATION_FAILED");
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-status", "pending");
    await expect(rows(page).filter({ hasText: "Pick the customer email" })).toHaveCount(1);
    await page.unroute(`**/api/projects/${PROJECT}/proposals/${target}/accept`);

    // Reject: the row moves to done as Rejected.
    await page.getByTestId("inbox-reject").click();
    await expect(page.getByTestId("inbox-detail")).toHaveAttribute("data-status", "rejected", { timeout: 15_000 });
    await expect(page.getByTestId("inbox-detail-outcome")).toContainText("Rejected");
    await expect(page.getByTestId("inbox-detail-title")).toBeFocused();
    await expect(page.getByTestId("inbox-detail-announcement")).toHaveText("Rejected.");
    await expect(rows(page).filter({ hasText: "Pick the customer email" })).toHaveCount(0);
    await page.goto(`/p/${PROJECT}/inbox?show=done`);
    await expect(rows(page).filter({ hasText: "Pick the customer email" })).toContainText("Rejected", { timeout: 15_000 });

    // Live arrival: a new suggestion appears without a reload (the WebSocket frame invalidates the list).
    await page.goto(`/p/${PROJECT}/inbox`);
    // loaded (rows or the empty state), not still loading
    await expect(page.locator(`${VIEW} [data-slot="list"]:not([data-state="loading"])`)).toBeVisible({ timeout: 15_000 });
    const countBefore = await rows(page).count();
    const reloads: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) reloads.push(frame.url());
    });
    await propose("Pick the due date");
    await expect(rows(page)).toHaveCount(countBefore + 1, { timeout: 15_000 });
    await expect(rows(page).nth(0)).toContainText("Pick the due date");
    expect(reloads).toEqual([]);

    // Loading, then an error with Retry, then the list.
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    await page.route(`**/api/projects/${PROJECT}/proposals`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await held;
      await route.fulfill({ status: 503, json: { error: { code: "REQUEST_FAILED", message: "upstream timeout" } } });
    });
    await page.goto(`/p/${PROJECT}/inbox`);
    await expect(page.locator(`${VIEW} [data-slot="list"][data-state="loading"]`)).toBeVisible({ timeout: 15_000 });
    release();
    const error = page.locator(`${VIEW} [data-slot="list"][data-state="error"]`);
    await expect(error).toContainText("The server couldn't finish that just now. Try again in a moment.", { timeout: 15_000 });
    await expectNoTells(page);
    // With an item in the path, the list's error is the whole answer: no detail that could only say "Loading".
    await page.goto(`/p/${PROJECT}/inbox/${target}`);
    await expect(error).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("inbox-no-selection")).toHaveCount(0);
    await expect(page.getByTestId("inbox-detail")).toHaveCount(0);
    await page.unroute(`**/api/projects/${PROJECT}/proposals`);
    await error.getByRole("button", { name: "Try again" }).click();
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
  });

  test("a viewer sees the actions disabled with the reason; an empty Inbox teaches and links to connecting an agent", async ({ page, browser }) => {
    test.setTimeout(150_000);
    await signIn(page, `/p/${EMPTY_PROJECT}/inbox`);
    await seed();
    const pendingId = await propose("Pick the invoice reference");

    // Empty: the teaching empty state, whose action goes where the sidebar's Agents item goes.
    await page.goto(`/p/${EMPTY_PROJECT}/inbox`);
    const empty = page.locator(`${VIEW} [data-slot="empty-state"]`);
    await expect(empty).toContainText("Your coding agent's suggested changes wait here for your review.", { timeout: 15_000 });
    await expect(empty).toContainText("Connect a coding agent and ask it for a change. Nothing changes in your app until you accept it.");
    await expectAxeClean(page);
    await expectNoTells(page);
    await empty.getByRole("button", { name: "Connect your coding agent" }).click();
    await expect.poll(() => path(page)).toBe(`/p/${EMPTY_PROJECT}/overview`);
    // the done filter is empty too, and says what it is for
    await page.goto(`/p/${EMPTY_PROJECT}/inbox?show=done`);
    await expect(empty).toContainText("Suggested changes you accept or reject move here.", { timeout: 15_000 });

    // Viewer: Accept and Reject are disabled, with the role helper's reason shown.
    const viewerContext = await browser.newContext({ baseURL: "http://127.0.0.1:4173", extraHTTPHeaders: { origin: "http://127.0.0.1:4173" } });
    const viewer = await viewerContext.newPage();
    await signIn(viewer, `/p/${PROJECT}/inbox/${pendingId}`, { email: "viewer@example.com", password: "viewerpass123" });
    await expect(viewer.getByTestId("inbox-detail")).toHaveAttribute("data-proposal-id", pendingId, { timeout: 15_000 });
    const reason = "Viewers can't accept or reject suggested changes. Ask an owner, admin or builder.";
    await expect(viewer.getByTestId("inbox-accept-all")).toHaveAttribute("aria-disabled", "true");
    await expect(viewer.getByTestId("inbox-reject")).toHaveAttribute("aria-disabled", "true");
    await expect(viewer.getByTestId("inbox-detail").getByText(reason).filter({ visible: true })).toHaveCount(1);
    await expectAxeClean(viewer);
    await expectNoTells(viewer);
    await viewerContext.close();
  });
});
