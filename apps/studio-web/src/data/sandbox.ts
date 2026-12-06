import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { fetchProjectSandbox } from "../api.ts";
import { isDeployOutcomeFrame } from "./environments.ts";

// Story 8.8 (AD-7): a project's sandbox as server state: the sandbox summary and the latest recorded sandbox deploy
// (story 8.10's `lastDeploy`), from `GET /api/projects/:project/sandbox`, cached once per project under
// `['p', projectId, 'sandbox']`. Overview reads it to know whether the app was ever tried. No polling: a sandbox
// deploy's outcome frame and a reconnect invalidate it (`invalidateSandboxOnFrame`, called from useLiveProjectSync).

/** `['p', projectId, 'sandbox']`. */
export function sandboxKey(projectId: string) {
  return ["p", projectId, "sandbox"] as const;
}

/** The project's sandbox summary and latest sandbox deploy (null when there never was one). */
export function useSandbox(projectId: string | null, orgId?: string | null) {
  return useQuery({
    queryKey: sandboxKey(projectId ?? ""),
    queryFn: () => fetchProjectSandbox(projectId ?? "", orgId ?? undefined),
    enabled: Boolean(projectId),
  });
}

/**
 * The project WebSocket's frame handler calls this with each frame (useLiveProjectSync). A deploy that finished, failed
 * or started refreshes the sandbox (a BYOC promote tears it down, so every deploy outcome counts); a reconnect
 * (`connected`) refreshes it once, joining a load in flight.
 */
export function invalidateSandboxOnFrame(client: QueryClient | null | undefined, projectId: string, frame: unknown): void {
  if (!client || !projectId || typeof frame !== "object" || frame === null) return;
  const typed = frame as { type?: unknown; event?: unknown };
  if (isDeployOutcomeFrame(typed)) {
    void client.invalidateQueries({ queryKey: sandboxKey(projectId) });
  } else if (typed.type === "connected" && client.getQueryData(sandboxKey(projectId)) !== undefined) {
    void client.invalidateQueries({ queryKey: sandboxKey(projectId) }, { cancelRefetch: false });
  }
}
