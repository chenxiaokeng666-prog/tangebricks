import { Hono } from "hono";
import { z } from "zod";
import { PROJECT_SLUG_PATTERN } from "@tangebricks/blueprint";
import { authorizeProjectAccess, recordStudioAuditLog, resolveStudioCaller } from "../auth.ts";
import { ensureStudioD1Schema } from "../blueprint-do.ts";
import type { StudioApiEnv } from "../blueprint-do.ts";

/** Story 11.17: the longest project display name, in characters (after trimming). */
const PROJECT_DISPLAY_NAME_MAX = 64;
// C0 and C1 control characters, and the bidirectional overrides and isolates that can make a name read as another.
// oxlint-disable-next-line no-control-regex
const PROJECT_DISPLAY_NAME_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/**
 * Story 11.17: PATCH /api/projects/:project's body. Only the display name (the slug is read-only, so a `project` or
 * `slug` key is refused with the rest of an unknown body); trimmed and NFC-normalised, at most 64 characters, no
 * control or direction-override characters. An empty name clears it.
 */
const ProjectRenameBodySchema = z
  .object({
    displayName: z
      .string({ error: "displayName must be a string" })
      .transform((v) => v.normalize("NFC").trim())
      .refine((v) => [...v].length <= PROJECT_DISPLAY_NAME_MAX, { message: `displayName must be at most ${PROJECT_DISPLAY_NAME_MAX} characters` })
      .refine((v) => !PROJECT_DISPLAY_NAME_FORBIDDEN.test(v), { message: "displayName must not contain control or text-direction characters" }),
    orgId: z.string().optional(),
  })
  .strict();

/** Story 11.17: the project routes added since index.ts stopped growing; index.ts mounts them with app.route. */
export function createProjectRoutes(): Hono<{ Bindings: StudioApiEnv }> {
  const router = new Hono<{ Bindings: StudioApiEnv }>();

  // Story 11.17: a project's display name (Settings, Project). The slug is the project's id everywhere (the URL, the
  // Blueprint DO, the deploys) and never changes; the name is only what people read, kept on STUDIO_DB's projects row
  // (display_name; migration 0016 and the guarded runtime ALTER). Builder or higher, human-only (an MCP token is refused
  // and the refusal audited), audited. An empty name clears it, and the slug is shown again.
  router.patch("/api/projects/:project", async (c) => {
    const resolved = await resolveStudioCaller(c.env, c.req.raw);
    if (!resolved.ok) {
      return c.json({ error: resolved.error }, 401);
    }

    const project = c.req.param("project");
    if (!PROJECT_SLUG_PATTERN.test(project)) {
      return c.json({ error: { code: "INVALID_PROJECT_SLUG", message: `Invalid project slug "${project}"` } }, 400);
    }

    const db = c.env.STUDIO_DB;
    await ensureStudioD1Schema(db);

    if (resolved.caller.kind === "mcp_token") {
      await recordStudioAuditLog(db, {
        orgId: resolved.caller.orgId,
        projectId: project,
        actorType: resolved.caller.author.type,
        actorId: resolved.caller.author.id,
        action: "project.rename",
        status: "forbidden",
        targetRef: project,
        details: { code: "FORBIDDEN_TOKEN_CALLER", tokenId: resolved.caller.tokenId },
        request: c.req.raw,
      });
      return c.json({ error: { code: "FORBIDDEN_TOKEN_CALLER", message: "Agents can't rename a project; a person renames it in Studio's Settings" } }, 403);
    }

    // A rename never creates a project: a write through authorizeProjectAccess would claim a slug with no row, so a
    // missing project is answered first (as a read of it is).
    const known = await db.prepare("SELECT org_id FROM projects WHERE project_id = ? LIMIT 1").bind(project).first<{ org_id: string }>();
    if (!known) {
      return c.json({ error: { code: "PROJECT_NOT_FOUND", message: `Project "${project}" not found` } }, 404);
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsedBody = ProjectRenameBodySchema.safeParse(rawBody);
    const authz = await authorizeProjectAccess(
      db,
      resolved.caller,
      project,
      "mutate",
      (parsedBody.success ? parsedBody.data.orgId : undefined) ?? c.req.query("orgId") ?? c.req.header("x-org-id"),
      "edit",
    );
    if (!authz.ok) {
      await recordStudioAuditLog(db, {
        orgId: authz.orgId,
        projectId: project,
        actorType: resolved.caller.author.type,
        actorId: resolved.caller.author.id,
        action: "project.rename",
        status: "forbidden",
        targetRef: project,
        details: { code: authz.error.code, role: authz.role },
        request: c.req.raw,
      });
      return c.json({ error: authz.error }, authz.status);
    }
    const existing = await db
      .prepare("SELECT display_name FROM projects WHERE project_id = ? AND org_id = ? LIMIT 1")
      .bind(project, authz.orgId)
      .first<{ display_name: string | null }>();
    if (!existing) {
      return c.json({ error: { code: "PROJECT_NOT_FOUND", message: `Project "${project}" not found` } }, 404);
    }

    if (!parsedBody.success) {
      return c.json(
        {
          error: {
            code: "INVALID_PROJECT_NAME",
            message: parsedBody.error.issues.map((i) => i.message).join("; "),
          },
        },
        400,
      );
    }

    const displayName = parsedBody.data.displayName === "" ? null : parsedBody.data.displayName;
    await db.prepare("UPDATE projects SET display_name = ? WHERE project_id = ? AND org_id = ?").bind(displayName, project, authz.orgId).run();
    await recordStudioAuditLog(db, {
      orgId: authz.orgId,
      projectId: project,
      actorType: resolved.caller.author.type,
      actorId: resolved.caller.author.id,
      action: "project.rename",
      status: "succeeded",
      targetRef: project,
      details: { from: existing.display_name ?? null, to: displayName },
      request: c.req.raw,
    });
    return c.json({ project, orgId: authz.orgId, displayName }, 200);
  });

  return router;
}
