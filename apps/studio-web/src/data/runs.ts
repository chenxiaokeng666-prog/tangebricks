import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { fetchProjectRuns } from "../api.ts";
import type { RunHistoryFilterParams, RunHistoryItem } from "../api.ts";
import type { RunSinceFilter, RunStatusFilter, RunTriggerFilter } from "../navigation.ts";

// Story 9.8 (AD-7; EXPERIENCE.md Workflows): a workflow's runs as server state, for the Workflows page's runs drawer.
// Cached under `['p', projectId, 'runs', ...]`, one entry per workflow, environment and filter set; the server filters
// (status, trigger, a start time), so an older failed run is found however many runs came after it. No polling: a
// telemetry frame that starts or ends a run invalidates the project's runs (`invalidateRunsOnFrame`), and a rerun
// invalidates them when it answers.

export interface RunsFilters {
  workflowId: string;
  env: "preview" | "production";
  status: "" | RunStatusFilter;
  trigger: "" | RunTriggerFilter;
  since: "" | RunSinceFilter;
}

/** `['p', projectId, 'runs']`: every cached runs list of the project. */
export function runsKey(projectId: string) {
  return ["p", projectId, "runs"] as const;
}

/** `['p', projectId, 'runs', workflowId, env, status, trigger, since]`. */
function workflowRunsKey(projectId: string, filters: RunsFilters) {
  return [...runsKey(projectId), filters.workflowId, filters.env, filters.status, filters.trigger, filters.since] as const;
}

const SINCE_MS: Record<RunSinceFilter, number> = {
  "1h": 3_600_000,
  "24h": 86_400_000,
  "7d": 7 * 86_400_000,
  "14d": 14 * 86_400_000,
};

/** The request's params; a time window becomes a start time when the request is made, so the cache key has no clock. */
export function runsRequest(filters: RunsFilters, now: number = Date.now()): RunHistoryFilterParams {
  return {
    env: filters.env,
    workflowId: filters.workflowId,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.trigger ? { trigger: filters.trigger } : {}),
    ...(filters.since ? { from: new Date(now - SINCE_MS[filters.since]).toISOString() } : {}),
  };
}

/** The workflow's runs, newest first; idle while there is no project or workflow, or `enabled` is false. */
export function useWorkflowRuns(projectId: string, filters: RunsFilters, enabled = true) {
  return useQuery({
    queryKey: workflowRunsKey(projectId, filters),
    // A superseded request (a filter changed, the drawer closed) is aborted.
    queryFn: async ({ signal }): Promise<RunHistoryItem[]> => (await fetchProjectRuns(projectId, runsRequest(filters), signal)).runs ?? [],
    enabled: enabled && Boolean(projectId) && Boolean(filters.workflowId),
    // A filter change keeps the last list on screen until the new one lands.
    placeholderData: keepPreviousData,
  });
}

/** Marks the project's runs stale, so an open drawer loads them again (a rerun answered, a run started or ended). */
export function invalidateRuns(client: QueryClient | null | undefined, projectId: string | null | undefined): void {
  if (!client || !projectId) return;
  void client.invalidateQueries({ queryKey: runsKey(projectId) });
}

/** The run ids seen in telemetry frames, per project: the first frame of a run means a new run. */
const seenRuns = new Map<string, Set<string>>();

/**
 * A telemetry frame changes the runs list when it belongs to a run the page has not seen yet (a new run) or reports
 * that its run ended; the steps in between do not.
 */
export function invalidateRunsOnFrame(
  client: QueryClient | null | undefined,
  projectId: string | null | undefined,
  frame: { runId?: string; runStatus?: string },
): void {
  if (!client || !projectId || !frame.runId) return;
  const seen = seenRuns.get(projectId) ?? new Set<string>();
  seenRuns.set(projectId, seen);
  const isNew = !seen.has(frame.runId);
  seen.add(frame.runId);
  if (isNew || frame.runStatus === "succeeded" || frame.runStatus === "failed") invalidateRuns(client, projectId);
}

/** Forgets the runs seen for a project, when the page leaves it (its live connection closes). */
export function forgetSeenRuns(projectId: string | null | undefined): void {
  if (projectId) seenRuns.delete(projectId);
}
