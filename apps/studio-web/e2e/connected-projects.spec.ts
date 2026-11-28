import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { E2E_CONNECTED_STATUS_KEY } from "./connected-project-stubs.ts";
import { e2eOwnerApi } from "./project-token.ts";

// Story 2.14: the owner connects a made-up app (https://shop.example) whose stubbed status says auth: brick and
// wallet: shadow, and whose stubbed Analytics Engine traffic counts each group's handlers. The Connected screen shows auth
// on bricks since its first brick hour with brick and app error rates, wallet as shadow, and the bricks linked to the
// catalog. The status key never reaches the browser. (Runs after connect-cloudflare.spec.ts, which expects no token; the
// token added here is revoked at the end.)
const CF_TOKEN = "cf_e2e_connected_projects_token_4410";
const ACCOUNT_ID = "c0ffee0123456789abcdef0123456789";

test.describe("Story 2.14: Connected projects", () => {
  test("the owner connects an app and reads its migration timeline; the key never reaches the browser", async ({ page }) => {
    const orgs = (await e2eOwnerApi("/api/orgs")).body.orgs as Array<{ id: string; slug?: string }>;
    const acme = orgs.find((o) => o.slug === "acme") ?? orgs[0]!;
    const token = await e2eOwnerApi(`/api/orgs/${encodeURIComponent(acme.id)}/cloudflare-tokens`, {
      accountId: ACCOUNT_ID,
      accountName: "E2E Analytics",
      token: CF_TOKEN,
    });
    expect(token.status).toBe(201);
    const tokenRef = String(token.body.tokenRef);

    const browserBodies: string[] = [];
    page.on("response", async (res) => {
      if (!res.url().includes("/api/")) return;
      browserBodies.push(await res.text().catch(() => ""));
    });
    const appRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("shop.example")) appRequests.push(req.url());
    });

    await page.goto("/");
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();
    await expect(page.getByTestId("studio-shell")).toBeVisible({ timeout: 15_000 });

    await page.getByTestId("nav-tab-connected").click();
    await expect(page.getByTestId("view-connected")).toBeVisible();

    // Add the app with the keyboard-reachable form.
    await page.getByTestId("connected-input-name").fill("Shop");
    await page.getByTestId("connected-input-base-url").fill("https://shop.example");
    await page.getByTestId("connected-input-status-key").fill(E2E_CONNECTED_STATUS_KEY);
    await page.getByTestId("connected-input-dataset").fill("shop_route_handlers");
    await page.getByTestId("connected-input-token").selectOption(tokenRef);
    await page.getByTestId("connected-input-dataset").press("Enter");

    // The new project opens on its timeline.
    const auth = page.getByTestId("connected-timeline-row-auth");
    await expect(auth).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("connected-since-auth")).toHaveText("On bricks since 2026-11-20 09:00 UTC");
    await expect(page.getByTestId("connected-errors-brick-auth")).toHaveText("brick 1.0%");
    await expect(page.getByTestId("connected-errors-app-auth")).toHaveText("app 10%");
    await expect(page.getByTestId("connected-state-wallet")).toHaveText("Shadow");
    await expect(page.getByTestId("connected-shadow-wallet")).toContainText("exact over 40 compared");
    await expect(page.getByTestId("connected-brick-link-core-auth")).toHaveText("core-auth@1.0.0");
    await expect(page.getByTestId("connected-brick-link-credit-wallet")).toHaveText("credit-wallet@1.2.0");

    // WCAG 2.1 AA on the timeline and the form.
    await page.addStyleTag({ content: `*, *::before, *::after { transition: none !important; animation: none !important; }` });
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    expect(
      serious,
      JSON.stringify(
        serious.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) })),
        null,
        2,
      ),
    ).toEqual([]);

    // The refresh button and the window switch are reachable with the keyboard.
    await page.getByTestId("connected-refresh").focus();
    await page.keyboard.press("Enter");
    await expect(auth).toBeVisible();
    await page.getByTestId("connected-window-24h").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("connected-window-24h")).toHaveAttribute("aria-pressed", "true");

    // A bricks link opens the catalog.
    await page.getByTestId("connected-brick-link-core-auth").click();
    await expect(page.getByTestId("view-bricks")).toBeVisible();

    // The browser never called the app and never received the key or the Cloudflare token.
    expect(appRequests).toEqual([]);
    for (const body of browserBodies) {
      expect(body).not.toContain(E2E_CONNECTED_STATUS_KEY);
      expect(body).not.toContain(CF_TOKEN);
    }

    // Clean up: remove the project and revoke the token, so later specs see the org as before.
    await page.getByTestId("nav-tab-connected").click();
    const list = (await e2eOwnerApi(`/api/orgs/${encodeURIComponent(acme.id)}/connected-projects`)).body.projects as Array<{ id: string; name: string }>;
    for (const p of list) {
      await page.getByTestId(`connected-remove-${p.id}`).click();
      await page.getByTestId(`connected-remove-confirm-${p.id}`).click();
    }
    await expect(page.getByTestId("connected-list-empty")).toBeVisible();
    const revoked = await e2eOwnerApi(`/api/orgs/${encodeURIComponent(acme.id)}/cloudflare-tokens/${encodeURIComponent(tokenRef)}`, undefined, "DELETE");
    expect(revoked.status).toBe(200);
  });
});
