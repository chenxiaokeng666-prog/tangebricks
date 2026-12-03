import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioApp } from "../src/App.tsx";
import type { UpgradeReviewPayload } from "../src/api.ts";
import { DeployPlanModal } from "../src/components/DeployPlanModal.tsx";
import { UpgradeReview } from "../src/components/UpgradeReview.tsx";
import { useStudioStore } from "../src/store.ts";
import { PRESET_BLUEPRINTS } from "../src/types.ts";
import { openUpgradeReviewFromMenu } from "./top-bar-helpers.ts";

// Story 6.3: the upgrade review: per moving brick, its version change (and a major's acknowledgement), its release
// notes (plain text, never markup), the migrations it adds (a destructive one flagged) and the settings that change.

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const NOTES = '<script>window.__pwned = true</script><img src=x onerror="window.__pwned = true"> fixes a rounding error';

const REVIEW: UpgradeReviewPayload = {
  bricks: [
    {
      id: "audit-trail",
      from: "1.3.0",
      to: "1.3.1",
      kind: "patch",
      acknowledgement: null,
      changelog: [{ version: "1.3.1", notes: NOTES }],
      migrations: [],
      settings: [],
      settingErrors: [],
    },
    {
      id: "credit-wallet",
      from: "2.0.0",
      to: "2.1.0",
      kind: "minor",
      acknowledgement: null,
      changelog: [{ version: "2.1.0", notes: null }],
      migrations: [{ name: "0007_credit-wallet__0005_review.sql" }, { name: "0008_credit-wallet__0006_drop.sql", destructive: 'Drops table "cw_old"' }],
      settings: [
        { setting: "reviewContact", change: "added", to: "", needsValue: true },
        { setting: "reviewLimit", change: "default-changed", from: 3, to: 5 },
      ],
      settingErrors: [],
    },
    {
      id: "core-auth",
      from: "2.2.0",
      to: "3.0.0",
      kind: "major",
      acknowledgement: { key: "core-auth@3", acknowledged: false },
      changelog: [{ version: "3.0.0", notes: "sessions are shorter" }],
      migrations: null,
      settings: [],
      settingErrors: [],
    },
  ],
};

const upgrades = {
  project: "acme-saas",
  envName: "preview",
  catalogVersion: "f".repeat(64),
  deployed: { buildHash: "a".repeat(64), revision: 3 },
  upgradeAvailable: true,
  highest: "major",
  bricks: REVIEW.bricks.map((b) => ({ id: b.id, from: b.from, to: b.to, kind: b.kind })),
  requiresAcknowledgement: ["core-auth@3"],
  review: REVIEW,
};

describe("the upgrade review (story 6.3)", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStore({
      user: { id: "usr_owner", email: "owner@example.com", name: "Owner" },
      orgs: [{ id: "org_acme", slug: "acme", name: "Acme Labs", role: "owner" }],
      activeOrgId: "org_acme",
      activeProjectId: "acme-saas",
      currentRevision: 7,
      projectState: { ...PRESET_BLUEPRINTS["b2b-workspace-app"]!, project: "acme-saas" },
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as { __pwned?: boolean }).__pwned;
  });

  it("shows the four parts per brick, and release notes as literal text", () => {
    render(<UpgradeReview review={REVIEW} acknowledged={[]} testIdPrefix="t" />);
    expect(screen.getByTestId("t-upgrade-review-version-audit-trail").textContent).toBe("audit-trail: 1.3.0 → 1.3.1 (patch)");
    const notes = screen.getByTestId("t-upgrade-review-notes-audit-trail-1.3.1");
    expect(notes.textContent).toContain(NOTES);
    expect(notes.querySelector("script, img")).toBeNull();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
    expect(screen.getByTestId("t-upgrade-review-migrations-audit-trail").textContent).toContain("No new migrations");
    expect(screen.getByTestId("t-upgrade-review-settings-audit-trail").textContent).toContain("No settings change");

    expect(screen.getByTestId("t-upgrade-review-notes-credit-wallet-2.1.0").textContent).toBe("No notes for 2.1.0");
    expect(screen.getByTestId("t-upgrade-review-migration-0007_credit-wallet__0005_review.sql").getAttribute("data-destructive")).toBe("false");
    const drop = screen.getByTestId("t-upgrade-review-migration-0008_credit-wallet__0006_drop.sql");
    expect(drop.getAttribute("data-destructive")).toBe("true");
    expect(drop.textContent).toContain("blocked until you confirm it");
    expect(screen.getByTestId("t-upgrade-review-setting-credit-wallet-reviewContact").textContent).toContain("needs a value");
    expect(screen.getByTestId("t-upgrade-review-setting-credit-wallet-reviewLimit").textContent).toContain("default changes from 3 to 5");

    expect(screen.getByTestId("t-upgrade-review-ack-core-auth").textContent).toBe("Needs acknowledgement (core-auth@3)");
    expect(screen.getByTestId("t-upgrade-review-migrations-core-auth").textContent).toContain("Not known");
  });

  it("an acknowledgement already sent shows as given", () => {
    render(<UpgradeReview review={REVIEW} acknowledged={["core-auth@3"]} testIdPrefix="t" />);
    expect(screen.getByTestId("t-upgrade-review-ack-core-auth").getAttribute("data-acknowledged")).toBe("true");
  });

  it("the deploy plan offers the review of the selected environment before deploying", async () => {
    const asked: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      asked.push(url);
      if (/\/environments\/preview\/upgrades/.test(url)) return json(upgrades);
      if (/\/environments\/production\/upgrades/.test(url)) return json({ ...upgrades, upgradeAvailable: false, review: { bricks: [] } });
      return json({});
    });
    render(<DeployPlanModal open projectSlug="acme-saas" orgId="org_acme" initialEnvName="preview" onClose={() => {}} />);
    const toggle = await screen.findByTestId("deploy-plan-review-upgrade-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("deploy-plan-upgrade-review")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const review = screen.getByTestId("deploy-plan-upgrade-review");
    expect(within(review).getByTestId("deploy-plan-upgrade-review-brick-credit-wallet")).toBeTruthy();
    // production has nothing to upgrade: no review offered there
    fireEvent.click(screen.getByTestId("deploy-plan-env-tab-production"));
    await waitFor(() => expect(asked.some((u) => u.includes("/environments/production/upgrades"))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("deploy-plan-review-upgrade-toggle")).toBeNull());
  });

  it("the environment chip's Upgrades line opens the review, which continues to the deploy plan with the review expanded", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/environments\/[a-z]+\/upgrades/.test(url)) return json(upgrades);
      if (/\/environments(\?|$)/.test(url))
        return json({
          project: "acme-saas",
          orgId: "org_acme",
          activeToken: null,
          environments: [{ envName: "preview", deployedRev: 3, buildHash: "a".repeat(64) }],
          sandbox: null,
        });
      return json({});
    });
    render(<StudioApp />);
    await openUpgradeReviewFromMenu();
    const dialog = await screen.findByTestId("upgrade-review-dialog");
    expect(within(dialog).getByTestId("upgrade-review-dialog-upgrade-review-brick-core-auth")).toBeTruthy();
    expect(document.activeElement?.id).toBe("upgrade-review-dialog-title");
    fireEvent.click(within(dialog).getByTestId("upgrade-review-dialog-continue"));
    await waitFor(() => expect(screen.queryByTestId("upgrade-review-dialog")).toBeNull());
    const modal = await screen.findByTestId("deploy-plan-modal");
    await waitFor(() => expect(within(modal).getByTestId("deploy-plan-upgrade-review")).toBeTruthy());
    expect(within(modal).getByTestId("deploy-plan-review-upgrade-toggle").getAttribute("aria-expanded")).toBe("true");
  });

  it("the review from the chip's menu continues to the environment it reviewed, says which, keeps Tab inside and closes on its own Escape", async () => {
    const production = { ...upgrades, envName: "production" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/environments\/[a-z]+\/upgrades/.test(url)) return json(production);
      if (/\/environments(\?|$)/.test(url))
        return json({
          project: "acme-saas",
          orgId: "org_acme",
          activeToken: null,
          environments: [{ envName: "production", deployedRev: 3, buildHash: "a".repeat(64) }],
          sandbox: null,
        });
      return json({});
    });
    render(<StudioApp />);
    await openUpgradeReviewFromMenu();
    const badge = screen.getByTestId("env-chip");
    const dialog = await screen.findByTestId("upgrade-review-dialog");
    expect(within(dialog).getByTestId("upgrade-review-dialog-env").textContent).toContain("production");
    // Tab from the last control wraps to the first, Shift+Tab from the first to the last
    const cont = within(dialog).getByTestId("upgrade-review-dialog-continue");
    const close = within(dialog).getByTestId("upgrade-review-dialog-close");
    cont.focus();
    fireEvent.keyDown(cont, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cont);
    fireEvent.keyDown(cont, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("upgrade-review-dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(badge));
    await openUpgradeReviewFromMenu();
    fireEvent.click(within(await screen.findByTestId("upgrade-review-dialog")).getByTestId("upgrade-review-dialog-continue"));
    const modal = await screen.findByTestId("deploy-plan-modal");
    expect(within(modal).getByTestId("deploy-plan-env-tab-production").getAttribute("aria-selected")).toBe("true");
  });

  it("once the plan has loaded, the review is the plan's own (the build it deploys); before, the next new revision's", async () => {
    const planReview: UpgradeReviewPayload = { bricks: [{ ...REVIEW.bricks[0]!, id: "plan-only-brick" }] };
    let releasePlan: () => void = () => {};
    const planHeld = new Promise<void>((resolve) => (releasePlan = resolve));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/environments\/preview\/upgrades/.test(url)) return json(upgrades);
      if (/\/environments\/preview\/plan/.test(url)) {
        await planHeld;
        return json({
          project: "acme-saas",
          envName: "preview",
          revision: 8,
          action: "update",
          worker: { scriptName: "px-acme-saas-preview", currentBuildHash: "a".repeat(64), nextBuildHash: "b".repeat(64), changed: true },
          d1: { databaseName: "px-acme-saas-preview-db", createDatabase: false, pendingMigrations: [], pendingMigrationSql: {}, destructiveWarnings: [] },
          queues: [],
          cronTriggers: { currentCrons: [], nextCrons: [], schedulesCount: 0, changed: false },
          workflows: [],
          secrets: [],
          blockers: [],
          upgrades: { upgradeAvailable: true, highest: "patch", review: planReview },
        });
      }
      return json({});
    });
    render(<DeployPlanModal open projectSlug="acme-saas" orgId="org_acme" initialEnvName="preview" initialReviewOpen onClose={() => {}} />);
    const source = await screen.findByTestId("deploy-plan-upgrade-review-source");
    expect(source.getAttribute("data-source")).toBe("next-revision");
    expect(screen.getByTestId("deploy-plan-upgrade-review-brick-credit-wallet")).toBeTruthy();
    releasePlan();
    await waitFor(() => expect(screen.getByTestId("deploy-plan-upgrade-review-source").getAttribute("data-source")).toBe("plan"));
    expect(screen.getByTestId("deploy-plan-upgrade-review-brick-plan-only-brick")).toBeTruthy();
    expect(screen.queryByTestId("deploy-plan-upgrade-review-brick-credit-wallet")).toBeNull();
    // the toggle stayed mounted throughout
    expect(screen.getByTestId("deploy-plan-review-upgrade-toggle").getAttribute("aria-expanded")).toBe("true");
  });
});
