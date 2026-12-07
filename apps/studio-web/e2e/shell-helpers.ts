// Story 7.7: the top bar's controls are menus. The project switcher holds the org's projects and "New project"; the
// environment chip holds the environment signals (sandbox, upgrades, drift, revision, readiness) and carries the working
// revision as `data-current-revision`. These helpers do what the old <select> and buttons did in one step.
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

/** Runs "New project" from the project switcher (today's new-project flow). */
export async function newProject(page: Page): Promise<void> {
  await page.getByTestId("project-switcher").click();
  await page.getByTestId("new-project-button").click();
}

/** Switches to a project of the active org through the project switcher; nothing happens if it is already current. */
export async function pickProject(page: Page, project: string): Promise<void> {
  const switcher = page.getByTestId("project-switcher");
  await expect(switcher).toBeVisible();
  if ((await switcher.getAttribute("data-project")) === project) return;
  await switcher.click();
  await page.getByTestId(`project-switcher-item-${project}`).click();
  await expect(switcher).toHaveAttribute("data-project", project);
}

/** The project the switcher shows. */
export async function currentProject(page: Page): Promise<string> {
  return (await page.getByTestId("project-switcher").getAttribute("data-project")) ?? "";
}

/** The chip's environment and live revision, as the old environment badge read: "Preview r12", or "Preview" when nothing is live. */
export async function environmentLabel(page: Page): Promise<string> {
  const chip = page.getByTestId("env-chip");
  const names: Record<string, string> = { preview: "Preview", production: "Production", sandbox: "Sandbox" };
  const name = names[(await chip.getAttribute("data-env")) ?? ""] ?? "";
  const live = (await chip.getAttribute("data-live-revision")) ?? "";
  return live ? `${name} ${live}` : name;
}

/** Opens the environment chip's menu. */
export async function openEnvironmentMenu(page: Page): Promise<void> {
  await page.getByTestId("env-chip").click();
  await expect(page.getByRole("menu")).toBeVisible();
}

/** Closes an open menu with Esc. */
export async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}

/**
 * Story 8.9: picks a starter template on an empty project's Overview ("What are you building?"), the way a person
 * does: the template's card applies it as one revision. Waits for the picker first; the caller checks what follows.
 */
export async function pickTemplate(page: Page, name: string): Promise<void> {
  const card = page.getByTestId("overview-templates").getByRole("button", { name, exact: true });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
}

/**
 * Story 9.1: picks a workflow through the Workflows page's switcher (the floating header's menu), as the old workflow
 * <select> and selector cards did in one step. Nothing happens if it is already the one on the canvas.
 */
export async function pickWorkflow(page: Page, workflowId: string): Promise<void> {
  const switcher = page.getByTestId("workflow-switcher");
  await expect(switcher).toBeVisible();
  if ((await switcher.getAttribute("data-current")) === workflowId) return;
  await switcher.click();
  await page.getByTestId(`workflow-switcher-item-${workflowId}`).click();
  await expect(switcher).toHaveAttribute("data-current", workflowId);
}
