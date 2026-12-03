// Story 7.1 tracer: tokens.json -> tokens.css, TanStack Router serving the Overview at /p/$project/overview in a bare
// token-styled frame, every other path still on the legacy app.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const tokens = JSON.parse(readFileSync(resolve(import.meta.dirname, "../src/design/tokens.json"), "utf8")) as {
  colors: Record<string, { $value: { hex: string } }>;
};

function tokenRgb(role: string): string {
  const hex = tokens.colors[role]!.$value.hex;
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

async function signInOnAuthScreen(page: Page) {
  await expect(page.getByTestId("auth-screen")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("auth-email-input").fill("alice@example.com");
  await page.getByTestId("auth-password-input").fill("password12345");
  await page.getByTestId("auth-submit-button").click();
}

async function signInAsAlice(page: Page) {
  await page.goto("/");
  await signInOnAuthScreen(page);
  await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });
}

test.describe("Overview tracer route", () => {
  test("a reload of /p/<project>/overview shows the Overview in the token-coloured frame", async ({ page }) => {
    await signInAsAlice(page);
    await page.goto("/p/acme-saas/overview");
    await page.reload();

    const frame = page.getByTestId("tracer-frame");
    await expect(frame).toBeVisible({ timeout: 15_000 });
    await expect(frame.getByTestId("view-overview")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("studio-shell")).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/p/acme-saas/overview");

    const colours = await frame.evaluate((el) => {
      const cs = window.getComputedStyle(el);
      return { background: cs.backgroundColor, text: cs.color };
    });
    expect(colours.background).toBe(tokenRgb("surface-0"));
    expect(colours.text).toBe(tokenRgb("text-primary"));

    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious").map((v) => v.id)).toEqual([]);
  });

  test("a signed-out deep link shows today's sign-in, then that project's Overview", async ({ page }) => {
    await page.goto("/p/acme-saas/overview");
    await signInOnAuthScreen(page);

    const frame = page.getByTestId("tracer-frame");
    await expect(frame).toBeVisible({ timeout: 15_000 });
    await expect(frame.getByTestId("view-overview")).toBeVisible({ timeout: 15_000 });
    expect(new URL(page.url()).pathname).toBe("/p/acme-saas/overview");
    await expect.poll(() => page.evaluate(() => window.__STUDIO_STORE__?.getState().activeProjectId)).toBe("acme-saas");
  });

  test("an unknown project shows a plain message in the frame and fetches nothing in a loop", async ({ page }) => {
    await signInAsAlice(page);
    const requests: string[] = [];
    page.on("request", (req) => {
      if (new URL(req.url()).pathname.startsWith("/api/")) requests.push(req.url());
    });

    await page.goto("/p/nope/overview");
    await expect(page.getByTestId("tracer-frame")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("tracer-project-not-found")).toContainText("Project not found");
    await expect(page.getByTestId("view-overview")).toHaveCount(0);

    await page.waitForTimeout(1_500);
    const settled = requests.length;
    await page.waitForTimeout(2_000);
    expect(requests.length).toBe(settled);
    expect(requests.filter((url) => url.includes("/api/projects/nope"))).toEqual([]);
  });

  test("the legacy app still serves / and /?nav=data as before", async ({ page }) => {
    await signInAsAlice(page);
    const topbarHeight = await page.getByTestId("studio-topbar").evaluate((el) => el.getBoundingClientRect().height);
    expect(topbarHeight).toBe(56);
    await expect(page.getByTestId("tracer-frame")).toHaveCount(0);

    await page.goto("/?nav=data");
    await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("nav-tab-data")).toHaveAttribute("aria-current", "page");
    expect(new URL(page.url()).search).toContain("nav=data");
  });
});
