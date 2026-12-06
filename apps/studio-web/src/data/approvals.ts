import { QueryClient, QueryClientContext, useMutation, useMutationState, useQueries } from "@tanstack/react-query";
import type { UseQueryOptions } from "@tanstack/react-query";
import { useContext } from "react";
import { decideProjectApproval, fetchProjectApprovals } from "../api.ts";
import type { ApprovalRequestRecord, ApprovalRequestStatus } from "../api.ts";
import { useStudioStore } from "../store.ts";

// Story 8.3 (AD-7): a project's approval requests (destructive actions an MCP agent asked for) as server state. One hook
// module per resource: keys are `['p', projectId, 'approvals', status]`, and the project WebSocket's `inbox` frames of
// kind approval invalidate them (useLiveProjectSync), as does a socket reconnect. Nothing polls: an approval that is
// asked for, decided, used or expires reaches open tabs as a frame.

/** The key prefix of every approvals query of a project (what a frame invalidates). */
export function approvalsKey(projectId: string) {
  return ["p", projectId, "approvals"] as const;
}

/** The key of one listing: all approvals, or those with one status. */
export function approvalsListKey(projectId: string, status: ApprovalRequestStatus | "all") {
  return [...approvalsKey(projectId), status] as const;
}

/**
 * Shells rendered without a query client (some unit tests) observe no query on this client: no request, no data.
 */
const IDLE_CLIENT = new QueryClient();

/**
 * The project's approval requests with `status` (pending by default), newest first, as the server lists them. Signed
 * out, with no project or without a query client there is no query at all (not even an idle cache entry, so a sign-out
 * that clears the cache stays cleared while the shell unmounts).
 */
export interface ApprovalsResult {
  data: ApprovalRequestRecord[] | undefined;
  /** Story 8.5: the listing has answered, or there is no listing to wait for (signed out, no project, no client). */
  ready: boolean;
  /** Still loading the first answer. */
  loading: boolean;
  /** Loads the listing again (the Inbox's Retry). */
  refetch: () => void;
}

export function useApprovals(projectId: string | null, status: ApprovalRequestStatus | "all" = "pending"): ApprovalsResult {
  const client = useContext(QueryClientContext);
  const signedIn = useStudioStore((s) => Boolean(s.user));
  const active = Boolean(projectId) && signedIn && Boolean(client);
  const queries: UseQueryOptions<ApprovalRequestRecord[], Error, ApprovalRequestRecord[], ReturnType<typeof approvalsListKey>>[] = active
    ? [
        {
          queryKey: approvalsListKey(projectId ?? "", status),
          queryFn: () => fetchProjectApprovals(projectId ?? "", status === "all" ? undefined : status),
        },
      ]
    : [];
  const results = useQueries({ queries }, client ?? IDLE_CLIENT);
  const result = results[0];
  return {
    data: result?.data,
    ready: !result || result.isSuccess || result.isError,
    loading: Boolean(result?.isPending && result.fetchStatus !== "idle"),
    refetch: () => void result?.refetch(),
  };
}

/** Marks the project's approvals stale, so open views load them again (an `inbox` frame, or a reconnect). */
export function invalidateApprovals(client: QueryClient | null | undefined, projectId: string): void {
  if (!client || !projectId) return;
  void client.invalidateQueries({ queryKey: approvalsKey(projectId) });
}

export type ApprovalDecisionResult = Awaited<ReturnType<typeof decideProjectApproval>>;

/** Puts the server's answer for one approval into every cached listing of the project, so the Inbox moves it at once. */
function replaceCachedApproval(client: QueryClient, projectId: string, approval: ApprovalRequestRecord): void {
  client.setQueriesData<ApprovalRequestRecord[]>({ queryKey: approvalsKey(projectId) }, (list) => {
    if (!Array.isArray(list)) return list;
    return list.map((a) => (a.approvalId === approval.approvalId ? approval : a));
  });
  // A listing of one status no longer holds an approval that left it.
  for (const query of client.getQueryCache().findAll({ queryKey: approvalsKey(projectId) })) {
    const status = query.queryKey[3];
    if (typeof status !== "string" || status === "all" || status === approval.status) continue;
    client.setQueryData<ApprovalRequestRecord[]>(query.queryKey, (list) =>
      Array.isArray(list) ? list.filter((a) => a.approvalId !== approval.approvalId) : list,
    );
  }
}

/**
 * Approves or rejects a pending request as the signed-in Studio user (the server refuses agents and viewers).
 *
 * Review fix 1: a decision costs one approvals request in the deciding tab. The server's answer goes straight into the
 * cache, and the `inbox` frame the decision causes (in this tab as in every other) is what refetches. Only a refused or
 * failed decision, which sends no frame, refetches here. Review fix 7: an answer that lands after a sign-out (the
 * store's session epoch moved on) is dropped: nothing is cached or announced.
 */
export function useDecideApproval(projectId: string | null, onDecided?: (decision: "approve" | "reject", result: ApprovalDecisionResult) => void) {
  const client = useContext(QueryClientContext);
  return useMutation(
    {
      mutationKey: [...approvalsKey(projectId ?? ""), "decide"],
      mutationFn: ({ approvalId, decision }: { approvalId: string; decision: "approve" | "reject" }) =>
        decideProjectApproval(projectId ?? "", approvalId, decision),
      onMutate: () => ({ epoch: useStudioStore.getState().sessionEpoch }),
      onSuccess: (result, { decision }, context) => {
        if (context && useStudioStore.getState().sessionEpoch !== context.epoch) return;
        if (result.ok && client && projectId) replaceCachedApproval(client, projectId, result.approval);
        else invalidateApprovals(client, projectId ?? "");
        onDecided?.(decision, result);
      },
      onError: (_error, _variables, context) => {
        if (context && useStudioStore.getState().sessionEpoch !== context.epoch) return;
        invalidateApprovals(client, projectId ?? "");
      },
    },
    client ?? IDLE_CLIENT,
  );
}

/**
 * Story 8.5: the ids of the requests whose decision is still saving, read from the query client's mutation cache (not a
 * component), so a request opened again while its decision saves still shows it saving.
 */
export function useDecidingApprovals(projectId: string | null): string[] {
  const client = useContext(QueryClientContext);
  return useMutationState(
    {
      filters: { mutationKey: [...approvalsKey(projectId ?? ""), "decide"], status: "pending" },
      select: (mutation) => (mutation.state.variables as { approvalId?: string } | undefined)?.approvalId ?? "",
    },
    client ?? IDLE_CLIENT,
  ).filter((id) => id.length > 0);
}
