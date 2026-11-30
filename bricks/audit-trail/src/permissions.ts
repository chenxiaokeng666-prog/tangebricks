import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before: every member.
 * Story 3.9: `audit_events.read` (every actor's events: GET /audit/events without `actor=self`, and the CSV export).
 * A caller's own events (`actor=self`) need no permission beyond the verified workspace context.
 */
export const AUDIT_PERMISSIONS = {
  brick: "audit-trail",
  permissions: {
    "audit_events.record": { description: "Record an audit event in the workspace as the caller", defaultRoles: ["owner", "admin", "member"] },
    "audit_events.read": { description: "Read every actor's audit events in the workspace", defaultRoles: ["owner", "admin", "member"] },
  },
} as const satisfies PermissionTable;
