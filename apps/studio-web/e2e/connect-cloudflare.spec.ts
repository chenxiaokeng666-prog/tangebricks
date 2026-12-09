import { expect, test } from "@playwright/test";
import { currentProject, newProject, pickProject } from "./shell-helpers.ts";
import { holdAcmeCloudflareTokens, releaseAcmeCloudflareTokens } from "./acme-cloudflare-tokens.ts";

/**
 * The project's Cloudflare targets as the environments API (what the Deploys page reads) lists them: each environment
 * and its target kind (`preview:byoc`).
 */
async function cloudflareTargets(page: import("@playwright/test").Page, slug: string): Promise<string[]> {
  return page.evaluate(async (project) => {
    const res = await fetch(`/api/projects/${project}/environments`, { credentials: "include" });
    const body = (await res.json()) as { environments?: Array<{ envName: string; target?: { type?: string } }> };
    return (body.environments ?? []).map((e) => `${e.envName}:${e.target?.type ?? "none"}`).sort();
  }, slug);
}

test.describe("Story 5.2: Guided Connect Cloudflare Wizard & Per-Permission Verifier (Real Backend)", () => {
  // Acme's deploy tokens are shared: this spec takes its turn (see acme-cloudflare-tokens.ts).
  test.afterEach(releaseAcmeCloudflareTokens);

  test("verifies Connect Cloudflare wizard UI, missing-permission error diagnostics, valid least-privilege token connection, computed styles, F5 reload persistence of preview & production targets, and zero plaintext token leakage", async ({
    page,
  }) => {
    const MISSING_WORKERS_TOKEN = "cf_missing_workers_edit_e2e_9911";
    const VALID_CANARY_TOKEN = "cf_valid_least_priv_e2e_canary_8842";
    // No deploy token in Acme while this runs, so the new project has no Cloudflare target.
    await holdAcmeCloudflareTokens({ clean: true });

    await page.goto("/");

    // 1. Sign in as owner against real Better Auth + STUDIO_DB
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();

    // 2. Create a dedicated project for the Connect Cloudflare E2E flow
    await newProject(page);
    await expect(page.getByTestId("env-chip")).toHaveAttribute("data-current-revision", "r0");
    const projectSlug = await currentProject(page);
    expect(projectSlug).toMatch(/^project-\d+$/);

    // 3. Click Top Bar Deploy button -> opens Zero-Credential Choice Modal -> choose Connect BYOC
    await page.getByTestId("deploy-button").click();
    const zeroModal = page.getByTestId("zero-credential-deploy-modal");
    await expect(zeroModal).toBeVisible();
    await page.getByTestId("deploy-connect-byoc-button").click();
    await expect(zeroModal).toBeHidden();

    await expect(page.getByTestId("view-connections")).toBeVisible();
    // Story 11.10: the Connections page's Cloudflare account section
    await expect(page.getByTestId("cloudflare-account")).toHaveAttribute("data-state", "not-connected");
    await expect(page.getByTestId("cloudflare-account")).toContainText("Your app runs in your own Cloudflare account. Studio never hosts it.");
    await expect(page.getByTestId("cloudflare-connection-status")).toContainText("Not connected");

    // 4. Verify Connect Cloudflare wizard modal
    await expect(page.getByTestId("connect-cloudflare-modal")).toBeVisible();
    await expect(page.getByTestId("cf-wizard-explanation")).toHaveText("Your backend runs in your own Cloudflare account. We never host it.");

    const templateHref = await page.getByTestId("cf-create-token-link").getAttribute("href");
    expect(templateHref).toContain("https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=");
    expect(templateHref).toContain("name=Tangebricks+Studio+Deploy");

    // 5. Submit a token missing Workers Scripts: Edit -> verify HTTP 422 diagnostic and Fix in Cloudflare link
    await page.getByTestId("cf-token-input").fill(MISSING_WORKERS_TOKEN);
    await page.getByTestId("cf-verify-submit-button").click();

    await expect(page.getByTestId("cf-verification-error")).toBeVisible();
    await expect(page.getByTestId("cf-perm-status-account_settings_read")).toHaveText("Account found ✓");
    await expect(page.getByTestId("cf-perm-status-workers_scripts_edit")).toHaveText("Workers Scripts: Edit missing ✕");
    await expect(page.getByTestId("cf-perm-error-workers_scripts_edit")).toContainText("Workers Scripts: Edit missing ✕");
    await expect(page.getByTestId("cf-fix-in-cloudflare-link")).toBeVisible();

    // Verify computed styles on the failing permission row
    const errorRowStyles = await page.getByTestId("cf-perm-row-workers_scripts_edit").evaluate((el) => {
      const cs = window.getComputedStyle(el);
      return {
        borderStyle: cs.borderStyle,
        borderRadius: cs.borderRadius,
      };
    });
    expect(errorRowStyles.borderStyle).not.toBe("none");

    // 6. Paste a valid least-privilege token and click Re-check -> connects and closes modal
    await page.getByTestId("cf-token-input").fill(VALID_CANARY_TOKEN);
    await page.getByTestId("cf-account-name-input").fill("Acme BYOC Production");
    await page.getByTestId("cf-recheck-button").click();

    await expect(page.getByTestId("connect-cloudflare-modal")).toHaveCount(0);
    await expect(page.getByTestId("cloudflare-connection-status")).toContainText("Connected");
    await expect(page.getByTestId("cloudflare-connected-account-name")).toHaveText("Acme BYOC Production");
    // The environments' targets are on the Deploys page now (story 11.1); Connections shows the account and the token.
    await expect(page.getByTestId("cloudflare-connected-token-hint")).toHaveText("••••8842");
    // preview and production byoc targets were created for the project, as the environments API lists them
    await expect.poll(() => cloudflareTargets(page, projectSlug)).toEqual(["preview:byoc", "production:byoc"]);

    // Verify computed styles on the connected status: a status dot beside a readable word
    const badgeStyles = await page.getByTestId("cloudflare-connection-status").evaluate((el) => {
      const dot = el.querySelector("[data-slot=status-dot]");
      const cs = window.getComputedStyle(el);
      return { hasDot: Boolean(dot), fontWeight: Number(cs.fontWeight) || 400, display: cs.display };
    });
    expect(badgeStyles.hasDot).toBe(true);
    expect(badgeStyles.display).not.toBe("none");
    expect(badgeStyles.fontWeight).toBeGreaterThanOrEqual(400);

    // 7. Reload browser (F5) and verify connected Cloudflare account & preview/production targets persist from STUDIO_DB
    await page.reload();
    await expect(page.getByTestId("studio-shell")).toBeVisible();
    await pickProject(page, projectSlug);

    await page.getByTestId("sidebar-item-connections").click();
    await expect(page.getByTestId("cloudflare-connection-status")).toContainText("Connected");
    await expect(page.getByTestId("cloudflare-connected-account-name")).toHaveText("Acme BYOC Production");
    await page.getByTestId("sidebar-item-deploys").click();
    await expect(page.getByTestId("view-deploys")).toBeVisible();
    await expect(page.getByTestId("deploys-env-card-preview")).toBeVisible();
    await expect(page.getByTestId("deploys-env-card-production")).toBeVisible();
    expect(await cloudflareTargets(page, projectSlug)).toEqual(["preview:byoc", "production:byoc"]);

    // 8. Verify zero plaintext token leakage in DOM
    const domHtml = await page.content();
    expect(domHtml).not.toContain(VALID_CANARY_TOKEN);
    expect(domHtml).not.toContain(MISSING_WORKERS_TOKEN);
  });
});
