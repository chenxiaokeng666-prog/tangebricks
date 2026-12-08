import { expect, test } from "@playwright/test";
import { fillSetting, insertPill, inspector, pills, saveStep, savedSettings, selectStep, setting } from "./inspector-helpers.ts";
import { newProject } from "./shell-helpers.ts";

test.describe("Data-Pill Expression Mode Validation & Dynamic Placeholder Ports (Real Backend)", () => {
  test("exposes ph-* template placeholder ports, validates raw step expressions against upstream ancestors, and removes pill chips", async ({ page }) => {
    await page.goto("/");

    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();

    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");

    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("view-workflows")).toBeVisible();

    await page.getByTestId("new-workflow-button").click();
    await page.getByTestId("new-workflow-name-input").fill("Template Pill Validation Flow");
    await page.getByTestId("create-workflow-confirm").click();

    await page.getByTestId("palette-add-node-core.webhook").click();
    await expect(page.getByTestId("canvas-node-node-webhook-1")).toBeVisible();

    await page.getByTestId("palette-add-node-core.format_template").click();
    await expect(page.getByTestId("canvas-node-node-format-template-2")).toBeVisible();

    // Connect webhook -> format_template
    await page.getByTestId("wire-source-select").selectOption("node-webhook-1::out");
    await page.getByTestId("wire-target-select").selectOption("node-format-template-2::in");
    await page.getByTestId("wire-connect-button").click();

    // Select format_template and verify dynamic ph-* placeholder port when typing a placeholder
    await selectStep(page, "node-format-template-2");
    await fillSetting(page, "template", "Hello {{customer_name}}");
    await expect(page.getByTestId("dynamic-port-in-ph-customer_name")).toHaveText("customer_name: string");

    // Pick `out` from `node-webhook-1` through "Data from earlier steps"
    await insertPill(page, "to", "node-webhook-1", "out");
    await expect(pills(page, "to")).toHaveCount(1);

    // "Edit as text" shows the raw expression, and an unknown step is flagged
    await setting(page, "to").getByRole("button", { name: "Edit as text" }).click();
    const rawInput = setting(page, "to").locator("input");
    await rawInput.fill("{{steps.unknown_step.output.email}}");
    await rawInput.blur(); // a field shows its error after blur
    await expect(setting(page, "to")).toContainText("Node 'unknown_step' is not an upstream ancestor");
    await expect(inspector(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();

    // Restore the valid pill as text and save
    await rawInput.fill("{{steps.node-webhook-1.output.out}}");
    await expect(setting(page, "to")).not.toContainText("is not an upstream ancestor");
    await saveStep(page);
    expect((await savedSettings(page)).to).toBe("{{steps.node-webhook-1.output.out}}");
  });
});
