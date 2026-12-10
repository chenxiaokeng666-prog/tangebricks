import { expect, test } from "@playwright/test";
import { holdAcmeCloudflareTokens, releaseAcmeCloudflareTokens } from "./acme-cloudflare-tokens.ts";
import type { Page } from "@playwright/test";
import { MAJORS, stubMajorUpgradeStudio } from "./upgrade-ack-stubs.ts";
import { MARKUP_NOTES, MINOR, PATCH, stubUpgradeReview } from "./upgrade-review-stubs.ts";
import { closeMenu, openEnvironmentMenu } from "./shell-helpers.ts";
import { measureTells } from "./tells.ts";

/**
 * Story 11.3: the top bar's Deploy opens the deploy plan sheet; an unacknowledged major upgrade is still acknowledged in
 * the full (legacy) plan, which the sheet's callout opens. `after` is what makes the sheet hand off (its plan refused, or
 * its deploy refused).
 */
async function openFullPlanFromSheet(page: Page, after: "plan" | "deploy" = "plan") {
  await page.getByTestId("deploy-button").click();
  const sheet = page.getByTestId("deploy-plan-sheet");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  if (after === "deploy") {
    await expect(page.getByTestId("deploy-plan-reason")).toHaveText(/^Deploys revision r\d+ to Preview\.$/);
    await page.getByTestId("deploy-plan-deploy").click();
  }
  const callout = page.getByTestId("deploy-plan-full-plan-callout");
  await expect(callout).toContainText("This deploy includes a major brick upgrade.");
  await callout.getByRole("button", { name: "Open the full plan" }).click();
  await expect(sheet).toHaveCount(0);
}

test.describe("Story 5.3: Pre-deploy Plan & Diff Modal, Destructive-Migration Guard & Stub-Identity Blocker (Real Backend)", () => {
  // Acme's deploy tokens are shared: this spec takes its turn (see acme-cloudflare-tokens.ts).
  test.afterEach(releaseAcmeCloudflareTokens);

  test("verifies first-time create plan, SQL preview, noop repeat plan, production stub-identity blocker + switch to core-auth, inline secret addition, destructive migration confirmation guard, computed styles, and F5 reload persistence", async ({
    page,
  }) => {
    const VALID_TOKEN = "cf_scoped_valid_token_e2e_story53_8899";

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.goto("/");

    // 1. Sign in as Alice (Owner) against real Better Auth + STUDIO_DB
    await page.getByTestId("auth-email-input").fill("alice@example.com");
    await page.getByTestId("auth-password-input").fill("password12345");
    await page.getByTestId("auth-submit-button").click();

    await expect(page.getByTestId("studio-shell")).toBeVisible();
    await expect(page.getByTestId("project-switcher")).toHaveAttribute("data-project", "acme-saas");

    // Start from a clean, deterministic BYOC state: no deploy token in Acme, and none saved by another spec meanwhile.
    await holdAcmeCloudflareTokens({ clean: true });

    // 2. Connect Cloudflare token on acme-saas via Guided Wizard
    await page.getByTestId("sidebar-item-connections").click();
    await expect(page.getByTestId("view-connections")).toBeVisible();

    const connectBtn = page.getByTestId("connect-cloudflare-button");
    const connectedAccount = page.getByTestId("cloudflare-connected-account-name");
    await expect(connectBtn.or(connectedAccount)).toBeVisible({ timeout: 10_000 });

    if (await connectBtn.isVisible()) {
      await connectBtn.click();
      // Story 11.11: the Connect Cloudflare sheet
      const sheet = page.getByRole("dialog", { name: "Connect Cloudflare" });
      await expect(sheet).toBeVisible();
      await sheet.getByTestId("cf-token-input").fill(VALID_TOKEN);
      await sheet.getByTestId("cf-verify-submit-button").click();
      await expect(sheet.getByTestId("cf-connected")).toBeVisible({ timeout: 10_000 });
      await sheet.getByTestId("cf-done-button").click();
    }
    await expect(connectedAccount).toBeVisible({ timeout: 10_000 });

    // 3. Open the deploy plan for preview from the Deploys page's Preview card (story 11.3: the deploy plan sheet; story
    // 11.10: Connections no longer holds the environment cards or the legacy plan's buttons)
    await page.getByTestId("sidebar-item-deploys").click();
    await expect(page.getByTestId("view-deploys")).toBeVisible();
    // The plan the sheet asks for, to check each queue, workflow and schedule it lists is shown (the legacy plan's
    // queue, cron and workflow cards).
    const firstPlanResponse = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith("/environments/preview/plan"));
    await page.getByTestId("deploys-env-deploy-preview").click();
    const firstPlan = (await (await firstPlanResponse).json()) as {
      queues: Array<{ queueName: string; action: string }>;
      workflows: Array<{ workflowName: string; action: string }>;
      cronTriggers: { currentCrons: string[]; nextCrons: string[] };
    };
    expect(Array.isArray(firstPlan.queues)).toBe(true);
    expect(Array.isArray(firstPlan.workflows)).toBe(true);
    expect(Array.isArray(firstPlan.cronTriggers?.nextCrons)).toBe(true);
    const sheet = page.getByTestId("deploy-plan-sheet");
    await expect(sheet).toHaveAttribute("data-env", "preview", { timeout: 15_000 });
    await expect(sheet).toHaveAttribute("data-state", "ready", { timeout: 15_000 });

    // Verify computed styles on the sheet: a fixed full-height panel, with no tells
    const sheetStyles = await page.locator("[data-slot=sheet]").evaluate((el) => {
      const cs = window.getComputedStyle(el);
      return { position: cs.position, display: cs.display };
    });
    expect(sheetStyles.position).toBe("fixed");
    expect(sheetStyles.display).not.toBe("none");
    expect(await measureTells(page, "[data-slot=sheet]")).toEqual([]);

    // First-time create plan: the counts and the resources it creates
    const counts = page.getByTestId("deploy-plan-counts");
    await expect(counts).toContainText("Will create");
    const planRegion = page.getByRole("region", { name: "The deploy plan" });
    await expect(planRegion).toContainText("App code");
    await expect(planRegion).toContainText("Database");
    // Queues, workflows and schedules: each one the plan creates is a row, under its kind
    for (const queue of firstPlan.queues.filter((q) => q.action === "create")) {
      await expect(planRegion).toContainText("Queue");
      await expect(planRegion).toContainText(queue.queueName);
    }
    for (const workflow of firstPlan.workflows.filter((w) => w.action === "create")) {
      await expect(planRegion).toContainText("Workflow");
      await expect(planRegion).toContainText(workflow.workflowName);
    }
    for (const cron of firstPlan.cronTriggers.nextCrons) {
      await expect(planRegion).toContainText("Schedule");
      await expect(planRegion).toContainText(cron);
    }

    // The SQL preview of a pending D1 migration, in a code well
    await expect(planRegion.getByLabel(/^SQL of /).first()).toContainText("CREATE TABLE");

    // 4. Deploy to preview -> verify the noop notice on the repeat plan
    const sheetDeploy = page.getByTestId("deploy-plan-deploy");
    await expect(sheetDeploy).toBeEnabled();
    await sheetDeploy.click();
    await expect(sheet).toHaveAttribute("data-state", "deployed", { timeout: 60_000 });
    await page.getByTestId("deploy-plan-cancel").click();
    await expect(sheet).toHaveCount(0);
    await page.getByTestId("deploys-env-deploy-preview").click();
    await expect(sheet).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
    await expect(page.getByTestId("deploy-plan-noop")).toContainText(/Preview already runs revision r\d+\. There's nothing new to deploy\./);
    await expect(sheetDeploy).toBeDisabled();
    await page.getByTestId("deploy-plan-cancel").click();
    await expect(sheet).toHaveCount(0);

    // 5. Production -> verify the PRODUCTION_IDENTITY_STUB_FORBIDDEN blocker
    await page.getByTestId("deploys-env-deploy-production").click();
    await expect(sheet).toHaveAttribute("data-env", "production", { timeout: 15_000 });
    await expect(sheet).toHaveAttribute("data-state", "ready", { timeout: 15_000 });
    const stubBlocker = page.getByTestId("deploy-plan-check-stub-identity");
    await expect(stubBlocker).toBeVisible();
    await expect(stubBlocker).toContainText("Blocked");
    await expect(sheetDeploy).toBeDisabled();
    await expect(page.getByTestId("deploy-plan-reason")).toHaveText("Fix the checks marked Blocked or Missing to deploy");

    // Verify computed style on the blocked check: a status word with a visible colour, no tells in the sheet
    const blockerStyle = await stubBlocker.evaluate((el) => {
      const cs = window.getComputedStyle(el);
      return { display: cs.display, color: cs.color };
    });
    expect(blockerStyle.display).not.toBe("none");
    expect(blockerStyle.color).not.toBe("rgba(0, 0, 0, 0)");
    expect(await measureTells(page, "[data-slot=sheet]")).toEqual([]);

    // "Switch to Better Auth" (core-auth) clears the stub identity blocker
    await page.getByTestId("deploy-plan-switch-identity").click();
    await expect(stubBlocker).toHaveCount(0, { timeout: 15_000 });

    // 6. Add the required core-auth secret inline from the checks. Production never generates BETTER_AUTH_SECRET (story
    // 1.19), so the owner supplies it here; the GitHub OAuth secrets are optional and get no input.
    for (const secName of ["BETTER_AUTH_SECRET"]) {
      const input = page.getByTestId(`deploy-plan-secret-input-${secName}`);
      await expect(input).toBeVisible();
      await input.fill(`val_${secName.toLowerCase()}_e2e_123456`);
      await page.getByTestId(`deploy-plan-secret-save-${secName}`).click();
      await expect(page.getByTestId(`deploy-plan-check-secret-${secName}`)).toContainText("is set", { timeout: 15_000 });
    }
    for (const secName of ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) {
      await expect(page.getByTestId(`deploy-plan-secret-input-${secName}`)).toHaveCount(0);
      await expect(page.getByTestId(`deploy-plan-check-secret-${secName}`)).toContainText("Optional");
    }
    await page.getByTestId("deploy-plan-cancel").click();
    await expect(sheet).toHaveCount(0);

    // 7. Register a pending destructive migration on preview and verify the Destructive Migration Guard. The sheet hands
    // a data-deleting deploy to the full plan, where the confirm lives until story 11.4.
    await page.evaluate(async () => {
      await fetch("/api/projects/acme-saas/environments/preview/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          migrations: [
            {
              name: "9901_drop_legacy_sessions.sql",
              sql: "DROP TABLE IF EXISTS legacy_sessions; ALTER TABLE invoices DROP COLUMN title;",
            },
          ],
        }),
      });
    });

    await page.getByTestId("deploys-env-deploy-preview").click();
    await expect(sheet).toHaveAttribute("data-env", "preview", { timeout: 15_000 });
    const handoff = page.getByTestId("deploy-plan-full-plan-callout");
    await expect(handoff).toContainText("This deploy deletes data.");
    // The sheet never deploys a data-deleting plan itself: its Deploy stays off until the full plan's confirm
    await expect(sheetDeploy).toBeDisabled();
    await handoff.getByRole("button", { name: "Open the full plan" }).click();
    await expect(sheet).toHaveCount(0);

    const modal = page.getByTestId("deploy-plan-modal");
    await expect(modal).toBeVisible();
    // Verify computed styles on the full plan
    const modalStyles = await modal.evaluate((el) => {
      const cs = window.getComputedStyle(el);
      return { display: cs.display, position: cs.position };
    });
    expect(modalStyles.display).toBe("flex");
    expect(modalStyles.position).toBe("fixed");
    await expect(page.getByTestId("deploy-plan-preflight")).toBeVisible();

    const confirmDeployBtn = page.getByTestId("confirm-and-deploy-button");
    const destructiveGuard = page.getByTestId("destructive-migration-guard");
    await expect(destructiveGuard).toBeVisible();
    await expect(destructiveGuard).toContainText("drop_table");
    await expect(destructiveGuard).toContainText("drop_column");
    await expect(confirmDeployBtn).toBeDisabled();

    // Check confirmation checkbox -> Confirm & Deploy button enables
    const confirmCheckbox = page.getByTestId("destructive-migration-confirm-checkbox");
    await confirmCheckbox.check();
    await expect(confirmDeployBtn).toBeEnabled();
    await confirmDeployBtn.click();

    await expect(page.getByTestId("deploy-execution-success")).toBeVisible();

    // 8. Promote cached preview build to production -> verify reusedCachedBuild badge & identical buildHash
    await page.getByTestId("deploy-plan-env-tab-production").click();
    await expect(page.getByTestId("deploy-reused-cached-build-badge")).toContainText("Reuses cached build");
    await page.getByTestId("promote-to-production-button").click();
    await expect(page.getByTestId("deploy-execution-success")).toContainText("Promoted revision r");

    // 9. Commit a workflow-only edit and verify "Live without redeploy" hot-apply path on preview
    await page.evaluate(async () => {
      await fetch("/api/projects/acme-saas/ops", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          summary: "Update workflow node to hot-apply graph",
          ops: [
            {
              opId: `op_hot_wf_${Date.now()}`,
              type: "update_node",
              workflowId: "wf-billing",
              nodeId: "node-pick",
              data: { path: "amount_cents", hotApplied: true },
            },
          ],
        }),
      });
    });

    await page.getByTestId("deploy-plan-env-tab-preview").click();
    await expect(page.getByTestId("deploy-plan-hot-apply-banner")).toContainText("Live without redeploy");
    await expect(page.getByTestId("deploy-live-without-redeploy-badge")).toHaveText("Live without redeploy");
    await expect(page.getByTestId("deploy-plan-action-badge")).toContainText("Action: hot_apply_graphs");

    await confirmDeployBtn.click();
    await expect(page.getByTestId("deploy-execution-success")).toContainText("Live without redeploy");

    // Re-promote updated build to production so both preview & production share the latest buildHash
    await page.getByTestId("deploy-plan-env-tab-production").click();
    await page.getByTestId("promote-to-production-button").click();
    await expect(page.getByTestId("deploy-execution-success")).toContainText("Promoted revision r");

    await page.getByTestId("close-deploy-plan-modal").click();

    // 10. Reload page (F5) and verify deployed environment state & identical buildHash persist in D1
    await page.reload();
    await expect(page.getByTestId("studio-shell")).toBeVisible();
    // Story 11.10: the environment badges left Connections; the Deploys page shows both revisions, and the
    // environments API (what the page reads) gives the build hashes.
    await page.getByTestId("sidebar-item-deploys").click();
    await expect(page.getByTestId("view-deploys")).toBeVisible();
    await expect(page.getByTestId("deploys-env-revision-preview")).toHaveText(/^r\d+$/);
    await expect(page.getByTestId("deploys-env-revision-production")).toHaveText(/^r\d+$/);

    const hashes = await page.evaluate(async () => {
      const res = await fetch("/api/projects/acme-saas/environments", { credentials: "include" });
      const body = (await res.json()) as { environments: Array<{ envName: string; buildHash?: string | null }> };
      return Object.fromEntries(body.environments.map((e) => [e.envName, e.buildHash ?? null]));
    });
    expect(hashes.preview).toBeTruthy();
    expect(hashes.preview).toBe(hashes.production);

    expect(pageErrors).toEqual([]);
  });

  // Story 6.2: a deploy moving two bricks across a major is refused (UPGRADE_MAJOR_REQUIRES_ACK) with each brick's move;
  // acknowledging one leaves the other refused; acknowledging both lets the plan and the deploy through, carrying them.
  test("Story 6.2: a major upgrade is refused until each brick is acknowledged, then the deploy carries the acknowledgements", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    const sent = await stubMajorUpgradeStudio(page);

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
    await expect(page.getByTestId("project-switcher")).toHaveAttribute("data-project", "acme-saas");
    await openEnvironmentMenu(page);
    await expect(page.getByTestId("env-menu-upgrades")).toContainText("Upgrade available (major)", { timeout: 15_000 });
    await closeMenu(page);

    await openFullPlanFromSheet(page);
    const modal = page.getByTestId("deploy-plan-modal");
    await expect(modal).toBeVisible();
    const panel = modal.getByTestId("deploy-plan-upgrade-ack");
    await expect(panel).toBeVisible();
    for (const m of MAJORS) await expect(panel).toContainText(`${m.brick}: ${m.from} → ${m.to} (major)`);
    await expect(modal.getByTestId("deploy-plan-preflight")).toHaveCount(0);
    await expect(modal.getByTestId("confirm-and-deploy-button")).toBeDisabled();

    // one brick acknowledged: the plan is asked again with it, and the other brick is still refused
    await modal.getByTestId(`deploy-plan-upgrade-ack-checkbox-${MAJORS[0].brick}`).check();
    await modal.getByTestId("deploy-plan-upgrade-ack-confirm").click();
    await expect.poll(() => sent.filter((r) => r.route === "plan").map((r) => r.body.acknowledgeUpgrades ?? null)).toContainEqual([MAJORS[0].acknowledge]);
    await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${MAJORS[0].brick}`)).toHaveCount(0);
    await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${MAJORS[1].brick}`)).toBeVisible();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-sent")).toContainText(MAJORS[0].acknowledge);

    // both acknowledged: the plan shows, then the deploy carries both acknowledgements
    await modal.getByTestId(`deploy-plan-upgrade-ack-checkbox-${MAJORS[1].brick}`).check();
    await modal.getByTestId("deploy-plan-upgrade-ack-confirm").click();
    await expect(modal.getByTestId("deploy-plan-preflight")).toBeVisible();
    await expect(modal.getByTestId("deploy-plan-acknowledged-upgrades")).toContainText(MAJORS.map((m) => m.acknowledge).join(", "));
    await modal.getByTestId("confirm-and-deploy-button").click();
    await expect(modal.getByTestId("deploy-execution-success")).toContainText("Deployed revision r9");
    await expect
      .poll(() => sent.filter((r) => r.route === "deploy" && !r.refused).map((r) => r.body.acknowledgeUpgrades))
      .toEqual([MAJORS.map((m) => m.acknowledge)]);
    expect(sent.filter((r) => r.route === "deploy" && r.refused)).toEqual([]);

    expect(pageErrors).toEqual([]);
  });

  // Story 6.2: a plan answer that arrives after a newer request is dropped, and acknowledgements belong to one project:
  // switching the dialog's project and back starts again with none.
  test("Story 6.2: a late plan answer is ignored, and a project switch drops the acknowledgements", async ({ page }) => {
    let release: () => void = () => {};
    // Story 11.3: the sheet's plan is the first; the full plan's first (preview) plan, the second, is the one held.
    const sent = await stubMajorUpgradeStudio(page, { holdFirstPlan: new Promise<void>((resolve) => (release = resolve)), holdPlanAt: 2 });
    await signIn(page);

    await openFullPlanFromSheet(page);
    const modal = page.getByTestId("deploy-plan-modal");
    await expect(modal).toBeVisible();
    // the full plan's first (preview) plan is held; production's is asked after it and answers first
    await expect.poll(() => sent.filter((r) => r.route === "plan").length).toBe(2);
    await modal.getByTestId("deploy-plan-env-tab-production").click();
    await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${MAJORS[0].brick}`)).toBeVisible();
    await modal.getByTestId(`deploy-plan-upgrade-ack-checkbox-${MAJORS[0].brick}`).check();
    await modal.getByTestId("deploy-plan-upgrade-ack-confirm").click();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-sent")).toContainText(MAJORS[0].acknowledge);
    await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${MAJORS[0].brick}`)).toHaveCount(0);

    // the held preview answer (a refusal naming both bricks) now arrives, late: nothing changes
    release();
    await expect.poll(() => sent.filter((r) => r.route === "plan")[1]?.answered).toBe(true);
    await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${MAJORS[0].brick}`)).toHaveCount(0);
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-sent")).toContainText(MAJORS[0].acknowledge);
    await expect(modal.getByTestId("deploy-plan-env-tab-production")).toHaveAttribute("aria-selected", "true");

    // another project, then back: the acknowledgement is gone, and acme-saas is planned again without it
    const switchProject = (name: string | null) =>
      page.evaluate((project) => {
        const store = (
          window as unknown as {
            __STUDIO_STORE__?: { getState: () => { projectState: Record<string, unknown> | null }; setState: (p: Record<string, unknown>) => void };
          }
        ).__STUDIO_STORE__;
        const state = store?.getState().projectState;
        if (!store || !state) throw new Error("no project state");
        store.setState({ projectState: { ...state, project: project ?? "acme-saas" } });
      }, name);
    const plansBefore = sent.filter((r) => r.route === "plan").length;
    await switchProject("acme-saas-elsewhere");
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-sent")).toHaveCount(0);
    await switchProject(null);
    await expect.poll(() => sent.filter((r) => r.route === "plan").length).toBeGreaterThan(plansBefore);
    await expect.poll(() => sent.filter((r) => r.route === "plan").at(-1)?.body.acknowledgeUpgrades ?? null).toBeNull();
    for (const m of MAJORS) await expect(modal.getByTestId(`deploy-plan-upgrade-ack-row-${m.brick}`)).toBeVisible();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-sent")).toHaveCount(0);
  });

  // Story 6.2: a refused deploy stays to be acknowledged when the plan is computed again, and only the acknowledgement's
  // confirm sends it (the plain deploy button stays disabled while a major is refused).
  test("Story 6.2: a deploy refusal survives a re-plan and blocks the plain deploy button", async ({ page }) => {
    const sent = await stubMajorUpgradeStudio(page, { planAccepts: true });
    await signIn(page);

    // Story 11.3: the sheet's deploy is refused for the majors, and the sheet hands it to the full plan.
    await openFullPlanFromSheet(page, "deploy");
    const modal = page.getByTestId("deploy-plan-modal");
    await expect(modal.getByTestId("deploy-plan-preflight")).toBeVisible();
    const deployButton = modal.getByTestId("confirm-and-deploy-button");
    await deployButton.click();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack")).toBeVisible();
    await expect(deployButton).toBeDisabled();

    const plansBefore = sent.filter((r) => r.route === "plan" && r.answered).length;
    await modal.getByTestId("refresh-deploy-plan-button").click();
    await expect.poll(() => sent.filter((r) => r.route === "plan" && r.answered).length).toBeGreaterThan(plansBefore);
    await expect(modal.getByTestId("refresh-deploy-plan-button")).toBeEnabled();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack")).toBeVisible();
    await expect(modal.getByTestId("deploy-plan-upgrade-ack-confirm")).toHaveText("Acknowledge and deploy to preview");
    await expect(deployButton).toBeDisabled();

    for (const m of MAJORS) await modal.getByTestId(`deploy-plan-upgrade-ack-checkbox-${m.brick}`).check();
    await modal.getByTestId("deploy-plan-upgrade-ack-confirm").click();
    await expect(modal.getByTestId("deploy-execution-success")).toContainText("Deployed revision r9");
    await expect
      .poll(() => sent.filter((r) => r.route === "deploy").map((r) => [r.body.acknowledgeUpgrades ?? null, r.refused]))
      .toEqual([
        [null, true],
        [null, true],
        [MAJORS.map((m) => m.acknowledge), false],
      ]);
  });

  // Story 6.3: the upgrade review, from the environment chip's menu and in the deploy plan before preview: each brick's version
  // change and acknowledgement, its release notes (markup shown as text), the migrations it adds (a destructive one
  // flagged) and the settings that change or need a value; then the acknowledged deploy, as in story 6.2.
  test("Story 6.3: the upgrade review shows each brick's version change, notes, migrations and settings before preview", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    const sent = await stubMajorUpgradeStudio(page);
    await stubUpgradeReview(page);
    await signIn(page);

    // ---- from the environment chip's menu (the old top bar's badge): the review dialog
    await openEnvironmentMenu(page);
    const upgrades = page.getByTestId("env-menu-upgrades");
    await expect(upgrades).toContainText("Upgrade available (major)", { timeout: 15_000 });
    await upgrades.click();
    const dialog = page.getByTestId("upgrade-review-dialog");
    await expect(dialog).toBeVisible();
    const p = "upgrade-review-dialog-upgrade-review";
    // a patch: version change and its notes, no migrations, no settings changes
    await expect(dialog.getByTestId(`${p}-version-${PATCH.id}`)).toHaveText(`${PATCH.id}: ${PATCH.from} → ${PATCH.to} (patch)`);
    await expect(dialog.getByTestId(`${p}-notes-${PATCH.id}-${PATCH.to}`)).toContainText(PATCH.notes);
    await expect(dialog.getByTestId(`${p}-migrations-${PATCH.id}`)).toContainText("No new migrations");
    await expect(dialog.getByTestId(`${p}-settings-${PATCH.id}`)).toContainText("No settings change");
    // a minor: no notes for its version, a migration by name, a destructive one flagged, a setting needing a value
    await expect(dialog.getByTestId(`${p}-notes-${MINOR.id}-${MINOR.to}`)).toHaveText(`No notes for ${MINOR.to}`);
    await expect(dialog.getByTestId(`${p}-migration-${MINOR.migration}`)).toHaveAttribute("data-destructive", "false");
    const destructive = dialog.getByTestId(`${p}-migration-${MINOR.destructive}`);
    await expect(destructive).toHaveAttribute("data-destructive", "true");
    await expect(destructive).toContainText("blocked until you confirm it");
    await expect(dialog.getByTestId(`${p}-setting-${MINOR.id}-${MINOR.setting}`)).toContainText("needs a value");
    // the majors: acknowledgement needed, and notes with markup shown as literal text (nothing of it runs)
    for (const m of MAJORS) {
      await expect(dialog.getByTestId(`${p}-version-${m.brick}`)).toHaveText(`${m.brick}: ${m.from} → ${m.to} (major)`);
      await expect(dialog.getByTestId(`${p}-ack-${m.brick}`)).toHaveText(`Needs acknowledgement (${m.acknowledge})`);
      await expect(dialog.getByTestId(`${p}-notes-${m.brick}-${m.to}`)).toContainText(MARKUP_NOTES);
    }
    await expect(dialog.locator("script, img")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __upgradeReviewPwned?: boolean }).__upgradeReviewPwned ?? null)).toBeNull();

    // ---- on to the deploy plan (preview): the review is expanded there, with the 6.2 acknowledgement panel
    await dialog.getByTestId("upgrade-review-dialog-continue").click();
    await expect(dialog).toHaveCount(0);
    const modal = page.getByTestId("deploy-plan-modal");
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId("deploy-plan-env-tab-preview")).toHaveAttribute("aria-selected", "true");
    const toggle = modal.getByTestId("deploy-plan-review-upgrade-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const review = modal.getByTestId("deploy-plan-upgrade-review");
    await expect(review.getByTestId(`deploy-plan-upgrade-review-version-${MINOR.id}`)).toHaveText(`${MINOR.id}: ${MINOR.from} → ${MINOR.to} (minor)`);
    await expect(modal.getByTestId("deploy-plan-upgrade-ack")).toBeVisible();

    // acknowledged in the panel: the review shows them as given, and the deploy carries both
    for (const m of MAJORS) await modal.getByTestId(`deploy-plan-upgrade-ack-checkbox-${m.brick}`).check();
    await modal.getByTestId("deploy-plan-upgrade-ack-confirm").click();
    await expect(modal.getByTestId("deploy-plan-preflight")).toBeVisible();
    for (const m of MAJORS) await expect(review.getByTestId(`deploy-plan-upgrade-review-ack-${m.brick}`)).toHaveAttribute("data-acknowledged", "true");
    await modal.getByTestId("confirm-and-deploy-button").click();
    await expect(modal.getByTestId("deploy-execution-success")).toContainText("Deployed revision r9");
    await expect
      .poll(() => sent.filter((r) => r.route === "deploy" && !r.refused).map((r) => r.body.acknowledgeUpgrades))
      .toEqual([MAJORS.map((m) => m.acknowledge)]);

    // the review can be folded away and back
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(modal.getByTestId("deploy-plan-upgrade-review")).toHaveCount(0);
    await toggle.click();
    await expect(modal.getByTestId("deploy-plan-upgrade-review")).toBeVisible();

    expect(pageErrors).toEqual([]);
  });
});

async function signIn(page: Page) {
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
  await expect(page.getByTestId("project-switcher")).toHaveAttribute("data-project", "acme-saas", { timeout: 15_000 });
}
