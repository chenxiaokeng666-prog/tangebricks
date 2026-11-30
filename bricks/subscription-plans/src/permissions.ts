import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before.
 */
export const PLAN_PERMISSIONS = {
  brick: "subscription-plans",
  permissions: {
    "subscriptions.change": { description: "Switch the workspace to another plan", defaultRoles: ["owner", "admin"] },
    "subscriptions.cancel": { description: "Cancel the workspace subscription", defaultRoles: ["owner", "admin"] },
  },
} as const satisfies PermissionTable;
