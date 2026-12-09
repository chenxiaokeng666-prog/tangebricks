import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
function deployPlanKey(projectId: string, envName?: PlanEnvironment) {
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

export interface DeployVariables {
  envName: PlanEnvironment;
}

/** Deploys (Preview) or promotes (Production). On success the deploy-state hooks load again, through the shell's event. */
export function useDeployEnvironment(projectId: string | null, orgId?: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ envName }: DeployVariables): Promise<DeployExecutionResponse> => {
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
