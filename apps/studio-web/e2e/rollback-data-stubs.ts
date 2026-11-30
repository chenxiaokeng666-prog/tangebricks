// Story 6.4: a Studio whose rollback of acme-saas's preview to its older deployment restores the code by default (the data
// is kept: the one migration since then only adds) and offers the opt-in data restore with its loss window. The e2e
// backend has no restore point to show, so acme-saas's environment routes are answered here; nothing reaches the
// backend's deploy target. Every rollback request body is recorded, so a test waits on what was sent.
import type { Page } from "@playwright/test";
import { ROLL_FORWARD_TARGET, acmeEnvironments } from "./upgrade-ack-stubs.ts";

export const ROLLBACK_TARGET = ROLL_FORWARD_TARGET;
const LOSS_WINDOW = "Restoring data loses every write made since 14:02 UTC on 2026-11-30 (about 37 minutes ago).";
/** Story 6.4 review: what Studio shows, worked out from the bookmark's time when shown (the "ago" part changes with time). */
export const SHOWN_LOSS_WINDOW = "Restoring data loses every write made since 14:02 UTC on 30 Nov 2026 (";
const SCHEMA_NOTE =
  "The data is kept. The older code runs on the current schema, which has 1 newer migration(s) (0012_audit-trail__0003_note.sql); they only add, so the older code still works on it.";

const hash = (c: string) => c.repeat(64);

function review(restoreData: boolean) {
  return {
    kind: restoreData ? "code_and_data" : "code",
    dataKept: !restoreData,
    summary: restoreData
      ? `The code goes back and the data is restored to the snapshot taken at 2026-11-30T14:02:00.000Z. ${LOSS_WINDOW}`
      : `Code only: the data is kept. ${SCHEMA_NOTE}`,
    schema: { codeOnlyAllowed: true, migrationsSinceTarget: [{ name: "0012_audit-trail__0003_note.sql", additive: true }], note: SCHEMA_NOTE },
    dataRestore: {
      available: true,
      restorePointDeploymentId: "dep_e2e_6_2_r8",
      takenAt: "2026-11-30T14:02:00.000Z",
      minutesAgo: 37,
      ago: "about 37 minutes ago",
      lossWindow: LOSS_WINDOW,
    },
  };
}

function plan() {
  return {
    project: "acme-saas",
    envName: "preview",
    revision: 6,
    action: "update",
    worker: { scriptName: "px-acme-saas-preview", currentBuildHash: hash("a"), nextBuildHash: hash("c"), changed: true },
    d1: { databaseName: "px-acme-saas-preview-db", createDatabase: false, pendingMigrations: [], pendingMigrationSql: {}, destructiveWarnings: [] },
    queues: [],
    cronTriggers: { currentCrons: [], nextCrons: [], schedulesCount: 0, changed: false },
    workflows: [],
    secrets: [],
    blockers: [],
  };
}

/** Answers acme-saas's environment routes; returns the rollback request bodies sent. */
export async function stubRollbackDataStudio(page: Page): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/projects\/acme-saas\/environments(\?.*)?$/, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: acmeEnvironments() }) : route.continue(),
  );
  await page.route(/\/api\/projects\/acme-saas\/environments\/(preview|production)\/upgrades(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        project: "acme-saas",
        envName: "preview",
        catalogVersion: hash("f"),
        deployed: { buildHash: hash("a"), revision: 8 },
        upgradeAvailable: false,
        highest: null,
        bricks: [],
        requiresAcknowledgement: [],
      },
    }),
  );
  await page.route(/\/api\/projects\/acme-saas\/environments\/preview\/rollback(\?.*)?$/, async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    sent.push(body);
    const restoreData = body.restoreData === true;
    const base = {
      rollbackFromDeploymentId: "dep_e2e_6_2_r8",
      targetDeploymentId: ROLLBACK_TARGET,
      project: "acme-saas",
      orgId: "org_e2e",
      envName: "preview",
      reusedCachedBuild: true,
      assembleCount: 0,
      plan: plan(),
      rollback: review(restoreData),
    };
    if (body.dryRun === true) return route.fulfill({ json: { ok: true, dryRun: true, ...base } });
    if (restoreData && body.confirmDataLoss !== "preview")
      return route.fulfill({
        status: 422,
        json: { ok: false, error: { code: "DATA_RESTORE_CONFIRMATION_REQUIRED", message: `${LOSS_WINDOW} Type "preview" to confirm.` }, ...base },
      });
    return route.fulfill({
      json: {
        ok: true,
        deployId: "dep_e2e_6_4_r10",
        statusMessage: "Rolled back to r6",
        revision: 6,
        buildHash: hash("c"),
        ...base,
        ...(restoreData ? { restoreData: { restored: true, fromDeploymentId: "dep_e2e_6_2_r8", bookmark: "bm_e2e" }, previous_bookmark: "bm_e2e_prev" } : {}),
      },
    });
  });
  return sent;
}

/** Story 6.4: an agent's pending rollback with the data restore: the approval states the loss window. */
export async function stubDataRestoreApproval(page: Page): Promise<void> {
  const approval = {
    approvalId: "apr_e2e_6_4",
    orgId: "org_e2e",
    projectId: "acme-saas",
    action: "rollback",
    env: "preview",
    target: ROLLBACK_TARGET,
    blueprintRev: 8,
    planFingerprint: hash("4"),
    status: "pending",
    requestedBy: { tokenId: "mcp_e2e_6_4", clientName: "rollback-agent", userId: null },
    decidedBy: null,
    summary: {
      rollback: { kind: "code_and_data", dataKept: false, summary: review(true).summary },
      restoreData: true,
      restorePointDeploymentId: "dep_e2e_6_2_r8",
      dataRestore: { takenAt: "2026-11-30T14:02:00.000Z", ago: "about 37 minutes ago", lossWindow: LOSS_WINDOW },
      migrationsSinceTarget: ["0012_audit-trail__0003_note.sql"],
      targetDeploymentId: ROLLBACK_TARGET,
      targetRevision: 6,
      from: { deploymentId: "dep_e2e_6_2_r8", codeHash: hash("a"), buildHash: hash("a") },
      to: { deploymentId: ROLLBACK_TARGET, codeHash: hash("c"), buildHash: hash("c") },
    },
    createdAt: new Date().toISOString(),
    decidedAt: null,
    consumedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await page.route(/\/api\/projects\/acme-saas\/approvals(\?.*)?$/, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { approvals: [approval] } }) : route.continue(),
  );
}
