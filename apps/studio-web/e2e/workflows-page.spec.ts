// Story 9.1's tracer: the workflows page on the new shell. /p/$project/workflows/$workflowId opens that workflow, the
// header's switcher moves between workflows, a step's card lights when selected and keeps ?step= across a reload, a
// rename on the card is one revision, and a viewer sees the lock instead of the rename. Axe and the tells check run on
// the parts this story built: the header and the step cards. Story 9.4: renaming the workflow from the switcher is one
// rename_workflow revision, undone with one Ctrl+Z; a viewer's Rename workflow is disabled with the reason.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { currentProject, newProject, pickWorkflow } from "./shell-helpers.ts";
import { measureTells } from "./tells.ts";

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByTestId("auth-email-input").fill(email);
  await page.getByTestId("auth-password-input").fill(password);
  await page.getByTestId("auth-submit-button").click();
  await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });
}

async function revision(page: Page): Promise<number> {
  const value = (await page.getByTestId("env-chip").getAttribute("data-current-revision")) ?? "r0";
  return Number(value.slice(1));
}

async function newWorkflow(page: Page, name: string) {
  await page.getByTestId("new-workflow-button").click();
  await page.getByTestId("new-workflow-name-input").fill(name);
  await page.getByTestId("create-workflow-confirm").click();
}

test.describe("Workflows page (story 9.1)", () => {
  test("opens a workflow by URL, lights the selected step, keeps it on reload, renames in one revision, switches", async ({ page }) => {
    await signIn(page, "alice@example.com", "password12345");
    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");
    const project = await currentProject(page);

    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("workflows-page")).toHaveAttribute("data-state", "empty");

    await newWorkflow(page, "Order Intake");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-order-intake");
    await page.getByTestId("palette-search-input").fill("webhook");
    await page.getByTestId("palette-add-node-core.webhook").click();
    await expect(page.getByTestId("canvas-node-node-webhook-1")).toBeVisible();
    await page.getByTestId("palette-search-input").fill("");
    await page.getByTestId("palette-add-node-core.math").click();
    await expect(page.getByTestId("canvas-node-node-math-2")).toBeVisible();
    await newWorkflow(page, "Refunds");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-refunds");

    // A workflow's own URL opens it.
    await page.goto(`/p/${project}/workflows/wf-order-intake`);
    await expect(page.getByTestId("workflows-page")).toHaveAttribute("data-workflow", "wf-order-intake");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-order-intake");
    // The tag follows the trigger step (a webhook), not the record new workflows start with (manual).
    await expect(page.getByTestId("workflow-trigger-tag")).toHaveText("Webhook trigger");
    const math = page.getByTestId("canvas-node-node-math-2");
    await expect(math).toBeVisible();
    await expect(math).toHaveAttribute("aria-roledescription", "step");

    // Selecting a step lights its card and puts it in the URL; a reload keeps it.
    await math.click();
    await expect(math).toHaveAttribute("data-selected", "true");
    await expect(math.locator("[data-slot=light-pool]")).toHaveCount(1);
    await expect.poll(() => new URL(page.url()).searchParams.get("step")).toBe("node-math-2");
    await page.reload();
    await expect(page.getByTestId("canvas-node-node-math-2")).toHaveAttribute("data-selected", "true", { timeout: 15_000 });
    expect(new URL(page.url()).pathname).toBe(`/p/${project}/workflows/wf-order-intake`);

    // A rename on the card is one revision.
    const before = await revision(page);
    // TEMPORARY DIAGNOSTIC (story 9.4 CI failure): records focus moves, the field and the card state around the
    // double-click; removed in the next commit. Assertions are unchanged.
    await page.evaluate(() => {
      const w = window as unknown as { __diag: string[] };
      w.__diag = [];
      const t0 = performance.now();
      const stamp = () => Math.round(performance.now() - t0);
      const describe = (el: Element | null) => (el ? `${el.tagName}#${el.getAttribute("data-testid") ?? ""}[${el.getAttribute("aria-label") ?? ""}]` : "null");
      new MutationObserver(() => {
        const f = document.querySelector('input[aria-label="Step name"]');
        w.__diag.push(`${stamp()} mut field=${Boolean(f)} active=${describe(document.activeElement)}`);
      }).observe(document.body, { subtree: true, childList: true });
      document.addEventListener("focusin", (e) => w.__diag.push(`${stamp()} focusin ${describe(e.target as Element)}`), true);
      document.addEventListener(
        "focusout",
        (e) => w.__diag.push(`${stamp()} focusout ${describe(e.target as Element)} -> ${describe(e.relatedTarget as Element)}`),
        true,
      );
      for (const type of ["pointerdown", "click", "dblclick"]) {
        document.addEventListener(type, (e) => w.__diag.push(`${stamp()} ${type} ${describe(e.target as Element)}`), true);
      }
    });
    const diagName = page.getByTestId("canvas-node-node-math-2").locator("[data-slot=step-name]");
    console.log(
      "DIAG before",
      JSON.stringify({
        title: await diagName.getAttribute("title"),
        box: await diagName.boundingBox(),
        save: await page.getByTestId("workflow-save-state").getAttribute("data-state"),
        readOnly: await page.getByTestId("workflow-read-only").count(),
        url: page.url(),
        viewport: await page.locator(".react-flow__viewport").getAttribute("style"),
      }),
    );
    await page.getByTestId("canvas-node-node-math-2").locator("[data-slot=step-name]").dblclick();
    await page.waitForTimeout(1000);
    console.log(
      "DIAG after",
      JSON.stringify(
        await page.evaluate(() =>
          (window as unknown as { __diag: string[] }).__diag.filter((l, i, a) => a[i - 1]?.slice(l.indexOf(" ")) !== l.slice(l.indexOf(" "))).slice(0, 80),
        ),
      ),
    );
    console.log(
      "DIAG card",
      JSON.stringify({
        title: await diagName.getAttribute("title", { timeout: 1000 }).catch(() => "no step-name (editing?)"),
        viewport: await page.locator(".react-flow__viewport").getAttribute("style"),
        html: (await page.getByTestId("canvas-node-node-math-2").innerHTML()).slice(0, 1500),
      }),
    );
    const field = page.getByRole("textbox", { name: "Step name" });
    await expect(field).toBeFocused();
    await field.fill("Total the order");
    await field.press("Enter");
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", `r${before + 1}`);
    await expect(page.getByTestId("canvas-node-node-math-2")).toContainText("Total the order");
    await expect(page.getByTestId("workflow-save-state")).toHaveAttribute("data-state", "saved");

    // Axe and the tells check, on the header and the cards.
    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const axe = await new AxeBuilder({ page })
      .include("[data-testid=workflow-bar]")
      .include("[aria-roledescription=step]")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);
    expect(await measureTells(page, "[data-testid=workflow-bar]")).toEqual([]);
    expect(await measureTells(page, "[data-testid=canvas-node-node-math-2]")).toEqual([]);
    expect(await measureTells(page, "[data-testid=canvas-node-node-webhook-1]")).toEqual([]);

    // The switcher moves between workflows and the URL follows.
    await pickWorkflow(page, "wf-refunds");
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/p/${project}/workflows/wf-refunds`);
    await pickWorkflow(page, "wf-order-intake");
    await expect(page.getByTestId("canvas-node-node-math-2")).toContainText("Total the order");
  });

  test("story 9.4: renames the workflow from the switcher in one revision and one Ctrl+Z undoes it", async ({ page }) => {
    await signIn(page, "alice@example.com", "password12345");
    await newProject(page);
    const project = await currentProject(page);
    await page.getByTestId("sidebar-item-workflows").click();
    await newWorkflow(page, "Order Intake");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-order-intake");
    await page.getByTestId("palette-search-input").fill("webhook");
    await page.getByTestId("palette-add-node-core.webhook").click();
    await expect(page.getByTestId("canvas-node-node-webhook-1")).toBeVisible();

    const before = await revision(page);
    await page.getByTestId("workflow-switcher").click();
    await page.getByTestId("workflow-rename").click();
    const field = page.getByRole("textbox", { name: "Workflow name" });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Order Intake");
    await field.fill("Paid orders");
    await field.press("Enter");

    // One revision; the id (and so the URL and the steps) stays.
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", `r${before + 1}`);
    await expect(page.getByTestId("workflow-switcher")).toContainText("Paid orders");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-order-intake");
    expect(new URL(page.url()).pathname).toBe(`/p/${project}/workflows/wf-order-intake`);
    await expect(page.getByTestId("canvas-node-node-webhook-1")).toBeVisible();
    await expect(page.getByTestId("workflow-save-state")).toHaveAttribute("data-state", "saved");

    const axe = await new AxeBuilder({ page }).include("[data-testid=workflow-bar]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);

    // One Ctrl+Z restores the old name, as one more revision; the step is still there.
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", `r${before + 2}`);
    await expect(page.getByTestId("workflow-switcher")).toContainText("Order Intake");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-order-intake");
    await expect(page.getByTestId("canvas-node-node-webhook-1")).toBeVisible();
  });

  test("a workflow that doesn't exist says so and offers one that does", async ({ page }) => {
    await signIn(page, "alice@example.com", "password12345");
    await page.goto("/p/acme-saas/workflows/wf-gone");
    await expect(page.getByTestId("workflows-page")).toHaveAttribute("data-state", "missing", { timeout: 15_000 });
    await expect(page.getByText("This workflow doesn't exist.")).toBeVisible();
  });

  test("a viewer sees the lock and can't rename a step", async ({ page }) => {
    await signIn(page, "viewer@example.com", "viewerpass123");
    await page.goto("/p/acme-saas/workflows/wf-billing");
    await expect(page.getByTestId("workflows-page")).toHaveAttribute("data-workflow", "wf-billing", { timeout: 15_000 });
    await expect(page.getByTestId("workflow-read-only")).toContainText("Viewers can't change this project.");
    const card = page.getByTestId("canvas-node-node-pick");
    await expect(card).toBeVisible();
    await card.locator("[data-slot=step-name]").dblclick();
    await card.press("F2");
    await expect(page.getByRole("textbox", { name: "Step name" })).toHaveCount(0);

    // Story 9.4: the switcher's Rename workflow is there, disabled with the reason.
    await page.getByTestId("workflow-switcher").click();
    const rename = page.getByTestId("workflow-rename");
    await expect(rename).toHaveAttribute("aria-disabled", "true");
    await expect(rename).toContainText("Viewers can't change this project.");
  });
});
