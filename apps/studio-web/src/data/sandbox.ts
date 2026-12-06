import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { fetchProjectSandbox } from "../api.ts";
import { environmentsKey, isDeployOutcomeFrame } from "./environments.ts";

// Story 8.8 (AD-7): a project's latest recorded sandbox deploy (story 8.10's `lastDeploy`, with the sandbox summary)
// from `GET /api/projects/:project/sandbox`, cached once per project under `['p', projectId, 'sandbox']`. The running
// sandbox itself comes with the environments payload; Overview loads this only when that payload can't tell whether the
// app was ever tried (no sandbox and nothing deployed: a sandbox deploy may still have been recorded). No polling: a
// deploy outcome frame and a reconnect (`invalidateSandboxOnFrame`, from useLiveProjectSync) and the shell's
// `studio:environments-updated` event (`invalidateDeployStateOnUpdate`) invalidate it.

/** `['p', projectId, 'sandbox']`. */
export function sandboxKey(projectId: string) {
  return ["p", projectId, "sandbox"] as const;
}

/** The project's sandbox summary and latest sandbox deploy (null when there never was one), when `enabled`. */
export function useSandbox(projectId: string | null, orgId?: string | null, enabled = true) {
  return useQuery({
    queryKey: sandboxKey(projectId ?? ""),
    queryFn: () => fetchProjectSandbox(projectId ?? "", orgId ?? undefined),
    enabled: Boolean(projectId) && enabled,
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

/**
 * A deploy action that sends no deploy frame (a promote, a move to your own Cloudflare account, a rollback, a sandbox
 * deploy) ends with the shell's `studio:environments-updated` event: the environments and the sandbox load again,
 * joining a load already in flight (the shell's top bar loads the environments on the same event).
 */
export function invalidateDeployStateOnUpdate(client: QueryClient | null | undefined, projectId: string): void {
  if (!client || !projectId) return;
  void client.invalidateQueries({ queryKey: environmentsKey(projectId) }, { cancelRefetch: false });
  void client.invalidateQueries({ queryKey: sandboxKey(projectId) }, { cancelRefetch: false });
}
