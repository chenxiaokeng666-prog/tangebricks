import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { StudioApiError, fetchProjectEnvironments } from "../api.ts";
import type { ProjectDeployEnvironmentRecord } from "../api.ts";

// Story 8.8 (AD-7): a project's deploy environments (preview and production: the revision each one runs) as server
// state, cached once per project under `['p', projectId, 'environments']`. Overview reads it for the revision rail and
// for "changes not live". No polling: a finished deploy's WebSocket frame and a reconnect invalidate it
// (`invalidateEnvironmentsOnFrame`, called from useLiveProjectSync). The legacy shell still loads environments for the
// top bar on its own until its deploy controls move to the Deploys page (epic 11).

/** `['p', projectId, 'environments']`. */
export function environmentsKey(projectId: string) {
  return ["p", projectId, "environments"] as const;
}

/** Loads the environments; a failure without a code becomes REQUEST_FAILED, so the copy module words it (AD-10). */
async function loadEnvironments(projectId: string, orgId: string | undefined): Promise<ProjectDeployEnvironmentRecord[]> {
  try {
    const res = await fetchProjectEnvironments(projectId, orgId);
    return res.environments ?? [];
  } catch (error) {
    if (error instanceof StudioApiError) throw error;
    throw new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : "Failed to load the environments");
  }
}

/** The project's preview and production environments, as the server lists them. */
export function useEnvironments(projectId: string | null, orgId?: string | null) {
  return useQuery({
    queryKey: environmentsKey(projectId ?? ""),
    queryFn: () => loadEnvironments(projectId ?? "", orgId ?? undefined),
    enabled: Boolean(projectId),
  });
}

/**
 * Deploy frames that end a deploy (or start one), and frames with no event at all: a deploy's progress steps change no
 * environment, so they refresh nothing.
 */
export function isDeployOutcomeFrame(frame: { type?: unknown; event?: unknown }): boolean {
  if (frame.type !== "deploy") return false;
  return frame.event !== "step" && frame.event !== "step_started";
}

/**
 * The project WebSocket's frame handler calls this with each frame (useLiveProjectSync). A deploy that finished, failed
 * or started refreshes the environments; a reconnect (`connected`) refreshes them once, joining a load in flight.
 */
export function invalidateEnvironmentsOnFrame(client: QueryClient | null | undefined, projectId: string, frame: unknown): void {
  if (!client || !projectId || typeof frame !== "object" || frame === null) return;
  const typed = frame as { type?: unknown; event?: unknown };
  if (isDeployOutcomeFrame(typed)) {
    void client.invalidateQueries({ queryKey: environmentsKey(projectId) });
  } else if (typed.type === "connected" && client.getQueryData(environmentsKey(projectId)) !== undefined) {
    void client.invalidateQueries({ queryKey: environmentsKey(projectId) }, { cancelRefetch: false });
  }
}
