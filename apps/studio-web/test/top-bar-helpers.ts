// Story 7.7: the top bar's signals live in menus (the environment chip's, the project switcher's, the account menu's).
// These open one the way a user would and return it.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";

/** Clicks the trigger with this test id and returns the menu it opens. */
export async function openMenu(triggerTestId: string): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(await screen.findByTestId(triggerTestId));
  return screen.findByRole("menu");
}

/** Opens the environment chip's menu. */
export function openEnvironmentMenu(): Promise<HTMLElement> {
  return openMenu("env-chip");
}

/** Opens the environment chip's menu and picks its Upgrades line once it offers an upgrade (it opens the review). */
export async function openUpgradeReviewFromMenu(): Promise<void> {
  await openEnvironmentMenu();
  const item = await screen.findByTestId("env-menu-upgrades");
  await waitFor(() => expect(item.getAttribute("data-upgrade-kind")).toBeTruthy());
  await userEvent.setup().click(item);
}
