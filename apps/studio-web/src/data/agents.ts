import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StudioApiError, fetchProjectAgents, revokeAgent, updateAgentScopes } from "../api.ts";
import type { AgentScope, AgentTokenSummary } from "../api.ts";

// Story 11.13 (AD-7; EXPERIENCE.md Agents): the project's agents (the org's MCP tokens bound to it) as server state,
// `GET /api/orgs/:orgId/mcp-tokens?projectId=`, under `['o', orgId, 'agents', projectId]`. Only owners and admins may
// list them, so the page asks `can('manage_agents')` before it loads. A scope change and a revoke are mutations that put
// the server's answer back in the list. Nothing is polled: last seen moves when the page loads again.

function agentsKey(orgId: string, projectId: string) {
  return ["o", orgId, "agents", projectId] as const;
}

/** A failure without a code (the request never reached Studio) becomes REQUEST_FAILED, so copy words it (AD-10). */
function coded(error: unknown, fallback: string): StudioApiError {
  if (error instanceof StudioApiError) return error;
  return new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : fallback);
}

/** The project's agents, active and revoked, newest first (the server's order). */
export function useAgents(orgId: string | null, projectId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: agentsKey(orgId ?? "", projectId ?? ""),
    queryFn: async () => {
      try {
        return await fetchProjectAgents(orgId ?? "", projectId ?? "");
      } catch (error) {
        throw coded(error, "Failed to load agents");
      }
    },
    enabled: enabled && Boolean(orgId) && Boolean(projectId),
    retry: false,
    refetchOnWindowFocus: false,
  });
}

function replaceAgent(list: AgentTokenSummary[] | undefined, next: AgentTokenSummary): AgentTokenSummary[] | undefined {
  return list?.map((agent) => (agent.id === next.id ? { ...agent, ...next } : agent));
}

/** Replaces an agent's scopes; the list takes the server's answer. */
export function useUpdateAgentScopes(orgId: string | null, projectId: string | null) {
  const client = useQueryClient();
  const key = agentsKey(orgId ?? "", projectId ?? "");
  return useMutation({
    mutationFn: async ({ tokenId, scopes }: { tokenId: string; scopes: AgentScope[] }) => {
      try {
        return await updateAgentScopes(orgId ?? "", tokenId, scopes);
      } catch (error) {
        throw coded(error, "Failed to change the agent's scopes");
      }
    },
    onSuccess: (agent) => client.setQueryData<AgentTokenSummary[]>(key, (list) => replaceAgent(list, agent)),
    onError: () => void client.invalidateQueries({ queryKey: key }),
  });
}

/** Revokes an agent; the list loads again (the agent moves under Revoked). */
export function useRevokeAgent(orgId: string | null, projectId: string | null) {
  const client = useQueryClient();
  const key = agentsKey(orgId ?? "", projectId ?? "");
  return useMutation({
    mutationFn: async (tokenId: string) => {
      try {
        await revokeAgent(orgId ?? "", tokenId);
      } catch (error) {
        throw coded(error, "Failed to revoke the agent");
      }
    },
    onSettled: () => void client.invalidateQueries({ queryKey: key }),
  });
}
