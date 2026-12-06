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
 * Story 8.8: applies a starter template to a project the way the old Overview's preset buttons did (the import endpoint,
 * with the template's own blueprint from src/types.ts, loaded from the dev server), then reloads so Studio shows it. The
 * template picker comes back on Overview with story 8.9.
 */
export async function importTemplate(page: Page, project: string, template: string): Promise<void> {
  const status = await page.evaluate(
    async ({ project, template }) => {
      const typesModule = "/src/types.ts";
      const { PRESET_BLUEPRINTS } = (await import(/* @vite-ignore */ typesModule)) as { PRESET_BLUEPRINTS: Record<string, Record<string, unknown>> };
      const res = await fetch(`/api/projects/${encodeURIComponent(project)}/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ bundle: { ...PRESET_BLUEPRINTS[template], project }, mode: "replace", templateId: template }),
      });
      return res.status;
    },
    { project, template },
  );
  expect(status).toBe(200);
  await page.reload();
  await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });
}
