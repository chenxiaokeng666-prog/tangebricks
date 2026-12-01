import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { platformOperatorRefusal, requirePermission } from "@tangebricks/sdk";
import { MAX_METER_EVENT_VALUE, MeteringService, type MeterAggregation } from "./metering.ts";
import { meteringMiddleware, type MeterEnv } from "./middleware.ts";
import { METERING_PERMISSIONS } from "./permissions.ts";

export const DefineMeterSchema = z.object({
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  aggregation: z.enum(["sum", "count", "max", "last"]).default("sum"),
});

export const IngestEventSchema = z.object({
  meterKey: z.string().min(1).max(64),
  // Story 1.9: usage only goes up; negative or non-finite values are refused.
  value: z.number().finite().nonnegative().max(MAX_METER_EVENT_VALUE).default(1.0),
  idempotencyKey: z.string().max(128).optional(),
  timestamp: z.string().datetime().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const IdempotencyKeySchema = z.string().min(1).max(128);

type Ctx = Context<MeterEnv>;

/** Every error answer has the shared shape `{ error: { code, message } }`. */
const fail = (c: Ctx, status: ContentfulStatusCode, code: string, message: string) => c.json({ error: { code, message } }, status);

export function createMeteringRoutes(): Hono<MeterEnv> {
  const app = new Hono<MeterEnv>();

  app.use("*", meteringMiddleware);

  // POST /meters - define meter. Meter definitions are a global catalog every tenant reads, so only a platform operator
  // may write them (same class as sweep B1).
  app.post("/meters", async (c) => {
    const denied = await platformOperatorRefusal(c.env, c.get("user"), c.get("ctx"));
    if (denied) return fail(c, denied.status, denied.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN", denied.body.error);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = DefineMeterSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }

    const service = c.get("metering") || new MeteringService(c.env.DB);
    const meter = await service.defineMeter(parsed.data.key, parsed.data.name, parsed.data.aggregation as MeterAggregation);

    return c.json({ meter }, 201);
  });

  // GET /meters - list meters
  app.get("/meters", async (c) => {
    const service = c.get("metering") || new MeteringService(c.env.DB);
    const meters = await service.listMeters();
    return c.json({ meters }, 200);
  });

  // POST /events - ingest event
  app.post("/events", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return fail(c, 400, "MISSING_WORKSPACE_CONTEXT", "Missing workspace context");
    // Story 3.4: every member by default (`usage.record`).
    const denied = await requirePermission(c, METERING_PERMISSIONS, "usage.record");
    if (denied) return denied;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = IngestEventSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }

    const workspaceId = ctx.workspaceId;

    // Story 3.2: the `Idempotency-Key` header is the same key as the body's `idempotencyKey`. Both may be sent only
    // when they agree.
    const headerKey = c.req.header("Idempotency-Key");
    if (headerKey !== undefined && !IdempotencyKeySchema.safeParse(headerKey).success) {
      return fail(c, 400, "VALIDATION_ERROR", "Idempotency-Key must be 1 to 128 characters");
    }
    if (headerKey !== undefined && parsed.data.idempotencyKey !== undefined && headerKey !== parsed.data.idempotencyKey) {
      return fail(c, 400, "VALIDATION_ERROR", "The Idempotency-Key header and the body's idempotencyKey differ");
    }

    const service = c.get("metering") || new MeteringService(c.env.DB);
    const result = await service.ingestEvent({
      workspaceId,
      meterKey: parsed.data.meterKey,
      value: parsed.data.value,
      idempotencyKey: headerKey ?? parsed.data.idempotencyKey,
      timestamp: parsed.data.timestamp,
      metadata: parsed.data.metadata,
    });

    if (!result.ok) {
      const code = result.code ?? "INGEST_FAILED";
      if (code === "INGEST_FAILED") return fail(c, 500, code, "The usage event could not be recorded");
      return fail(c, code === "IDEMPOTENCY_KEY_REUSED" ? 409 : 400, code, result.error ?? code);
    }

    return c.json(result, result.duplicate ? 200 : 201);
  });

  // GET /usage - query usage summary
  app.get("/usage", async (c) => {
    const ctx = c.get("ctx");
    if (!ctx) return fail(c, 400, "MISSING_WORKSPACE_CONTEXT", "Missing workspace context");
    const workspaceId = ctx.workspaceId;
    const windowPeriod = c.req.query("windowPeriod");

    const service = c.get("metering") || new MeteringService(c.env.DB);
    const usage = await service.getUsageSummary(workspaceId, windowPeriod || undefined);

    return c.json({ workspace_id: workspaceId, usage }, 200);
  });

  return app;
}
