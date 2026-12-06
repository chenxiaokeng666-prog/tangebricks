import { expect, test } from "@playwright/test";
import { importTemplate, pickProject } from "./shell-helpers.ts";

// Story 8.8: the Overview's preset buttons are gone (story 8.9 brings back a template picker). An empty project's
// Overview shows a minimal placeholder that leads to Bricks; a template applied through the import endpoint shows up in
// What's in your app, and its pre-laid-out workflow renders on the canvas. The template goes in through the API, not
// the UI, so this is not the onboarding path a person takes: that returns with story 8.9's template picker.
test.describe("A starter template applied through the import API, with its layout kept", () => {
  test("an empty project shows the placeholder; stripe-discord-ops applied at rev 1 fills What's in your app and the canvas", async ({ page }) => {
    await page.goto("/");

    // Sign in as owner
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();

    const emptyProjectSlug = `onboarding-tpl-${Date.now().toString(36).slice(-5)}`;
    const createRes = await page.request.post("/api/projects", {
      data: {
        slug: emptyProjectSlug,
        name: "Onboarding Template Test",
      },
    });
    expect(createRes.ok()).toBeTruthy();

    await page.reload();
    await expect(page.getByTestId("studio-shell")).toBeVisible();
    await pickProject(page, emptyProjectSlug);

    // 1. The empty project's placeholder: what to do first, and a way to Bricks
    const empty = page.getByTestId("overview-empty-state");
    await expect(empty).toBeVisible();
    await expect(empty.getByRole("button", { name: "Open Bricks" })).toBeVisible();

    // 2. Apply stripe-discord-ops: What's in your app lists its bricks and data table
    await importTemplate(page, emptyProjectSlug, "stripe-discord-ops");
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r1");
    await expect(page.getByTestId("overview-contents")).toBeVisible();
    // seven bricks, five of them named, and a link to all of them
    await expect(page.getByTestId("overview-contents-bricks")).toHaveAttribute("data-count", "7");
    await expect(page.getByTestId("overview-contents-bricks").getByRole("link", { name: "View all 7 bricks" })).toBeVisible();
    await expect(page.getByTestId("overview-tables-payment_events")).toBeVisible();

    // 3. Navigate to Workflows view and verify pre-laid-out nodes render on React Flow canvas
    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("view-workflows")).toBeVisible();
    await expect(page.getByTestId("workflow-reactflow-canvas")).toBeVisible();
    await expect(page.getByTestId("canvas-node-n_stripe_webhook")).toBeVisible();
    await expect(page.getByTestId("canvas-node-n_discord_notify")).toBeVisible();

    // 4. Story 16: the operator funnel report (/api/admin/*) is for platform operators only; a signed-in project owner
    // is refused. The funnel aggregation itself is covered by apps/studio-api/test/templates-and-funnel.test.ts.
    const funnelRes = await page.request.get("/api/admin/onboarding-funnel");
    expect(funnelRes.status()).toBe(403);
  });
});
