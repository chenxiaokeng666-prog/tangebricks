import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { stubImportApi } from "./import-api-stubs.ts";
import { pickProject } from "./shell-helpers.ts";

// Story 6.13: import your own API from Studio: paste a spec URL, see the report, choose operations, acknowledge the
// losses, approve (the same proposal the MCP import_api tool creates, accepted by this human session), and the imported
// API's operations appear as workflow nodes in this project's palette.

async function signInAsAlice(page: Page) {
  await page.goto("/");
  const authScreen = page.getByTestId("auth-screen");
  const shell = page.getByTestId("studio-shell");
  await expect(authScreen.or(shell)).toBeVisible({ timeout: 15_000 });
  if (await authScreen.isVisible()) {
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();
  }
  await expect(shell).toBeVisible({ timeout: 15_000 });
  await pickProject(page, "acme-saas");
}

test("Story 6.13: import an API from a spec URL, review the report, acknowledge and approve", async ({ page }) => {
  const { proposalBodies } = await stubImportApi(page);
  await signInAsAlice(page);
  await page.getByTestId("sidebar-item-bricks").click();
  await page.getByTestId("import-api-open").click();
  const dialog = page.getByTestId("import-api-dialog");
  await expect(dialog).toBeVisible();

  await page.getByTestId("import-api-url").fill("https://specs.example/petstore.json");
  await page.getByTestId("import-api-app").fill("petstore");
  await page.getByTestId("import-api-preview").click();
  await expect(page.getByTestId("import-api-report")).toBeVisible();
  await expect(page.getByTestId("import-api-summary-approximated")).toContainText("1");
  await expect(page.getByTestId("import-api-blocking-getStatus")).toBeVisible();

  // Approve stays off until every loss is acknowledged.
  await expect(page.getByTestId("import-api-approve")).toBeDisabled();
  await page.getByTestId("import-api-acknowledge").check();
  await expect(page.getByTestId("import-api-approve")).toBeEnabled();
  await page.getByTestId("import-api-approve").click();
  await expect(page.getByTestId("import-api-done")).toContainText("int:petstore");
  expect(proposalBodies[0]).toMatchObject({ app: "petstore", operations: ["listPets"], source: { kind: "url", url: "https://specs.example/petstore.json" } });

  await page.getByTestId("import-api-close").click();
  // Story 10.1: the project's imports are the Imported APIs tab.
  await page.getByRole("tab", { name: /^Imported APIs/ }).click();
  await expect(page.getByTestId("imported-integration-card-petstore")).toContainText("Imported");
});
