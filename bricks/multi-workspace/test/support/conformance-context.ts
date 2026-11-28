import type { MiddlewareHandler } from "hono";

/** The user every conformance request acts as, unless `x-test-user` names another. */
export const CONFORMANCE_USER = "usr_conf_shared";

/**
 * STUB IDENTITY AND WORKSPACE CONTEXT, for the conformance kit only. Stands in for the identity middleware and
 * `workspaceMiddleware` of an assembled app: it reads the `x-workspace-id` header only (never a `workspaceId` query or
 * body field), and sets `user`, a frozen `ctx` and the older `workspace` variable. Like `stubWorkspaceContext` it trusts
 * the header without a membership check, which a real project must never do. It writes nothing: a brick whose routes
 * read multi-workspace's `mw_members` gets those tables from the kit's migrations and its memberships from the test's
 * own seed. Nothing in bricks/*\/src imports this file.
 *
 * The same user (`usr_conf_shared`) acts in every workspace unless `x-test-user` names another. So a kit probe from
 * workspace B is made by a user who also belongs to workspace A: a route that bound only the user, and not the verified
 * workspace, would let it reach A's rows, and the kit would see that. `x-test-role` sets the role (default `owner`, the
 * strongest caller).
 */
export function conformanceContext(): MiddlewareHandler {
  return async (c, next) => {
    const workspaceId = c.req.header("x-workspace-id");
    if (workspaceId) {
      const userId = c.req.header("x-test-user") ?? CONFORMANCE_USER;
      const role = c.req.header("x-test-role") ?? "owner";
      if (!c.get("user")) c.set("user", { id: userId, uid: userId, email: `${userId}@conformance.test` });
      c.set("workspace", { id: workspaceId, role, suspended: false });
      c.set("ctx", Object.freeze({ userId, workspaceId, role }));
    }
    return await next();
  };
}
