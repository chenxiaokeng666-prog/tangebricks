// Story 3.4: one permission check for every mutating route of a brick.
//
// A brick declares its permissions twice, kept equal by the route-permission gate (scripts/lint-route-permissions.ts):
// in its manifest (`permissions: [{ id, description, defaultRoles, delegable? }]`, which the catalog lists) and in code,
// as a `PermissionTable` (`{ brick, permissions }`) its routes pass to `requirePermission`. The default roles reproduce
// what each route allowed before permissions existed, so an app without a permission resolver behaves exactly as before.
//
// A permission is named by its brick: `<brickId>/<resource>.<action>` (`qualifiedPermissionId`). A grant for one
// brick's permission never covers another brick's, nor a builder's own `resource:action` check.
//
// A permission resolver (a capability; rbac-policy provides one) may be set on the request under
// `PERMISSION_RESOLVER_VAR`. When it is, it decides; when it is not, the declared `defaultRoles` decide. A resolver that
// throws refuses the request (503 PERMISSION_CHECK_FAILED), it never allows. A permission that is not delegable (one
// whose default is the owner only, or one declared `delegable: false`) is decided by the default roles alone, whatever
// a resolver says.
//
// The check reads the verified request context only (`ctx`, set by the workspace middleware, or one the route built
// from a membership row it read itself), never anything the caller sent. Run it before reading the body, so a caller
// without the permission gets 403 and not 400.
import type { MiddlewareHandler } from "hono";
import { authUserId } from "./authorise.ts";
import { PERMISSION_RESOLVER_VAR } from "./request-context.ts";
import type { RequestContext } from "./request-context.ts";

/** The workspace roles every app has. `defaultRoles` is one of the three role sets below. */
export const BUILT_IN_ROLES: readonly string[] = Object.freeze(["owner", "admin", "member"]);

/** The role sets a permission may name as its default: owner only, owner and admin, or every member. */
export const DEFAULT_ROLE_SETS: ReadonlyArray<readonly string[]> = Object.freeze([
  Object.freeze(["owner"]),
  Object.freeze(["owner", "admin"]),
  Object.freeze(["owner", "admin", "member"]),
]);

/**
 * A permission id within its brick: `<resource>.<action>`, each part a lower-case name of 1 to 32 characters (letters,
 * digits, `_`, `-`).
 */
export const PERMISSION_ID = /^[a-z][a-z0-9_-]{0,31}\.[a-z][a-z0-9_-]{0,31}$/;

/** One permission as a brick declares it. */
export interface PermissionDefinition {
  readonly description: string;
  /** The built-in roles allowed without a resolver (and by a resolver, before any grant). */
  readonly defaultRoles: readonly string[];
  /** `false`: no grant ever extends it beyond `defaultRoles`. An owner-only permission is never delegable either. */
  readonly delegable?: false;
}

/** A brick's permissions by id, with the brick's id. Declared as plain data, so tools can read it without running it. */
export interface PermissionTable {
  readonly brick: string;
  readonly permissions: Readonly<Record<string, PermissionDefinition>>;
}

/** What a permission resolver is asked. */
export interface PermissionQuery {
  /** The verified context of the caller. */
  readonly ctx: RequestContext;
  /** The id of the brick that declared the permission. */
  readonly brick: string;
  /** The permission id within the brick, `<resource>.<action>`. */
  readonly permission: string;
  /** `<brick>/<resource>.<action>`: the name a grant must carry, exactly. */
  readonly qualified: string;
  readonly resource: string;
  readonly action: string;
  /** The declared default roles of the permission. */
  readonly defaultRoles: readonly string[];
  /** Whether a grant may extend the permission beyond its default roles (see `isDelegable`). */
  readonly delegable: boolean;
}

/**
 * Decides one permission for one caller. Set on the request under `PERMISSION_RESOLVER_VAR` by the brick that provides
 * the `permission-resolver` capability. Throwing (or rejecting) refuses the request with 503.
 */
export type PermissionResolver = (query: PermissionQuery) => boolean | Promise<boolean>;

/** The two parts of a permission id, or undefined when it is not a valid id. */
export function parsePermissionId(id: string): { resource: string; action: string } | undefined {
  if (!PERMISSION_ID.test(id)) return undefined;
  const dot = id.indexOf(".");
  return { resource: id.slice(0, dot), action: id.slice(dot + 1) };
}

/** `<brick>/<resource>.<action>`: the name of one brick's permission across the whole app. */
export function qualifiedPermissionId(brick: string, permission: string): string {
  return `${brick}/${permission}`;
}

/** Whether `roles` is one of the allowed default role sets (in any order, without repeats). */
export function isDefaultRoleSet(roles: readonly string[]): boolean {
  if (new Set(roles).size !== roles.length) return false;
  return DEFAULT_ROLE_SETS.some((set) => set.length === roles.length && set.every((r) => roles.includes(r)));
}

/** Whether a grant may extend a permission: not when its default is the owner only, nor when declared `delegable: false`. */
export function isDelegable(definition: { defaultRoles: readonly string[]; delegable?: boolean | undefined }): boolean {
  if (definition.delegable === false) return false;
  return !(definition.defaultRoles.length === 1 && definition.defaultRoles[0] === "owner");
}

/** Whether the built-in role `role` is allowed by the declared defaults. */
export function allowedByDefault(definition: PermissionDefinition, role: string): boolean {
  return definition.defaultRoles.includes(role);
}

/** The resolver set on this request, if any. */
export function permissionResolverOf(c: unknown): PermissionResolver | undefined {
  const get = (c as { get?: (key: string) => unknown } | undefined)?.get;
  if (typeof get !== "function") return undefined;
  const value = get.call(c, PERMISSION_RESOLVER_VAR);
  return typeof value === "function" ? (value as PermissionResolver) : undefined;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=UTF-8" } });

export interface RequirePermissionOptions {
  /**
   * The verified context to decide from, for a route that is not behind the workspace middleware and read the caller's
   * membership itself (multi-workspace). Defaults to the request's `ctx`.
   */
  ctx?: RequestContext;
}

/**
 * Checks that the caller holds `permission` (declared in `table`). Returns the refusal to send, or undefined when the
 * caller may proceed:
 * - 401 `UNAUTHORIZED` when nobody is signed in and there is no verified context;
 * - 403 `FORBIDDEN_PERMISSION` when there is no verified context, or the caller does not hold the permission;
 * - 503 `PERMISSION_CHECK_FAILED` when the resolver throws (never allowed).
 * Refusals have the shape `{ error: { code, message }, permission }`, `permission` being the qualified id.
 */
export async function requirePermission<T extends PermissionTable>(
  c: unknown,
  table: T,
  permission: keyof T["permissions"] & string,
  options: RequirePermissionOptions = {},
): Promise<Response | undefined> {
  const definition = table.permissions[permission];
  const parts = parsePermissionId(permission);
  const qualified = qualifiedPermissionId(table.brick, permission);
  // A route naming an undeclared or malformed permission is a programming error: refuse rather than guess.
  if (!definition || !parts) {
    return json(500, { error: { code: "PERMISSION_UNDECLARED", message: "This route's permission is not declared" }, permission: qualified });
  }
  const forbidden = () => json(403, { error: { code: "FORBIDDEN_PERMISSION", message: `Permission ${qualified} required` }, permission: qualified });

  const getter = (c as { get?: (key: string) => unknown } | undefined)?.get;
  const read = (key: string): unknown => (typeof getter === "function" ? getter.call(c, key) : undefined);
  const ctx = options.ctx ?? (read("ctx") as RequestContext | undefined);
  if (!ctx) {
    if (!authUserId(read("user"))) return json(401, { error: { code: "UNAUTHORIZED", message: "Unauthorized" } });
    return forbidden();
  }

  if (allowedByDefault(definition, ctx.role)) return undefined;
  const delegable = isDelegable(definition);
  const resolver = permissionResolverOf(c);
  // Not delegable, or no resolver: the default roles alone decide, and they did not allow.
  if (!delegable || !resolver) return forbidden();
  let allowed: boolean;
  try {
    allowed =
      (await resolver({
        ctx,
        brick: table.brick,
        permission,
        qualified,
        resource: parts.resource,
        action: parts.action,
        defaultRoles: definition.defaultRoles,
        delegable,
      })) === true;
  } catch (error) {
    console.error(`requirePermission: the permission resolver failed for ${qualified}`, error);
    return json(503, { error: { code: "PERMISSION_CHECK_FAILED", message: "The permission check failed" }, permission: qualified });
  }
  return allowed ? undefined : forbidden();
}

/** `requirePermission` as Hono middleware: answers the refusal, or calls `next()`. */
export function requirePermissionMiddleware<T extends PermissionTable>(table: T, permission: keyof T["permissions"] & string): MiddlewareHandler {
  return async (c, next) => {
    const refused = await requirePermission(c, table, permission);
    if (refused) return refused;
    await next();
  };
}
