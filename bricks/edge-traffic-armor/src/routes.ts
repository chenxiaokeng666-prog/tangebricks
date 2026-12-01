import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { requirePermission } from "@tangebricks/sdk";
import { TrafficArmorService, type IpAction } from "./armor.ts";
import { trafficArmorMiddleware, type ArmorEnv } from "./middleware.ts";
import { ARMOR_PERMISSIONS } from "./permissions.ts";

export const AddRuleSchema = z.object({
  ipOrCidr: z.string().min(3).max(45),
  action: z.enum(["allow", "block", "challenge"]),
  reason: z.string().max(255).optional(),
});

export const RemoveRuleSchema = z.object({
  ipOrCidr: z.string().min(3).max(45),
});

type Ctx = Context<ArmorEnv>;

/** Every error answer has the shared shape `{ error: { code, message } }`. */
const fail = (c: Ctx, status: ContentfulStatusCode, code: string, message: string) => c.json({ error: { code, message } }, status);
const noWorkspace = (c: Ctx) => fail(c, 400, "MISSING_WORKSPACE_CONTEXT", "Missing workspace context");

export function createTrafficArmorRoutes(): Hono<ArmorEnv> {
  const app = new Hono<ArmorEnv>();

  app.use("*", trafficArmorMiddleware({ enforceIpRules: false }));

  // GET /armor/rules
  app.get("/armor/rules", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return noWorkspace(c);
    const workspaceId = ctx.workspaceId;

    const service = c.get("armorService") || new TrafficArmorService(c.env.DB);
    const rules = await service.listIpRules(workspaceId);

    return c.json({ rules }, 200);
  });

  // POST /armor/rules
  app.post("/armor/rules", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return noWorkspace(c);
    // Owner/admin by default (story 3.4: `ip_rules.write`): a member could otherwise block the owner's own IP.
    const denied = await requirePermission(c, ARMOR_PERMISSIONS, "ip_rules.write");
    if (denied) return denied;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = AddRuleSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }

    const workspaceId = ctx.workspaceId;

    const service = c.get("armorService") || new TrafficArmorService(c.env.DB);
    const rule = await service.addIpRule(workspaceId, parsed.data.ipOrCidr, parsed.data.action as IpAction, parsed.data.reason);

    return c.json({ rule }, 201);
  });

  // DELETE /armor/rules
  app.delete("/armor/rules", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return noWorkspace(c);
    // Owner/admin by default (story 3.4: `ip_rules.write`): a member could otherwise block the owner's own IP.
    const denied = await requirePermission(c, ARMOR_PERMISSIONS, "ip_rules.write");
    if (denied) return denied;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = RemoveRuleSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }

    const workspaceId = ctx.workspaceId;

    const service = c.get("armorService") || new TrafficArmorService(c.env.DB);
    const ok = await service.removeIpRule(workspaceId, parsed.data.ipOrCidr);

    if (!ok) {
      return fail(c, 404, "NOT_FOUND", "Rule not found");
    }

    return c.json({ ok: true }, 200);
  });

  // GET /armor/incidents
  app.get("/armor/incidents", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return noWorkspace(c);
    const workspaceId = ctx.workspaceId;

    const service = c.get("armorService") || new TrafficArmorService(c.env.DB);
    const incidents = await service.listIncidents(workspaceId);

    return c.json({ incidents }, 200);
  });

  return app;
}
