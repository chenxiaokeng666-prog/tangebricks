import type { PermissionTable } from "@tangebricks/sdk";

/**
 * Story 4.10: the permission this brick's routes check, as declared in brick.manifest.json `permissions` (the
 * route-permission gate keeps the two equal). Every route needs it, reads included: the endpoint list carries each
 * endpoint's signing secret, and a receiver registered by anyone gets every event of the workspace.
 */
export const OUTBOUND_WEBHOOK_PERMISSIONS = {
  brick: "outbound-webhooks",
  permissions: {
    "webhooks.manage": {
      description: "List, add and remove the workspace's webhook endpoints (with their signing secrets), send events and replay deliveries",
      defaultRoles: ["owner", "admin"],
    },
  },
} as const satisfies PermissionTable;
