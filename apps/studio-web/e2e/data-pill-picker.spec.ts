import { expect, test } from "@playwright/test";
import { chooseSetting, fillSetting, insertPill, pills, saveStep, savedSettings, selectStep } from "./inspector-helpers.ts";
import { currentProject, newProject, pickProject, pickWorkflow } from "./shell-helpers.ts";

test.describe("Structured Data-Pill Picker ({{steps.nodeId.output.field}}) and dynamic data-driven ports (Real Backend)", () => {
  test("builds 'When invoice created -> if status == paid -> format & send email to customer_email' with zero typed '{{' expressions and persists across F5 reload", async ({
    page,
  }) => {
    await page.goto("/");

    // Sign in as owner against real Better Auth + STUDIO_DB
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();

    // Create a dedicated empty project for Data-Pill Picker E2E
    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");
    const createdProjectSlug = await currentProject(page);
    expect(createdProjectSlug).toMatch(/^project-\d+$/);

    // 1. Navigate to Data (Entities) view, turn on dynamic-entities, and create `invoices` entity
    await page.getByTestId("sidebar-item-data").click();
    await expect(page.getByTestId("view-data")).toBeVisible();

    // Story 10.7: New table opens the designer, which offers to turn on dynamic-entities
    await page.getByTestId("data-new-table").click();
    await page.getByTestId("turn-on-dynamic-entities-button").click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r1");

    await page.getByTestId("new-entity-button").click();
    await page.getByTestId("entity-name-input").fill("invoices");

    // Field 0: amount (number)
    await page.getByTestId("field-name-input-0").fill("amount");
    await page.getByTestId("field-type-select-0").selectOption("number");

    // Field 1: status (enum: draft, sent, paid)
    await page.getByTestId("add-field-button").click();
    await page.getByTestId("field-name-input-1").fill("status");
    await page.getByTestId("field-type-select-1").selectOption("enum");
    await page.getByTestId("field-enum-values-input-1").fill("draft, sent, paid");

    // Field 2: customer_email (string)
    await page.getByTestId("add-field-button").click();
    await page.getByTestId("field-name-input-2").fill("customer_email");
    await page.getByTestId("field-type-select-2").selectOption("string");

    await page.getByTestId("save-entity-button").click();
    await expect(page.getByTestId("entity-saved-badge")).toBeVisible();

    // 2. Navigate to Workflows tab and create "Invoice Paid Email Flow"
    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("view-workflows")).toBeVisible();

    await page.getByTestId("new-workflow-button").click();
    await page.getByTestId("new-workflow-name-input").fill("Invoice Paid Email Flow");
    await page.getByTestId("create-workflow-confirm").click();
    await expect(page.getByTestId("workflow-switcher")).toHaveAttribute("data-current", "wf-invoice-paid-email-flow");

    // 3. Add Brick Event Trigger, If Condition, and Format Template nodes from Palette
    const trigNodeId = "node-brick-event-1";
    const ifNodeId = "node-if-2";
    const formatNodeId = "node-format-template-3";

    await page.getByTestId("palette-add-node-core.brick_event").click();
    await expect(page.getByTestId(`canvas-node-${trigNodeId}`)).toBeVisible();

    await page.getByTestId("palette-add-node-core.if").click();
    await expect(page.getByTestId(`canvas-node-${ifNodeId}`)).toBeVisible();

    await page.getByTestId("palette-add-node-core.format_template").click();
    await expect(page.getByTestId(`canvas-node-${formatNodeId}`)).toBeVisible();

    // 4. Select Trigger node, bind it to `invoices` entity, verify dynamic `col-*` ports, and save
    await selectStep(page, trigNodeId);
    await chooseSetting(page, "entity", "invoices");
    await expect(page.getByTestId("dynamic-port-out-col-id")).toHaveText("id: string");
    await expect(page.getByTestId("dynamic-port-out-col-amount")).toHaveText("amount: number");
    await expect(page.getByTestId("dynamic-port-out-col-status")).toHaveText("status: string");
    await expect(page.getByTestId("dynamic-port-out-col-customer_email")).toHaveText("customer_email: string");
    await saveStep(page);

    // 5. Connect wires: trigNodeId::out -> ifNodeId::in, and ifNodeId::true -> formatNodeId::in
    const wireSource = page.getByTestId("wire-source-select");
    const wireTarget = page.getByTestId("wire-target-select");
    const wireConnectBtn = page.getByTestId("wire-connect-button");

    await wireSource.selectOption(`${trigNodeId}::out`);
    await wireTarget.selectOption(`${ifNodeId}::in`);
    await wireConnectBtn.click();

    await wireSource.selectOption(`${ifNodeId}::true`);
    await wireTarget.selectOption(`${formatNodeId}::in`);
    await wireConnectBtn.click();

    // 6. Select `ifNodeId` and pick `status` from "Data from earlier steps" with ZERO typed '{{' expressions
    await selectStep(page, ifNodeId);
    await insertPill(page, "field", trigNodeId, "status");
    await expect(pills(page, "field")).toHaveText(["status"]);
    await fillSetting(page, "value", "paid");
    await saveStep(page);

    // 7. Select `formatNodeId` and pick `customer_email`, `id`, and `amount` with ZERO typed '{{' expressions
    await selectStep(page, formatNodeId);
    await insertPill(page, "to", trigNodeId, "customer_email");
    await expect(pills(page, "to")).toHaveText(["customer_email"]);
    await insertPill(page, "template", trigNodeId, "id");
    await insertPill(page, "template", trigNodeId, "amount");
    await expect(pills(page, "template")).toHaveText(["id", "amount"]);
    await saveStep(page);

    // 8. Reload page (F5) and verify BlueprintDO persisted all Data-Pill bindings
    await page.reload();
    await expect(page.getByTestId("studio-shell")).toBeVisible();

    await pickProject(page, createdProjectSlug);

    await page.getByTestId("sidebar-item-workflows").click();
    await expect(page.getByTestId("view-workflows")).toBeVisible();
    await pickWorkflow(page, "wf-invoice-paid-email-flow");

    await selectStep(page, ifNodeId);
    await expect(pills(page, "field")).toHaveText(["status"]);
    const persistedIfConfig = await savedSettings(page);
    expect(persistedIfConfig.field).toBe(`{{steps.${trigNodeId}.output.status}}`);
    expect(persistedIfConfig.value).toBe("paid");

    await selectStep(page, formatNodeId);
    await expect(pills(page, "to")).toHaveText(["customer_email"]);
    await expect(pills(page, "template")).toHaveText(["id", "amount"]);

    const persistedFormatConfig = await savedSettings(page);
    expect(persistedFormatConfig.to).toBe(`{{steps.${trigNodeId}.output.customer_email}}`);
    expect(String(persistedFormatConfig.template)).toContain(`{{steps.${trigNodeId}.output.id}}`);
    expect(String(persistedFormatConfig.template)).toContain(`{{steps.${trigNodeId}.output.amount}}`);
  });
});
