import { useMutation, useQueryClient } from "@tanstack/react-query";
import { StudioApiError, disconnectCloudflareToken, recheckCloudflareToken } from "../api.ts";
import { ENVIRONMENTS_UPDATED_EVENT, environmentsKey } from "./environments.ts";

// Story 11.10 (AD-7): the Connections page's Cloudflare account actions. The account itself is the environments answer's
// `activeToken` (`useEnvironments`); a re-check or a disconnect refreshes that answer and sends the shell's
// environments-updated event, so the top bar and every deploy-state hook load again too.

/** A failure without a code becomes REQUEST_FAILED, so the copy module words it (AD-10). */
function asApiError(error: unknown, fallback: string): unknown {
  if (error instanceof StudioApiError) return error;
  return new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : fallback);
}

function useEnvironmentsRefresh(projectId: string | null) {
  const client = useQueryClient();
  return () => {
    if (projectId) void client.invalidateQueries({ queryKey: environmentsKey(projectId) });
    window.dispatchEvent(new CustomEvent(ENVIRONMENTS_UPDATED_EVENT));
  };
}

/** Asks Cloudflare again whether the saved token still works. */
export function useRecheckCloudflareToken(projectId: string | null, orgId: string | null) {
  const refresh = useEnvironmentsRefresh(projectId);
  return useMutation({
    mutationFn: async (tokenRef: string) => {
      try {
        return await recheckCloudflareToken(orgId ?? "", tokenRef);
      } catch (error) {
        throw asApiError(error, "The token wasn't checked");
      }
    },
    onSuccess: refresh,
  });
}

/** Deletes Studio's copy of the token; what is deployed keeps running in the account. */
export function useDisconnectCloudflare(projectId: string | null, orgId: string | null) {
  const refresh = useEnvironmentsRefresh(projectId);
  return useMutation({
    mutationFn: async (tokenRef: string) => {
      try {
        return await disconnectCloudflareToken(orgId ?? "", tokenRef);
      } catch (error) {
        throw asApiError(error, "The account wasn't disconnected");
      }
    },
    onSuccess: refresh,
  });
}
