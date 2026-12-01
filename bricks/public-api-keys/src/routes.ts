import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { RequestContext } from "@tangebricks/sdk";
import { refuseApiKeyCaller, requirePermission } from "@tangebricks/sdk";
import { ApiKeyService, MAX_KEY_EXPIRES_DAYS, isAllowedScopeSet } from "./keys.ts";
import { apiError, type ApiKeyEnv } from "./middleware.ts";
import { API_KEY_PERMISSIONS } from "./permissions.ts";

export interface ApiKeyRouteOptions {
  rateLimit?: number;
}

export const CreateKeySchema = z.object({
  name: z.string().min(1).max(100),
  scopes: z.array(z.string()).refine(isAllowedScopeSet, 'Scopes must be ["*"] or ["read"]').default(["*"]),
  expiresDays: z.number().int().positive().max(MAX_KEY_EXPIRES_DAYS).optional(),
  role: z.enum(["member", "admin"]).default("member"),
});

/**
 * Key management is for people only: an API key can never list, create or revoke keys (403 `API_KEY_FORBIDDEN`), and
 * the caller must hold `permission` (owner or admin by default, story 3.4), read from the verified `ctx`. Returns the
 * refusal, or the ctx.
 */
async function keyManager(
  c: Context<ApiKeyEnv>,
  permission: keyof typeof API_KEY_PERMISSIONS.permissions,
): Promise<{ ctx: RequestContext } | { failure: Response }> {
  // The sdk's refusal is answered here in this brick's error shape.
  if (refuseApiKeyCaller(c)) return { failure: apiError(c, 403, "API_KEY_FORBIDDEN", "API keys cannot call this route") };
  const ctx = c.get("ctx");
  if (!ctx) return { failure: apiError(c, 400, "MISSING_WORKSPACE_CONTEXT", "Missing workspace context") };
  const denied = await requirePermission(c, API_KEY_PERMISSIONS, permission);
  if (denied) return { failure: denied };
  return { ctx };
}

export function createApiKeyRoutes(_options: ApiKeyRouteOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();

  // List keys in workspace (masked)
  app.get("/api-keys", async (c) => {
    const manager = await keyManager(c, "api_keys.read");
    if ("failure" in manager) return manager.failure;

    const service = new ApiKeyService(c.env.DB);
    const keys = await service.listKeys(manager.ctx.workspaceId);
    return c.json({ keys }, 200);
  });

  // Create key. The raw key is in this response only. With an `Idempotency-Key` header the key is created once per
  // header value in the workspace: a retry answers 200 with the stored key and `rawKey: null` (story 3.2).
  app.post("/api-keys", async (c) => {
    const manager = await keyManager(c, "api_keys.create");
    if ("failure" in manager) return manager.failure;

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return apiError(c, 400, "INVALID_JSON", "Invalid JSON body");
    }

    const parsed = CreateKeySchema.safeParse(body);
    if (!parsed.success) {
      return apiError(c, 400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(", "));
    }
    const idempotencyKey = c.req.header("Idempotency-Key");

    const service = new ApiKeyService(c.env.DB);
    const result = await service.createKey(manager.ctx.workspaceId, {
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      ...(parsed.data.expiresDays !== undefined ? { expiresDays: parsed.data.expiresDays } : {}),
      role: parsed.data.role,
      creator: { userId: manager.ctx.userId, role: manager.ctx.role },
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    });

    if (!result.ok) {
      return apiError(c, result.code as 400 | 403 | 409 | 500, result.errorCode, result.error);
    }
    if (result.replayed) {
      return c.json(
        {
          rawKey: null,
          key: result.key,
          replayed: true,
          warning: "This key was already created by an earlier request with this Idempotency-Key; its secret was shown only then.",
        },
        200,
      );
    }

    return c.json(
      {
        rawKey: result.rawKey,
        key: result.key,
        warning: "This secret key will not be shown again. Please store it safely.",
      },
      201,
    );
  });

  // Revoke key
  app.delete("/api-keys/:id", async (c) => {
    const manager = await keyManager(c, "api_keys.revoke");
    if ("failure" in manager) return manager.failure;

    const service = new ApiKeyService(c.env.DB);
    const revoked = await service.revokeKey(manager.ctx.workspaceId, c.req.param("id"));

    if (!revoked) return apiError(c, 404, "NOT_FOUND", "API key not found");
    return c.json({ success: true }, 200);
  });

  return app;
}
