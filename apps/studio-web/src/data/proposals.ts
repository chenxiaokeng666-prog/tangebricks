import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { StudioApiError, acceptProjectProposal, listProjectProposals, rejectProjectProposal } from "../api.ts";
import type { ProposalRecord } from "../types.ts";

// Story 8.1 (AD-7): a project's suggested changes (proposals) as server state. One hook module per resource: the list
// is one react-query key, `['p', projectId, 'proposals']`, and the project WebSocket's `inbox` frames invalidate it
// (useLiveProjectSync), so a change an agent suggests reaches an open Inbox with no polling. Accept all and Reject call
// the existing studio-api endpoints; the server stays the authority (agent callers are refused there). The store keeps
// its own copy of the proposals for the legacy review bar until story 8.5 removes it; the Inbox reads only this module.

/** The query key of a project's suggested changes. */
export function proposalsKey(projectId: string) {
  return ["p", projectId, "proposals"] as const;
}

/**
 * The mutation key of a review choice (accept or reject) on one suggested change. It lives in the query client's
 * mutation cache, not in a component, so a choice still saving is seen by any view of that item (useReviewSaving).
 */
function reviewKey(projectId: string, proposalId: string, choice?: "accept" | "reject") {
  return choice ? ([...proposalsKey(projectId), proposalId, choice] as const) : ([...proposalsKey(projectId), proposalId] as const);
}

/** Which review choice on this suggested change is still saving, if any; survives switching items and back. */
export function useReviewSaving(projectId: string, proposalId: string): "accept" | "reject" | null {
  const accepting = useIsMutating({ mutationKey: reviewKey(projectId, proposalId, "accept") });
  const rejecting = useIsMutating({ mutationKey: reviewKey(projectId, proposalId, "reject") });
  return accepting > 0 ? "accept" : rejecting > 0 ? "reject" : null;
}

/** Every suggested change of the project, any status, as the server lists them. */
export function useProposals(projectId: string | null) {
  return useQuery({
    queryKey: proposalsKey(projectId ?? ""),
    queryFn: () => listProjectProposals(projectId ?? ""),
    enabled: Boolean(projectId),
  });
}

/** Marks the project's suggested changes stale, so an open Inbox loads them again (a WebSocket `inbox` frame, story 8.3). */
export function invalidateProposals(client: QueryClient | null | undefined, projectId: string): void {
  if (!client || !projectId) return;
  void client.invalidateQueries({ queryKey: proposalsKey(projectId) });
}

/** Puts the server's newer copy of one suggested change into the cached list, so the Inbox moves it at once. */
function replaceCached(client: QueryClient, projectId: string, proposal: ProposalRecord | undefined): void {
  if (!proposal?.proposalId) return;
  client.setQueryData<ProposalRecord[]>(proposalsKey(projectId), (list) =>
    list ? list.map((p) => (p.proposalId === proposal.proposalId ? proposal : p)) : list,
  );
}

/** Accepts every change of a suggested change (no op selection: the server applies them all as one revision). */
export function useAcceptProposal(projectId: string, proposalId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: reviewKey(projectId, proposalId, "accept"),
    mutationFn: async () => {
      const result = await acceptProjectProposal(projectId, proposalId);
      // A refusal keeps its wire code, so the page shows the copy module's sentence for it (AD-10).
      if (!result.ok) throw new StudioApiError(result.status, result.code ?? "REQUEST_FAILED", result.message);
      return result;
    },
    onSuccess: (result) => replaceCached(client, projectId, result.proposal),
    // Story 8.3 review fix 1: the inbox frame of the write refetches; only a failure (no frame) refetches here.
    onError: () => invalidateProposals(client, projectId),
  });
}

/** Rejects a suggested change; nothing in the project changes. */
export function useRejectProposal(projectId: string, proposalId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: reviewKey(projectId, proposalId, "reject"),
    mutationFn: () => rejectProjectProposal(projectId, proposalId),
    onSuccess: (result) => replaceCached(client, projectId, result.proposal),
    // Story 8.3 review fix 1: the inbox frame of the write refetches; only a failure (no frame) refetches here.
    onError: () => invalidateProposals(client, projectId),
  });
}
