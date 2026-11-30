import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). One set for every declared entity. The default roles are what the routes
 * allowed before: every member.
 */
export const ENTITY_PERMISSIONS = {
  brick: "dynamic-entities",
  permissions: {
    "entities.create": { description: "Create a record of any declared entity", defaultRoles: ["owner", "admin", "member"] },
    "entities.update": { description: "Update a record of any declared entity", defaultRoles: ["owner", "admin", "member"] },
    "entities.delete": { description: "Delete a record of any declared entity", defaultRoles: ["owner", "admin", "member"] },
  },
} as const satisfies PermissionTable;
