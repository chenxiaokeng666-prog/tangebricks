import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { platformOperatorRefusal, requirePermission } from "@poc/sdk";
import { PlanService } from "./plans.ts";
import { createPlanEntitlementMiddleware } from "./middleware.ts";
import type { PlanEnv } from "./middleware.ts";
import type { CreditPeriod, PlanCreditCharger, PlanCreditsConfig } from "./credits.ts";
import { PLAN_PERMISSIONS } from "./permissions.ts";

export interface PlanRouteOptions {
  defaultTier?: "free" | "pro" | "enterprise";
  /**
   * Story 1.20: the `planCredits` setting ("free:100,pro:1000"). The assembler passes it, with `creditPeriod` and
   * credit-wallet's `walletCharger` as `charger`, only while it is set; then reading or creating a workspace's
   * subscription grants that plan's credits once per period.
   */
  planCredits?: string;
  creditPeriod?: CreditPeriod;
  charger?: PlanCreditCharger;
}

const ChangePlanSchema = z.object({
  planId: z.string().min(1).max(64),
});

const CancelPlanSchema = z.object({
  immediately: z.boolean().default(false),
});

const CreatePlanSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  priceCents: z.number().int().min(0),
  billingInterval: z.enum(["month", "year", "one_time"]),
  features: z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])).default({}),
});

type Ctx = Context<PlanEnv>;

/** Every error answer has the shared shape `{ error: { code, message } }`; `extra` fields sit alongside it. */
const fail = (c: Ctx, status: ContentfulStatusCode, code: string, message: string, extra: Record<string, unknown> = {}) =>
  c.json({ error: { code, message }, ...extra }, status);
const refused = (c: Ctx, denied: { status: 401 | 403; body: { error: string } }) =>
  fail(c, denied.status, denied.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", denied.body.error);
const noWorkspace = (c: Ctx) => fail(c, 400, "MISSING_WORKSPACE_CONTEXT", "Missing workspace context");

export function createPlanRoutes(options: PlanRouteOptions = {}): Hono<PlanEnv> {
  const app = new Hono<PlanEnv>();
  const credits: PlanCreditsConfig = {
    ...(options.charger ? { charger: options.charger } : {}),
    ...(options.planCredits ? { planCredits: options.planCredits } : {}),
    ...(options.creditPeriod ? { creditPeriod: options.creditPeriod } : {}),
  };
  const planService = (db: PlanEnv["Bindings"]["DB"]) => new PlanService(db, options.defaultTier, credits);

  app.use("*", createPlanEntitlementMiddleware(options.defaultTier, credits));

  // List public plans
  app.get("/plans", async (c) => {
    const service = planService(c.env.DB);
    const plans = await service.listPlans();
    return c.json({ plans }, 200);
  });

  // Create or update a plan definition. Plans and their prices are global (every tenant buys from them), so only a
  // platform operator may write them; no workspace role is enough (audit risk 14).
  app.post("/plans", async (c) => {
    const denied = await platformOperatorRefusal(c.env, c.get("user"), c.get("ctx"));
    if (denied) return refused(c, denied);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = CreatePlanSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }

    const service = planService(c.env.DB);
    const plan = await service.createPlan(parsed.data.id, parsed.data.name, parsed.data.priceCents, parsed.data.billingInterval, parsed.data.features);

    return c.json({ plan }, 201);
  });

  // Get active subscription for caller's workspace
  app.get("/subscriptions/current", async (c) => {
    // The verified workspace only (story 3.2): never a workspace the caller named.
    const workspace = verifiedWorkspace(c);
    if (!workspace) return noWorkspace(c);

    const service = planService(c.env.DB);
    const sub = await service.getSubscription(workspace.id);
    return c.json({ subscription: sub }, 200);
  });

  // Upgrade or switch plan. Owner/admin by default (audit risk 14; story 3.4: `subscriptions.change`); a priced plan
  // needs a paid state (story 0.9).
  app.post("/subscriptions/change", async (c) => {
    const denied = await requirePermission(c, PLAN_PERMISSIONS, "subscriptions.change");
    if (denied) return denied;
    // The verified workspace only (story 3.2): never a workspace the caller named.
    const workspace = verifiedWorkspace(c);
    if (!workspace) return noWorkspace(c);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = ChangePlanSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", "Invalid planId");
    }

    const service = planService(c.env.DB);
    const changed = await service.changePlan(workspace.id, parsed.data.planId);
    if (!changed.ok) {
      // `code` stays at the top level too, for callers written before the shared error shape (story 3.2).
      return fail(c, changed.status, changed.code, changed.error, { code: changed.code });
    }
    return c.json({ subscription: changed.subscription }, 200);
  });

  // Cancel subscription. Owner/admin by default (story 0.6; story 3.4: `subscriptions.cancel`).
  app.post("/subscriptions/cancel", async (c) => {
    const denied = await requirePermission(c, PLAN_PERMISSIONS, "subscriptions.cancel");
    if (denied) return denied;
    // The verified workspace only (story 3.2): never a workspace the caller named.
    const workspace = verifiedWorkspace(c);
    if (!workspace) return noWorkspace(c);

    let body: unknown = {};
    try {
      body = await c.req.json();
    } catch {
      // Body is optional
    }

    const parsed = CancelPlanSchema.safeParse(body);
    const immediately = parsed.success ? parsed.data.immediately : false;

    const service = planService(c.env.DB);
    const success = await service.cancelSubscription(workspace.id, immediately);
    // Story 3.2: the answer also carries the subscription as it now stands.
    return c.json({ success, subscription: await service.getSubscription(workspace.id) }, 200);
  });

  return app;
}

/** The workspace the workspace middleware verified (`ctx`), or none. */
function verifiedWorkspace(c: Ctx): { id: string } | undefined {
  const ctx = c.get("ctx");
  return ctx ? { id: ctx.workspaceId } : undefined;
}
