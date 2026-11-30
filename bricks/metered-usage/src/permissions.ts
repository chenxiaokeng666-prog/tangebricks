import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before.
 */
export const METERING_PERMISSIONS = {
  brick: "metered-usage",
  permissions: {
    "usage.record": { description: "Record a usage event for the workspace", defaultRoles: ["owner", "admin", "member"] },
  },
} as const satisfies PermissionTable;
