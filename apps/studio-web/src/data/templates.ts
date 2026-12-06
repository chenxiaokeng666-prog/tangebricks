import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { applyTemplate, fetchProjectRevisions, fetchStarterTemplates } from "../api.ts";
import type { ApplyTemplateResult, StarterTemplate } from "../api.ts";
import { useStudioStore } from "../store.ts";
import { PRESET_BLUEPRINTS } from "../types.ts";
import type { BlueprintState, ReadinessResult } from "../types.ts";
import { refreshAfterOwnRevision } from "./timeline.ts";

// Story 8.9 (AD-7): the starter templates as server state, and applying one to a project. The cards' data (names, the
// one-line summary, the bricks each one turns on) comes only from `GET /api/templates`. Applying goes through the
// existing import endpoint, as the old Overview's preset buttons did: the server makes exactly one revision, which
// Undo reverts through the revert endpoint (src/data/revisions.ts).

/** `['templates']`: the same for every project, and fixed while Studio runs. */
const templatesKey = ["templates"] as const;

/** The starter templates, loaded once. */
export function useTemplates() {
  return useQuery({ queryKey: templatesKey, queryFn: fetchStarterTemplates, staleTime: Number.POSITIVE_INFINITY });
}

/**
 * The blueprint a template's import sends: the one the old preset buttons sent (`PRESET_BLUEPRINTS` in src/types.ts,
 * built from the same preset files as the server's templates), or the server's own blueprint for a template Studio
 * has no preset for. Null when neither exists, so the card can't apply it.
 */
export function templateBlueprint(template: Pick<StarterTemplate, "id" | "blueprint">): BlueprintState | null {
  return PRESET_BLUEPRINTS[template.id] ?? template.blueprint ?? null;
}

/**
 * After this tab made a revision (a template applied, or undone): the store takes the server's state at once, with the
 * revisions list that holds the new one, so the project WebSocket's frame for it changes nothing (as the old preset
 * buttons did). A newer revision already in the store wins, and when the list can't load, the frame brings the change
 * as it brings anyone's. The caller refreshes the timeline (`refreshAfterOwnRevision`, which the revert hook does).
 */
export async function takeOwnRevision(projectId: string, result: { revision: number; state: BlueprintState; readiness?: ReadinessResult }): Promise<void> {
  const revisions = await fetchProjectRevisions(projectId);
  const store = useStudioStore.getState();
  if (store.activeProjectId !== projectId || store.currentRevision > result.revision) return;
  // Without the new revision in the list, the frame would apply the same ops again on top: leave it to the frame.
  if (!revisions.some((r) => r.revision === result.revision)) return;
  store.setProjectData({
    project: projectId,
    revision: result.revision,
    state: result.state,
    ...(result.readiness ? { readiness: result.readiness } : {}),
    revisions,
  });
}

/** Applies a starter template to the project: one new revision. */
export function useApplyTemplate(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["p", projectId, "templates", "apply"],
    mutationFn: async (template: StarterTemplate): Promise<ApplyTemplateResult> => {
      const blueprint = templateBlueprint(template);
      if (!blueprint) throw new Error(`Studio has no blueprint for the template ${template.name}.`);
      return applyTemplate(projectId, blueprint, template.id);
    },
    // One timeline refresh for the new revision, however its frame and this answer interleave; then the store.
    onSuccess: (result) => {
      refreshAfterOwnRevision(client, projectId, result.revision);
      return takeOwnRevision(projectId, result);
    },
  });
}
