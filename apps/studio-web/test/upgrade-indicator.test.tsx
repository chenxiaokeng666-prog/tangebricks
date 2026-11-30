import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioApp } from "../src/App.tsx";
import { describeUpgradeIndicator } from "../src/api.ts";
import { useStudioStore } from "../src/store.ts";
import { PRESET_BLUEPRINTS } from "../src/types.ts";

// Story 6.1: Studio's "upgrade available" indicator. The top bar asks the live environment's upgrades (production, else
// preview) and shows the largest move; a major says it needs acknowledgement.

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function mockStudio(upgrades: Record<string, unknown> | null) {
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    asked.push(url);
    if (/\/environments\/[a-z]+\/upgrades/.test(url)) return upgrades ? json(upgrades) : new Response("{}", { status: 404 });
    if (/\/environments(\?|$)/.test(url))
      return json({
        project: "upgrade-app",
        orgId: "org_owner",
        activeToken: null,
        environments: [
          { envName: "preview", deployedRev: 3, buildHash: "b".repeat(64) },
          { envName: "production", deployedRev: 2, buildHash: "a".repeat(64) },
        ],
        sandbox: null,
      });
    return json({});
  });
  return asked;
}

describe("the upgrade-available indicator", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "owner@example.com", name: "Owner" },
      orgs: [{ id: "org_owner", slug: "owner-org", name: "Owner Org", role: "owner" }],
      activeOrgId: "org_owner",
      projectState: { ...PRESET_BLUEPRINTS["b2b-workspace-app"]!, project: "upgrade-app" },
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows a patch upgrade of the production environment, naming each brick's move", async () => {
    const asked = mockStudio({
      project: "upgrade-app",
      envName: "production",
      upgradeAvailable: true,
      highest: "patch",
      bricks: [{ id: "audit-trail", from: "1.3.0", to: "1.3.1", kind: "patch" }],
      requiresAcknowledgement: [],
    });
    render(<StudioApp />);
    const badge = await screen.findByTestId("topbar-upgrade-badge");
    expect(badge.textContent).toBe("Upgrade available (patch)");
    expect(badge.getAttribute("title")).toBe("audit-trail 1.3.0 → 1.3.1 (patch)");
    expect(asked.some((u) => u.includes("/api/projects/upgrade-app/environments/production/upgrades"))).toBe(true);
  });

  it("a major says it needs acknowledgement", async () => {
    mockStudio({
      upgradeAvailable: true,
      highest: "major",
      bricks: [{ id: "audit-trail", from: "1.3.1", to: "2.0.0", kind: "major" }],
      requiresAcknowledgement: ["audit-trail@2"],
    });
    render(<StudioApp />);
    const badge = await screen.findByTestId("topbar-upgrade-badge");
    expect(badge.getAttribute("data-upgrade-kind")).toBe("major");
    expect(badge.getAttribute("title")).toContain("needs acknowledgement");
  });

  it("nothing to upgrade: no indicator", async () => {
    const asked = mockStudio({ upgradeAvailable: false, highest: null, bricks: [], requiresAcknowledgement: [] });
    render(<StudioApp />);
    await waitFor(() => expect(asked.some((u) => u.includes("/upgrades"))).toBe(true));
    expect(screen.queryByTestId("topbar-upgrade-badge")).toBeNull();
  });

  it("describeUpgradeIndicator ignores downgrades and reports nothing without a forward move", () => {
    expect(describeUpgradeIndicator(null)).toBeNull();
    expect(
      describeUpgradeIndicator({ upgradeAvailable: false, highest: null, bricks: [{ id: "a", from: "2.0.0", to: "1.0.0", kind: "downgrade" }] }),
    ).toBeNull();
    expect(
      describeUpgradeIndicator({
        upgradeAvailable: true,
        highest: "minor",
        bricks: [
          { id: "a", from: "1.0.0", to: "1.1.0", kind: "minor" },
          { id: "b", from: "2.0.0", to: "1.0.0", kind: "downgrade" },
        ],
      }),
    ).toEqual({ label: "Upgrade available (minor)", title: "a 1.0.0 → 1.1.0 (minor)", major: false });
  });
});
