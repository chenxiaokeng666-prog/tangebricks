import { getActiveOrg, useStudioStore } from "../store.ts";
import type { StudioOrgRole } from "../types.ts";

// AD-13: role gating has one helper. `can(action, role)` answers whether the active org role may do something Studio
// offers, and why not when it may not. The role comes from the server (the session's org membership, AD-S12), and the
// server stays the authority: this only decides what the UI offers, so a control is never enabled for a call the
// server would refuse. Every control that changes state asks here, and every sheet or dialog that changes state asks
// again where it opens.

/** What Studio lets a person do today. The list is closed: a new action is added here, with its row in the matrix. */
export const STUDIO_ACTIONS = [
  "edit_blueprint",
  "review_proposals",
  "approve_requests",
  "run_tests",
  "edit_records",
  "deploy",
  "rollback",
  "manage_secrets",
  "manage_connections",
  "create_project",
  "import_api",
  "manage_retention",
  "move_sandbox_to_byoc",
  "manage_members",
] as const;

export type StudioAction = (typeof STUDIO_ACTIONS)[number];

export const STUDIO_ROLES: readonly StudioOrgRole[] = ["owner", "admin", "builder", "viewer"];

/**
 * The matrix: which roles may do each action. It mirrors studio-api's checks: changing a project needs owner, admin or
 * builder (`canMutateProject`), and managing the organization's members needs owner or admin (`canManageOrg`).
 */
export const PERMISSIONS: Record<StudioAction, readonly StudioOrgRole[]> = {
  edit_blueprint: ["owner", "admin", "builder"],
  review_proposals: ["owner", "admin", "builder"],
  approve_requests: ["owner", "admin", "builder"],
  run_tests: ["owner", "admin", "builder"],
  edit_records: ["owner", "admin", "builder"],
  deploy: ["owner", "admin", "builder"],
  rollback: ["owner", "admin", "builder"],
  manage_secrets: ["owner", "admin", "builder"],
  manage_connections: ["owner", "admin", "builder"],
  create_project: ["owner", "admin", "builder"],
  import_api: ["owner", "admin", "builder"],
  manage_retention: ["owner", "admin", "builder"],
  move_sandbox_to_byoc: ["owner", "admin", "builder"],
  manage_members: ["owner", "admin"],
};

/** What each action is, as the end of "Viewers can't …". */
const ACTION_PHRASE: Record<StudioAction, string> = {
  edit_blueprint: "change this project",
  review_proposals: "accept or reject suggested changes",
  approve_requests: "approve or reject approval requests",
  run_tests: "run tests",
  edit_records: "edit records",
  deploy: "deploy",
  rollback: "roll back a deploy",
  manage_secrets: "change secrets",
  manage_connections: "change connections",
  create_project: "create projects",
  import_api: "import APIs",
  manage_retention: "change data retention",
  move_sandbox_to_byoc: "move the sandbox",
  manage_members: "manage members",
};

const ROLE_PLURAL: Record<StudioOrgRole, string> = { owner: "Owners", admin: "Admins", builder: "Builders", viewer: "Viewers" };

export const ROLE_NOT_LOADED = "Your role in this organization hasn't loaded yet.";

export interface Permission {
  allowed: boolean;
  /** Why not, in a plain sentence naming the role; null when allowed. */
  reason: string | null;
}

const ALLOWED: Permission = { allowed: true, reason: null };

function orList(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

function isRole(role: unknown): role is StudioOrgRole {
  return typeof role === "string" && (STUDIO_ROLES as readonly string[]).includes(role);
}

/** May `role` do `action`? An unknown or absent role may do nothing until it loads. */
export function can(action: StudioAction, role: StudioOrgRole | null | undefined): Permission {
  if (!isRole(role)) return { allowed: false, reason: ROLE_NOT_LOADED };
  const roles = PERMISSIONS[action];
  if (roles.includes(role)) return ALLOWED;
  return { allowed: false, reason: `${ROLE_PLURAL[role]} can't ${ACTION_PHRASE[action]}. Ask an ${orList([...roles])}.` };
}

/** The active org's role as the server gave it, or null while no org has loaded. */
export function activeRoleOf(state: Parameters<typeof getActiveOrg>[0]): StudioOrgRole | null {
  return getActiveOrg(state)?.role ?? null;
}

/** `can(action)` for the active org's role, re-rendering when the role changes. */
export function useCan(action: StudioAction): Permission {
  const role = useStudioStore((s) => activeRoleOf(s));
  return can(action, role);
}
