import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before. Marking read and
 * deleting act on the caller's own notifications only, so they check ownership instead (manifest `permissionExempt`).
 */
export const NOTIFICATION_PERMISSIONS = {
  brick: "in-app-notifications",
  permissions: {
    "notifications.send": { description: "Send a notification to a member of the workspace", defaultRoles: ["owner", "admin"] },
  },
} as const satisfies PermissionTable;
