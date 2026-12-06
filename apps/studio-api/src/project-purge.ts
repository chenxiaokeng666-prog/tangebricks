import type { D1Like } from "@tangebricks/sdk";
import type { StudioApiEnv } from "./blueprint-do.ts";
import { sandboxDurableObjectName } from "./sandbox-do.ts";
import type { SandboxDoNamespace, SandboxDoRpc } from "./sandbox-do.ts";

// A project slug is global (`projects.project_id` is the primary key), and everything Studio keeps per project is keyed
// by it: the Blueprint DO (named by the slug), each sandbox DO (`<slug>/<sandboxId>`) and the per-project STUDIO_DB rows.
// When a project goes (today: with its org), all of that goes with it, so a later project with the same slug, in any
// org, starts empty.
//
// Design (fix/reused-project-slug-state):
//  1. Org delete writes a purge marker (studio_project_purges) for each of its projects in the same batch that removes
//     their rows, then purges each one and clears its marker. A purge that fails keeps its marker.
//  2. Creating a project purges the slug's leftover state right after the creating org has claimed the slug and before
//     the project is initialised, whether or not a marker is there (this also clears state left by deletes made before
//     this fix). If the purge fails the claim is given back.
//  3. A write that implicitly claims a slug with no project row (authorizeProjectAccess) is refused while a purge
//     marker is pending; the project has to be created through the create route, which purges first.
//  4. A purge never touches a project that exists: every step re-checks that the slug has no projects row, or only the
//     row of the org that has just claimed it. The Blueprint DO makes that check and its wipe as one step.
// Purges are idempotent: a retry deletes what is left and is a no-op once nothing is.
//
// Kept on purpose: the audit logs (studio_audit_log, studio_audit_logs) and the onboarding analytics are org-scoped
// records of what an org did; every read of them is scoped to the reader's org, so they are not project state.

/**
 * STUDIO_DB tables that hold state of one project, keyed by its slug (`column`). A table that does not exist yet (made
 * lazily, or by a later story) or lacks the column is skipped.
 */
const PROJECT_STATE_TABLES: ReadonlyArray<{ table: string; column: string }> = [
  { table: "studio_builds", column: "project_id" },
  { table: "builds", column: "project_id" },
  { table: "project_environments", column: "project_id" },
  { table: "project_deployments", column: "project_id" },
  { table: "deployments", column: "project_id" },
  { table: "deployment_steps", column: "project_id" },
  { table: "deploy_restore_points", column: "project_id" },
  { table: "sandbox_deploys", column: "project_id" },
  { table: "studio_sandboxes", column: "project_id" },
  { table: "studio_secret_vault", column: "project_id" },
  { table: "studio_connections_metadata", column: "project_id" },
  { table: "studio_oauth_states", column: "project_id" },
  { table: "studio_connection_requests", column: "project_id" },
  { table: "px_connections", column: "project_id" },
  { table: "project_retention_settings", column: "project_id" },
  { table: "studio_approval_requests", column: "project_id" },
  { table: "data_browser_audit_log", column: "project_id" },
  { table: "mcp_files", column: "project" },
  { table: "mcp_builds", column: "project" },
  { table: "px_runs", column: "project_id" },
  { table: "px_step_events", column: "project_id" },
  { table: "px_logs", column: "project_id" },
  { table: "px_http_rollups", column: "project_id" },
  { table: "px_queue_metrics", column: "project_id" },
];

/** The sandbox id Studio gives a project's sandbox when the caller names none (one per project). */
export function defaultSandboxIdFor(project: string): string {
  const sanitized = project
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return `sbx-${sanitized || "project"}`;
}

export class ProjectStillExistsError extends Error {
  constructor(project: string) {
    super(`Project "${project}" exists; its state is not purged`);
    this.name = "ProjectStillExistsError";
  }
}

export interface PurgeProjectStateOptions {
  /** The org that has just claimed the slug (project create): its own fresh projects row does not stop the purge. */
  claimedByOrgId?: string;
  /** The hosted sandbox platform of the project (Studio's in-memory one in tests); its sandboxes are destroyed. */
  sandboxPlatformFor?: (project: string) => { destroySandbox(dispatchNamespace: string, sandboxId: string): unknown };
}

function isMissingTableOrColumn(error: unknown): boolean {
  const message = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
  return /no such table|no such column/i.test(message);
}

async function assertPurgeable(db: D1Like, project: string, claimedByOrgId: string | undefined): Promise<void> {
  const row = await db.prepare("SELECT org_id FROM projects WHERE project_id = ? LIMIT 1").bind(project).first<{ org_id: string }>();
  if (row && row.org_id !== claimedByOrgId) throw new ProjectStillExistsError(project);
}

/**
 * Deletes everything Studio keeps for `project`: its Blueprint DO storage (and alarm), its sandboxes (platform and
 * sandbox DOs) and its rows in the per-project STUDIO_DB tables (and in DB, the env database, when it is a separate one).
 * Refuses (ProjectStillExistsError) while the slug belongs to a project, unless it is the fresh claim of
 * `claimedByOrgId`. Safe to retry.
 */
export async function purgeProjectState(env: StudioApiEnv, project: string, options: PurgeProjectStateOptions = {}): Promise<void> {
  const db = env.STUDIO_DB;
  const claimedByOrgId = options.claimedByOrgId;
  await assertPurgeable(db, project, claimedByOrgId);

  // Sandboxes: every one recorded for the project, and the default id unless another project holds it.
  const sandboxRows = await db
    .prepare("SELECT sandbox_id, dispatch_namespace FROM studio_sandboxes WHERE project_id = ?")
    .bind(project)
    .all<{ sandbox_id: string; dispatch_namespace: string | null }>();
  const sandboxes = new Map<string, string>();
  for (const row of sandboxRows.results ?? []) sandboxes.set(row.sandbox_id, row.dispatch_namespace || "px-sandboxes");
  const defaultId = defaultSandboxIdFor(project);
  if (!sandboxes.has(defaultId)) {
    const owner = await db.prepare("SELECT project_id FROM studio_sandboxes WHERE sandbox_id = ? LIMIT 1").bind(defaultId).first<{ project_id: string }>();
    if (!owner) sandboxes.set(defaultId, "px-sandboxes");
  }
  const sandboxNamespace = env.SANDBOX_DO as unknown as SandboxDoNamespace | undefined;
  for (const [sandboxId, dispatchNamespace] of sandboxes) {
    if (options.sandboxPlatformFor) await options.sandboxPlatformFor(project).destroySandbox(dispatchNamespace, sandboxId);
    // The sandbox DO is named by project and sandbox, so it is this project's whichever platform is selected.
    if (sandboxNamespace) {
      const stub = sandboxNamespace.get(sandboxNamespace.idFromName(sandboxDurableObjectName(project, sandboxId))) as SandboxDoRpc;
      const result = await stub.call({ op: "purge" }, Date.now());
      if (!result.ok) throw new Error(`Sandbox ${sandboxId} of project ${project} was not purged: ${result.error.message}`);
    }
  }

  // The Blueprint DO checks that the slug is still free and wipes itself in one step (no other request runs between).
  if (env.BLUEPRINT_DO) {
    const stub = env.BLUEPRINT_DO.get(env.BLUEPRINT_DO.idFromName(project));
    const res = await stub.fetch(`http://blueprint-do/purge?project=${encodeURIComponent(project)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project, claimedByOrgId: claimedByOrgId ?? null }),
    });
    if (res.status === 409) throw new ProjectStillExistsError(project);
    if (!res.ok) throw new Error(`Blueprint state of project ${project} was not purged (status ${res.status})`);
  }

  // STUDIO_DB rows: each delete holds its own guard, so a project created meanwhile keeps its rows.
  for (const { table, column } of PROJECT_STATE_TABLES) {
    try {
      await db
        .prepare(`DELETE FROM ${table} WHERE ${column} = ?1 AND NOT EXISTS (SELECT 1 FROM projects WHERE project_id = ?1 AND org_id IS NOT ?2)`)
        .bind(project, claimedByOrgId ?? null)
        .run();
    } catch (error) {
      if (!isMissingTableOrColumn(error)) throw error;
    }
  }
  // DB (the env database) has no projects table to guard on, so the slug is checked again just before.
  const envDb = env.DB;
  if (envDb && envDb !== db) {
    await assertPurgeable(db, project, claimedByOrgId);
    for (const { table, column } of PROJECT_STATE_TABLES) {
      try {
        await envDb.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).bind(project).run();
      } catch (error) {
        if (!isMissingTableOrColumn(error)) throw error;
      }
    }
  }
}

/** Org delete: purges each deleted project and clears its marker; a failure is recorded on the marker and returned. */
export async function purgeDeletedProjects(
  env: StudioApiEnv,
  projects: readonly string[],
  options: Omit<PurgeProjectStateOptions, "claimedByOrgId"> = {},
): Promise<string[]> {
  const pending: string[] = [];
  for (const project of projects) {
    try {
      await purgeProjectState(env, project, options);
      await env.STUDIO_DB.prepare("DELETE FROM studio_project_purges WHERE project_id = ?").bind(project).run();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`purge of deleted project ${project} failed:`, message);
      await env.STUDIO_DB.prepare("UPDATE studio_project_purges SET attempts = attempts + 1, last_error = ? WHERE project_id = ?")
        .bind(message.slice(0, 500), project)
        .run()
        .catch(() => {});
      pending.push(project);
    }
  }
  return pending;
}

/** Whether `project` has a purge that has not completed (its slug must not be claimed except through project create). */
export async function hasPendingProjectPurge(db: D1Like, project: string): Promise<boolean> {
  try {
    const row = await db.prepare("SELECT project_id FROM studio_project_purges WHERE project_id = ? LIMIT 1").bind(project).first<{ project_id: string }>();
    return Boolean(row);
  } catch (error) {
    if (isMissingTableOrColumn(error)) return false;
    throw error;
  }
}
