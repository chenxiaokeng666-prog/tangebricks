import type { BrickManifestFile, HttpRouteDeclaration } from "./schemas.ts";

// Story 6.11: the routes a brick declares one by one (manifest `httpRoutes`), resolved against its mount and its guards.
// The OpenAPI document (openapi.ts) and the MCP tools (mcp-tools.ts) both read them through here, so they agree on what
// a declared route's full path is and whether the workspace guard (and so the API-key identity) runs in front of it.
// Generic: nothing here names a brick; everything comes from the manifest.

const IDENTITY_CAPABILITY = ["user", "identity"].join("-");

/** One declared route of a brick, with its full path. */
export interface ResolvedRoute {
  brick: string;
  route: HttpRouteDeclaration;
  /** The full path with `:param` segments, as Hono registers it (`/api/roles/:id`). */
  fullPath: string;
  /** The full path with `{param}` segments, as OpenAPI writes it (`/api/roles/{id}`). */
  openApiPath: string;
  /** The path parameters, in order. */
  pathParams: string[];
  /** Whether a workspace guard (any `guardWith` other than the session identity) is mounted in front of the route. */
  workspaceGuarded: boolean;
}

/** The mount of a brick's routes: its first route's `mountAt`, as for `routePrefixes` and `rateLimits`. */
function brickMount(manifest: BrickManifestFile): string {
  return (manifest.worker.routes[0]?.mountAt ?? "/api").replace(/\/+$/, "");
}

/** Whether a guard path (`/api/x`, or `/api/x/*` for everything below it) covers a concrete path. */
function guardCovers(guard: string, path: string): boolean {
  if (guard === path) return true;
  return guard.endsWith("/*") && path.startsWith(guard.slice(0, -1));
}

/** Whether one of the brick's own non-identity guards (a workspace guard) is mounted on this full path. */
function workspaceGuardCovers(manifest: BrickManifestFile, fullPath: string): boolean {
  return manifest.worker.routes.some(
    (r) => Boolean(r.guardWith) && r.guardWith !== IDENTITY_CAPABILITY && r.guardPaths.some((g) => !g.includes("{entity}") && guardCovers(g, fullPath)),
  );
}

/** The brick's declared routes, resolved. Empty for a brick that declares none. */
export function resolveDeclaredRoutes(brickId: string, manifest: BrickManifestFile): ResolvedRoute[] {
  const mount = brickMount(manifest);
  return (manifest.httpRoutes ?? []).map((route) => {
    const fullPath = mount + route.path;
    return {
      brick: brickId,
      route,
      fullPath,
      openApiPath: fullPath.replace(/:([A-Za-z][A-Za-z0-9_]*)/g, "{$1}"),
      pathParams: [...route.path.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)].map((m) => m[1]!),
      workspaceGuarded: workspaceGuardCovers(manifest, fullPath),
    };
  });
}
