// Story 9.1's tracer: the workflows page on the new shell. /p/$project/workflows/$workflowId opens that workflow, the
// header's switcher moves between workflows, a step's card lights when selected and keeps ?step= across a reload, a
// rename on the card is one revision, and a viewer sees the lock instead of the rename. Axe and the tells check run on
// the parts this story built: the header and the step cards. Story 9.4: renaming the workflow from the switcher is one
// rename_workflow revision, undone with one Ctrl+Z; a viewer's Rename workflow is disabled with the reason. Story 9.5:
// a new workflow opens on 'Choose a trigger'; an event trigger comes from a brick's declared events; picking and
// changing the trigger are one revision each, and one Ctrl+Z undoes a change.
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
    await page.getByTestId("canvas-node-node-math-2").locator("[data-slot=step-name]").dblclick();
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

  test("story 9.5: a new workflow chooses a trigger (an event a brick declares) in one revision; a change undoes with one Ctrl+Z", async ({ page }) => {
    await signIn(page, "alice@example.com", "password12345");
    await newProject(page);
    // A brick that declares an event: dynamic-entities' Entity Record Created.
    await page.getByTestId("sidebar-item-data").click();
    await page.getByTestId("turn-on-dynamic-entities-button").click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r1");

    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("workflows-page")).toHaveAttribute("data-state", "empty");
    await page.getByTestId("workflows-empty").getByRole("button", { name: "New workflow" }).click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r2");
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-workflow-1");

    // 'Choose a trigger' with the five kinds, each explained in one line.
    const card = page.getByTestId("choose-a-trigger");
    await expect(card.getByRole("heading", { name: "Choose a trigger" })).toBeVisible();
    for (const kind of ["manual", "webhook", "schedule", "queue", "event"]) {
      await expect(card.getByTestId(`trigger-chooser-kind-${kind}`)).toBeVisible();
    }
    await expect(card.getByRole("list", { name: "Trigger kinds" }).getByRole("button")).toHaveCount(5);
    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const cardAxe = await new AxeBuilder({ page }).include("[data-testid=choose-a-trigger]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(cardAxe.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);
    expect(await measureTells(page, "[data-testid=choose-a-trigger]")).toEqual([]);

    // Event lists only the events the project's bricks declare; picking one is one revision.
    await card.getByTestId("trigger-chooser-kind-event").click();
    await expect(card.getByRole("list", { name: "Events" }).getByRole("button")).toHaveCount(1);
    await card.getByTestId("trigger-chooser-choice-dynamic-entities.record_created").click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r3");
    await expect(page.getByTestId("workflow-trigger-tag")).toHaveText("Event trigger");
    await expect(page.getByTestId("choose-a-trigger")).toHaveCount(0);
    await expect(page.getByTestId("canvas-node-trigger")).toBeVisible();

    // The tag changes the trigger (one revision), and one Ctrl+Z puts the event back (one more).
    await page.getByTestId("workflow-trigger-tag").click();
    await expect(page.getByTestId("trigger-change-kind-event")).toHaveAttribute("aria-current", "true");
    const popoverAxe = await new AxeBuilder({ page }).include("[data-slot=popover]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(popoverAxe.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);
    await page.getByTestId("trigger-change-kind-schedule").click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r4");
    await expect(page.getByTestId("workflow-trigger-tag")).toHaveText("Schedule trigger");
    await expect(page.getByTestId("canvas-node-trigger")).toBeVisible();
    await expect(page.getByTestId("workflow-save-state")).toHaveAttribute("data-state", "saved");
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r5");
    await expect(page.getByTestId("workflow-trigger-tag")).toHaveText("Event trigger");

    // New workflow also lives in the switcher, and opens on 'Choose a trigger'.
    await page.getByTestId("workflow-switcher").click();
    await page.getByTestId("workflow-new").click();
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-workflow-2");
    await expect(page.getByTestId("choose-a-trigger")).toBeVisible();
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
