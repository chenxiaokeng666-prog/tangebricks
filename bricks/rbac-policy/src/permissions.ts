import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before: the workspace owner.
 */
export const RBAC_PERMISSIONS = {
  brick: "rbac-policy",
  permissions: {
    "roles.read": { description: "List the workspace custom roles", defaultRoles: ["owner"] },
    "roles.write": { description: "Create a custom role", defaultRoles: ["owner"] },
    "roles.assign": { description: "Assign a custom role to a member, or revoke it", defaultRoles: ["owner"] },
  },
} as const satisfies PermissionTable;
