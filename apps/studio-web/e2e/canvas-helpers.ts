// Story 9.6: building a workflow on the canvas the way a builder does. The trigger comes from 'Choose a trigger' (an
// empty workflow's card, story 9.5); every other step is added at the '+' under an output, with the step picker, and
// arrives connected to that output. There is no palette and no drag-and-drop.
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

/** Picks the trigger on an empty workflow's 'Choose a trigger' card; an event names its brick event (its step type). */
export async function chooseTrigger(page: Page, kind: "manual" | "webhook" | "schedule" | "queue" | "event", event?: string) {
  const card = page.getByTestId("choose-a-trigger");
  await card.getByTestId(`trigger-chooser-kind-${kind}`).click();
  if (kind === "event") await card.getByTestId(`trigger-chooser-choice-${event}`).click();
  await expect(page.getByTestId("canvas-node-trigger")).toBeVisible();
}

/**
 * Adds a step of `type` after step `after`, on its `output` (default `out`; `true` is an If's yes): opens the '+',
 * searches (`search`, else the words of its type), and picks the row. With `id` (`node-<type>-<n>`, n the workflow's
 * step count after the add), it waits for that step's card.
 */
export async function addStep(page: Page, after: string, type: string, options: { output?: string; search?: string; id?: string } = {}) {
  const output = options.output ?? "out";
  await page.getByTestId(`step-add-${after}-${output}`).click();
  const picker = page.getByTestId("step-picker");
  await expect(picker).toBeVisible();
  await picker.getByTestId("step-picker-search").fill(options.search ?? type.replace(/^core\./, "").replace(/[_.]/g, " "));
  await picker.getByTestId(`step-picker-item-${type}`).click();
  await expect(picker).toHaveCount(0);
  if (options.id) await expect(page.getByTestId(`canvas-node-${options.id}`)).toBeVisible();
}
