import { expect, test } from "@playwright/test";
import { addField, pickOption } from "./data-helpers.ts";
import { currentProject, newProject } from "./shell-helpers.ts";

test.describe("Data tables: New table, the Fields tab, and the SQL, route and workspace_id isolation previews (Real Backend)", () => {
  test("creates invoices from New table (turning on dynamic-entities), rejects reserved route prefixes, adds 4 typed fields, previews SQL DDL / CRUD routes / workspace_id isolation, persists across F5 reload, and guards destructive field removal with a typed confirm", async ({
    page,
  }) => {
    await page.goto("/");

    // Sign in as owner against real Better Auth + STUDIO_DB
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();

    // Create a dedicated empty project for this spec
    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");
    const createdProjectSlug = await currentProject(page);
    expect(createdProjectSlug).toMatch(/^project-\d+$/);

    // Navigate to Data
    await page.getByTestId("sidebar-item-data").click();
    await expect(page.getByTestId("view-data")).toBeVisible();

    // 1. Story 10.9: New table is a sheet; with the Data tables brick off it says creating the table turns it on.
    await page.getByTestId("data-new-table").click();
    const sheet = page.locator("[data-slot=sheet]");
    await expect(sheet.getByTestId("new-table-brick-off")).toBeVisible();

    // 2. A reserved brick route prefix ("wallet") is refused, with the reason, and nothing is sent.
    await sheet.getByTestId("new-table-name").fill("wallet");
    await sheet.getByTestId("new-table-create").click();
    await expect(sheet).toContainText("A brick already serves routes at /api/wallet.");
    await expect(sheet.getByTestId("new-table-create")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");

    // 3. invoices with its first field, amount (number, required): one revision, which also turns on dynamic-entities.
    await sheet.getByTestId("new-table-name").fill("invoices");
    await sheet.getByTestId("new-table-field-name").fill("amount");
    await pickOption(sheet, "Type", "number");
    await sheet.getByTestId("new-table-create").click();
    await expect(page.locator("[data-slot=sheet]")).toHaveCount(0);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r1");
    await expect(page.getByTestId("entity-list-item-invoices")).toBeVisible();
    // A saved new table opens on its Fields tab, saying it was created
    await expect(page.getByTestId("fields-created")).toBeVisible();

    // 4. The other fields, one revision each: status enum(draft|paid|void) required, customer_email string required
    //    unique indexed, paid_at datetime
    await addField(page, { name: "status", type: "enum", values: "draft, paid, void", required: true });
    await addField(page, { name: "customer_email", type: "string", required: true, unique: true, indexed: true });
    await addField(page, { name: "paid_at", type: "datetime" });
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r4");

    // 5. The field table and the SQL preview render as a table and in mono
    const designerStyles = await page.evaluate(() => {
      const table = document.querySelector('[data-testid="fields-tab"] table');
      const row = document.querySelector('[data-testid="field-row-amount"]')?.closest("tr");
      const ddl = document.querySelector('[data-testid="entity-sql-ddl-code"]');
      if (!table || !row || !ddl) return null;
      return {
        tableDisplay: window.getComputedStyle(table).display,
        tableWidth: table.getBoundingClientRect().width,
        rowDisplay: window.getComputedStyle(row).display,
        ddlFontFamily: window.getComputedStyle(ddl).fontFamily,
      };
    });
    expect(designerStyles).not.toBeNull();
    expect(designerStyles!.tableDisplay).toBe("table");
    expect(designerStyles!.tableWidth).toBeGreaterThan(400);
    expect(designerStyles!.rowDisplay).toBe("table-row");
    expect(designerStyles!.ddlFontFamily.toLowerCase()).toContain("mono");

    // 6. The SQLite DDL, REST CRUD routes and workspace_id isolation previews of the saved table
    const ddlCode = page.getByTestId("entity-sql-ddl-code");
    await expect(ddlCode).toContainText('CREATE TABLE IF NOT EXISTS "ent_invoices"');
    await expect(ddlCode).toContainText('"workspace_id" TEXT NOT NULL');
    await expect(ddlCode).toContainText(`"status" TEXT NOT NULL CHECK ("status" IN ('draft', 'paid', 'void'))`);
    await expect(ddlCode).toContainText('UNIQUE("workspace_id", "customer_email")');
    await expect(ddlCode).toContainText(
      'CREATE INDEX IF NOT EXISTS "idx_ent_invoices_workspace_customer_email" ON "ent_invoices"("workspace_id", "customer_email")',
    );
    await expect(page.getByTestId("entity-crud-routes-preview")).toContainText("POST /api/entities/invoices");
    await expect(page.getByTestId("entity-isolation-sql-code")).toContainText('WHERE "workspace_id" = :ctx.workspaceId');

    // 7. Reload page (F5) and verify invoices and its 4 fields, in order, persist from BlueprintDO
    await page.reload();
    await expect(page.getByTestId("studio-shell")).toBeVisible();
    await expect(page.getByTestId("project-switcher")).toHaveAttribute("data-project", createdProjectSlug);
    await page.getByTestId("sidebar-item-data").click();
    await expect(page.getByTestId("entity-list-item-invoices")).toBeVisible();
    await page.getByRole("tab", { name: /Fields/ }).click();
    await expect.poll(() => page.getByTestId(/^field-row-/).allTextContents()).toEqual(["amount", "status", "customer_email", "paid_at"]);
    // Each field kept its settings: required, unique and indexed survive the reload.
    const row = (field: string) => page.getByTestId(`field-row-${field}`).locator("xpath=ancestor::tr");
    await expect(row("amount")).toContainText("Required");
    await expect(row("status")).toContainText("Required");
    await expect(row("status")).toContainText("One of draft, paid, void");
    await expect(row("customer_email")).toContainText("Required");
    await expect(row("customer_email")).toContainText("Unique");
    await expect(row("customer_email")).toContainText("Indexed");
    await expect(row("paid_at")).toContainText("Optional");

    // 8. Removing paid_at names the data lost and waits for its name, then is one revision
    await page.getByRole("button", { name: "More actions for field paid_at of invoices" }).click();
    await page.getByRole("menuitem", { name: "Remove field" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("The paid_at value of every record in invoices, in every workspace, is deleted.");
    await expect(dialog.getByRole("button", { name: /^Remove field/ })).toHaveAttribute("aria-disabled", "true");
    await dialog.getByRole("textbox", { name: "Type paid_at to confirm" }).fill("paid_at");
    await dialog.getByRole("button", { name: /^Remove field/ }).click();
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r5");
    await expect(page.getByTestId("field-row-paid_at")).toHaveCount(0);
    await expect(ddlCode).not.toContainText('"paid_at"');
  });
});
