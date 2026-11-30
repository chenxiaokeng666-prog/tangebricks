import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before: owners and admins
 * (a member could otherwise block the owner's own IP).
 */
export const ARMOR_PERMISSIONS = {
  brick: "edge-traffic-armor",
  permissions: {
    "ip_rules.write": { description: "Add or remove an IP rule of the workspace", defaultRoles: ["owner", "admin"] },
  },
} as const satisfies PermissionTable;
