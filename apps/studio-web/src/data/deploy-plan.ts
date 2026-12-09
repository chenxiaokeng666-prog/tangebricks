import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DeployPlanError, StudioApiError, executeEnvironmentDeploy, fetchEnvironmentDeployPlan, promoteEnvironmentDeployment } from "../api.ts";
import type { DeployExecutionResponse, DeployPlanPayload } from "../api.ts";
import { ENVIRONMENTS_UPDATED_EVENT } from "./environments.ts";

// Story 11.3 (AD-7; EXPERIENCE.md Deploys, deploy plan sheet): an environment's deploy plan as server state, `POST
// /api/projects/:project/environments/:env/plan` (a read: a plain plan stores nothing), under `['p', projectId,
// 'deploy-plan', envName]`. The sheet loads it each time it opens and after a fix (a secret added, the sign-in
// switched), never on a timer. The deploy is a mutation: Preview deploys, Production promotes (the legacy plan's
// behaviour: it reuses Preview's build when it can). A refused deploy comes back as the server's answer, not thrown, so
// the sheet can show the plan it carried and hand an unacknowledged upgrade to the full plan.

export type PlanEnvironment = "preview" | "production";

/** `['p', projectId, 'deploy-plan', envName]`; without an environment, the prefix both share. */
export function deployPlanKey(projectId: string, envName?: PlanEnvironment) {
  return envName === undefined ? (["p", projectId, "deploy-plan"] as const) : (["p", projectId, "deploy-plan", envName] as const);
}

/** A plan refusal keeps its code (and an upgrade refusal its details); one without a code becomes REQUEST_FAILED (AD-10). */
async function loadPlan(projectId: string, envName: PlanEnvironment, orgId: string | undefined): Promise<DeployPlanPayload> {
  let plan: DeployPlanPayload;
  try {
    plan = await fetchEnvironmentDeployPlan(projectId, envName, orgId ? { orgId } : {});
  } catch (error) {
    if (error instanceof DeployPlanError && error.code) throw error;
    if (error instanceof StudioApiError) throw error;
    throw new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : "Failed to load the deploy plan");
  }
  // An answer that isn't a plan (an older or a broken server) is an error, never a plan with parts missing.
  if (!plan || typeof plan !== "object" || !plan.worker || !plan.d1 || !Array.isArray(plan.blockers) || !Array.isArray(plan.secrets)) {
    throw new StudioApiError(0, "REQUEST_FAILED", "The deploy plan answer was incomplete");
  }
  return plan;
}

/** The plan of `envName`, loaded fresh whenever a sheet mounts it. */
export function useDeployPlan(projectId: string | null, envName: PlanEnvironment, options: { orgId?: string | null; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: deployPlanKey(projectId ?? "", envName),
    queryFn: () => loadPlan(projectId ?? "", envName, options.orgId ?? undefined),
    enabled: Boolean(projectId) && options.enabled !== false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/**
 * `['p', projectId, 'deploy', envName]`: the deploy (or promote) of one environment in this tab. A sheet closed while it
 * runs leaves it running; a sheet opened again finds it here, shows its progress and starts no second one.
 */
function deployMutationKey(projectId: string, envName: PlanEnvironment) {
  return ["p", projectId, "deploy", envName] as const;
}

/** Whether a deploy of `envName` started in this tab is still running (from this sheet or one closed since). */
export function useDeployInFlight(projectId: string | null, envName: PlanEnvironment): boolean {
  return useIsMutating({ mutationKey: deployMutationKey(projectId ?? "", envName) }) > 0;
}

/**
 * Deploys (Preview) or promotes (Production) `envName`. On success the deploy-state hooks load again, through the shell's
 * event; that runs even when the sheet that started it has closed.
 */
export function useDeployEnvironment(projectId: string | null, envName: PlanEnvironment, orgId?: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: deployMutationKey(projectId ?? "", envName),
    mutationFn: async (): Promise<DeployExecutionResponse> => {
      const body = orgId ? { orgId } : {};
      try {
        return envName === "production"
          ? await promoteEnvironmentDeployment(projectId ?? "", envName, body)
          : await executeEnvironmentDeploy(projectId ?? "", envName, body);
      } catch (error) {
        if (error instanceof StudioApiError) throw error;
        throw new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : "The deploy request didn't reach Studio");
      }
    },
    onSuccess: (result) => {
      if (!result.ok) return;
      window.dispatchEvent(new CustomEvent(ENVIRONMENTS_UPDATED_EVENT));
      if (projectId) void client.invalidateQueries({ queryKey: deployPlanKey(projectId) });
    },
  });
}
