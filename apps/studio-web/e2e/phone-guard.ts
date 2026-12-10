// Story 12.1 (AD-12): what may mount on the phone. Shared by the local route-tree guard (phone-shell.spec.ts) and the
// deployed Studio's check (e2e-live/phone-shell.live.spec.ts); later phone stories keep it green.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

export const PHONE_VIEWPORT = { width: 390, height: 844 };
export const DESKTOP_VIEWPORT = { width: 1280, height: 900 };

const ROUTES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "routes");

/** Routes the walk leaves out, each with its reason. */
export const NOT_WALKED: Record<string, string> = {
  "/sign-in": "the sign-in form, shown before there is a session (a signed-in visit is sent on)",
  "/_gallery": "the dev-only component catalogue, absent from production builds",
};

/** Every route of the route tree, as a path pattern ("/p/$project/data/$table"), from the files in src/routes. */
export function routeTreePaths(): string[] {
  return readdirSync(ROUTES_DIR)
    .filter((file) => file.endsWith(".tsx") && file !== "__root.tsx")
    .map((file) => {
      const name = file.slice(0, -".tsx".length).replace("[_]", "_");
      if (name === "index") return "/";
      const path = `/${name.split(".").join("/")}`;
      return path.endsWith("/index") ? path.slice(0, -"index".length) : path;
    })
    .sort();
}

/** A route pattern with its params filled; an unknown param fails, so a new route gets a value before it is walked. */
export function fillRoute(pattern: string, params: Record<string, string>): string {
  return pattern.replace(/\$([A-Za-z]*)/g, (_whole, name: string) => {
    const key = name === "" ? "*" : name;
    const value = params[key];
    if (value === undefined) throw new Error(`route ${pattern}: no fixture value for $${name}; add one to the guard's params`);
    return encodeURIComponent(value);
  });
}

/** Editing surfaces that never mount on the phone, anywhere on the page. */
const EDITING_SURFACES = [
  ".react-flow",
  '[data-slot="inspector"]',
  '[data-slot="inspector-layout"]',
  '[data-slot="sheet"]',
  '[data-slot="dialog"]',
  '[role="dialog"]',
  '[data-testid="studio-shell"]',
].join(", ");

/** A control inside the phone page area that is not Inbox's accept or reject. */
const ACTION_CONTROLS = [
  "button",
  "input",
  "select",
  "textarea",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
]
  .map((control) => `[data-testid="phone-page"] ${control}:not([data-phone-action="accept"]):not([data-phone-action="reject"])`)
  .join(", ");

/** Fails when an editing surface or an action control other than Inbox accept and reject is mounted. */
export async function expectNoEditingSurface(page: Page, label: string): Promise<void> {
  const surfaces = await page.locator(EDITING_SURFACES).evaluateAll((els) => els.map((el) => el.outerHTML.slice(0, 120)));
  expect(surfaces, `${label}: an editing surface mounted on the phone`).toEqual([]);
  const controls = await page.locator(ACTION_CONTROLS).evaluateAll((els) => els.map((el) => el.outerHTML.slice(0, 120)));
  expect(controls, `${label}: an action control mounted in the phone page area`).toEqual([]);
}

/**
 * Lets a phone page settle: network idle for a while, bounded (a deployed Studio's live socket and its reconnects can keep
 * the network from ever going idle; the frame and its page are already shown when this is called).
 */
export async function settlePhone(page: Page, timeout = 10_000): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
}

/** No horizontal overflow: the document is no wider than the viewport. */
export async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(widths.scroll, `${label}: the page scrolls sideways (${widths.scroll}px in a ${widths.client}px viewport)`).toBeLessThanOrEqual(widths.client);
}

/** axe (WCAG 2.1 A and AA), no critical or serious violation. */
export async function expectAxeClean(page: Page, label: string): Promise<void> {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const blocking = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
  expect(
    blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    `${label}: axe violations`,
  ).toEqual([]);
}

/** The four tabs, in order, with the path each opens. */
const PHONE_TAB_PATHS = [
  ["overview", "overview"],
  ["inbox", "inbox"],
  ["history", "history"],
  ["deploys", "deploys"],
] as const;

/** Opens each tab from the bar: its URL, the tab marked current, the others not; header and bar shown. */
export async function walkTabs(page: Page, project: string): Promise<void> {
  for (const [tab, path] of PHONE_TAB_PATHS) {
    await page.getByTestId(`phone-tab-${tab}`).click();
    await expect(page).toHaveURL(new RegExp(`/p/${project}/${path}$`));
    await expect(page.getByTestId(`phone-tab-${tab}`)).toHaveAttribute("aria-current", "page");
    await expect(page.locator('[data-testid^="phone-tab-"][aria-current="page"]')).toHaveCount(1);
    await expect(page.getByTestId("phone-header")).toBeVisible();
  }
}

/** Every tab target is at least 24px each way (WCAG 2.5.8). */
export async function expectTabTargets(page: Page): Promise<void> {
  for (const [tab] of PHONE_TAB_PATHS) {
    const box = await page.getByTestId(`phone-tab-${tab}`).boundingBox();
    expect(box, `phone-tab-${tab} is laid out`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
  }
}
