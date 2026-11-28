export {
  MAGIC_LINK_TTL_SECONDS,
  RESET_PASSWORD_TOKEN_TTL_SECONDS,
  emailLinkOrigin,
  createBetterAuth,
  normalizeAuthHeaders,
  resolveAuthSession,
} from "./auth.ts";
export type { AuthEmailOptions, AuthEnv, AuthSession, AuthUser } from "./auth.ts";
export { requireAuth, sessionMiddleware } from "./middleware.ts";
export type { AuthAppEnv } from "./middleware.ts";
export { createAuthRoutes } from "./routes.ts";
export type { AuthRoutesOptions } from "./routes.ts";
