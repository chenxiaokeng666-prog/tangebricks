import type { BlueprintState, CatalogBrickManifest, CatalogIntegrationManifest, CatalogNodeDefinition } from "../../types.ts";
import { brickSecretNames } from "../../types.ts";

// Story 11.10: where a new secret can be bound as it is saved (the legacy Connections form's `availableBindOptions`, as a
// pure function): each secret an enabled brick declares, and each HTTP or webhook step's credential.

export type StudioIntegrationsCatalog = Record<string, { manifest: CatalogIntegrationManifest; nodes?: CatalogNodeDefinition[] }>;

export interface BindOption {
  /** `brick:<id>:<secret>` or `node:<id>:<secret>`. */
  value: string;
  label: string;
  targetKind: "brick" | "node";
  targetId: string;
  secretName: string;
  /** The app or brick a secret bound here belongs to. */
  appOrBrick: string;
}

function takesCredential(type: string): boolean {
  return type === "core.http_request" || type === "core.webhook" || type.includes("http") || type.includes("webhook");
}

export function bindOptions(
  state: Pick<BlueprintState, "bricks" | "workflows"> | null | undefined,
  catalog: Record<string, CatalogBrickManifest>,
): BindOption[] {
  if (!state) return [];
  const options: BindOption[] = [];
  for (const brick of state.bricks) {
    for (const secretName of brickSecretNames(catalog[brick.id])) {
      options.push({
        value: `brick:${brick.id}:${secretName}`,
        label: `Brick ${brick.id}: ${secretName}`,
        targetKind: "brick",
        targetId: brick.id,
        secretName,
        appOrBrick: brick.id,
      });
    }
  }
  for (const workflow of state.workflows) {
    for (const node of workflow.nodes) {
      if (!takesCredential(node.type)) continue;
      const secretName = node.type === "core.webhook" ? "WEBHOOK_SIGNING_SECRET" : "AUTHORIZATION_BEARER";
      options.push({
        value: `node:${node.id}:${secretName}`,
        label: `Step ${node.label ?? node.id} in ${workflow.name}: ${secretName}`,
        targetKind: "node",
        targetId: node.id,
        secretName,
        appOrBrick: node.type,
      });
    }
  }
  return options;
}

/** The catalog's apps that sign in with OAuth, by id, in name order. */
export function oauthApps(integrations: StudioIntegrationsCatalog): string[] {
  return Object.keys(integrations)
    .filter((app) => integrations[app]?.manifest.auth?.type === "oauth2")
    .sort((a, b) => a.localeCompare(b));
}
