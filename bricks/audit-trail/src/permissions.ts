import type { PermissionTable } from "@poc/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before: every member.
 */
export const AUDIT_PERMISSIONS = {
  brick: "audit-trail",
  permissions: {
    "audit_events.record": { description: "Record an audit event in the workspace as the caller", defaultRoles: ["owner", "admin", "member"] },
  },
} as const satisfies PermissionTable;
