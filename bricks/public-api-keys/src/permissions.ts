import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 3.4: the permissions this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). The default roles are what the routes allowed before: owners and admins.
 * Creating a key also needs the creator to be an owner or admin (a key never acts above its creator's role), whatever a
 * permission resolver says.
 */
export const API_KEY_PERMISSIONS = {
  brick: "public-api-keys",
  permissions: {
    "api_keys.read": { description: "List the workspace API keys (masked)", defaultRoles: ["owner", "admin"] },
    "api_keys.create": { description: "Create an API key", defaultRoles: ["owner", "admin"] },
    "api_keys.revoke": { description: "Revoke an API key", defaultRoles: ["owner", "admin"] },
  },
} as const satisfies PermissionTable;
