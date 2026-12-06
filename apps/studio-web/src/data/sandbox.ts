import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { fetchProjectSandbox, startSandboxDeploy } from "../api.ts";
import type { ProjectSandboxPayload, SandboxLastDeployPayload, SandboxLastDeployStepPayload } from "../api.ts";
import { environmentsKey, isDeployOutcomeFrame } from "./environments.ts";

// Story 8.8 (AD-7): a project's latest recorded sandbox deploy (story 8.10's `lastDeploy`, with the sandbox summary)
// from `GET /api/projects/:project/sandbox`, cached once per project under `['p', projectId, 'sandbox']`. The running
// sandbox itself comes with the environments payload. No polling: a deploy outcome frame and a reconnect
// (`invalidateSandboxOnFrame`, from useLiveProjectSync) and the shell's `studio:environments-updated` event
// (`invalidateDeployStateOnUpdate`) invalidate it.
//
// Story 8.11 (Try your app): the same entry is where a sandbox deploy's progress lives. The deploy's own frames on the
// project socket (8.10: deploy_started, step_started, step, deploy_finished, deploy_failed) patch `lastDeploy` as they
// arrive (`applySandboxDeployFrame`), so a person who leaves Overview and comes back sees the deploy where it is; after a
// reload the read answers the steps recorded so far and the frames carry on from there. `useTryYourApp` starts a deploy
// (one mutation key per project, so its state outlives the page that started it).

/** `['p', projectId, 'sandbox']`. */
export function sandboxKey(projectId: string) {
  return ["p", projectId, "sandbox"] as const;
}

/** The mutation key of Try your app's deploy: one per project. */
function tryYourAppKey(projectId: string) {
  return ["p", projectId, "sandbox", "deploy"] as const;
}

/** The project's sandbox summary and latest sandbox deploy (null when there never was one), when `enabled`. */
export function useSandbox(projectId: string | null, orgId?: string | null, enabled = true) {
  return useQuery({
    queryKey: sandboxKey(projectId ?? ""),
    queryFn: () => fetchProjectSandbox(projectId ?? "", orgId ?? undefined),
    enabled: Boolean(projectId) && enabled,
  });
}

type Frame = Record<string, unknown>;

/** A frame of a sandbox deploy (8.10): `type: "deploy"`, the platform sandbox target, a `sbxdep_` deploy id. */
function isSandboxDeployFrame(frame: Frame): boolean {
  return frame.type === "deploy" && frame.targetType === "platform-sandbox" && typeof frame.deployId === "string" && frame.deployId.startsWith("sbxdep_");
}

const str = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function upsertStep(steps: SandboxLastDeployStepPayload[], step: SandboxLastDeployStepPayload): SandboxLastDeployStepPayload[] {
  const others = steps.filter((s) => s.stepOrder !== step.stepOrder);
  return [...others, step].sort((a, b) => a.stepOrder - b.stepOrder);
}

/**
 * One sandbox deploy frame applied to the latest-deploy record. Null when the frame belongs to an older deploy than the
 * one recorded (deploy ids are time-ordered UUIDv7s), which then stays as it is.
 */
export function nextLastDeploy(current: SandboxLastDeployPayload | null, frame: Frame): SandboxLastDeployPayload | null {
  const deployId = frame.deployId as string;
  if (current && current.deployId !== deployId && current.deployId > deployId) return null;
  const base: SandboxLastDeployPayload =
    current && current.deployId === deployId
      ? current
      : { deployId, status: "running", startedAt: str(frame.startedAt), finishedAt: null, failedAt: null, durationMs: null, errorCode: null, steps: [] };
  const step = (frame.step ?? {}) as Frame;
  const stepOrder = num(frame.stepOrder);
  switch (frame.event) {
    case "deploy_started":
      return { ...base, startedAt: str(frame.startedAt) ?? base.startedAt };
    case "step_started":
      if (stepOrder === null) return base;
      // A finish that arrived first (frames are ordered, but a read may already hold it) is kept.
      if (base.steps.some((s) => s.stepOrder === stepOrder && s.finishedAt !== null)) return base;
      return {
        ...base,
        steps: upsertStep(base.steps, {
          stepOrder,
          stepName: str(frame.stepName) ?? "",
          resourceKind: str(step.resourceKind) ?? "",
          resourceName: str(step.resourceName) ?? "",
          action: "pending",
          status: "running",
          summary: "",
          startedAt: str(frame.startedAt),
          finishedAt: null,
          durationMs: null,
        }),
      };
    case "step":
      if (stepOrder === null) return base;
      return {
        ...base,
        steps: upsertStep(base.steps, {
          stepOrder,
          stepName: str(frame.stepName) ?? str(step.stepName) ?? "",
          resourceKind: str(step.resourceKind) ?? "",
          resourceName: str(step.resourceName) ?? "",
          action: str(step.action) ?? "",
          status: str(step.status) ?? "succeeded",
          summary: str(step.summary) ?? "",
          startedAt: str(frame.startedAt),
          finishedAt: str(frame.finishedAt),
          durationMs: num(frame.durationMs),
        }),
      };
    case "deploy_finished":
      return { ...base, status: "succeeded", finishedAt: str(frame.finishedAt), durationMs: num(frame.durationMs) };
    case "deploy_failed": {
      const failedOrder = num(frame.stepOrder);
      const error = (frame.error ?? {}) as Frame;
      return {
        ...base,
        status: "failed",
        failedAt: str(frame.failedAt),
        durationMs: num(frame.durationMs),
        errorCode: str(error.code),
        steps: base.steps.map((s) => (s.stepOrder === failedOrder && s.finishedAt === null ? { ...s, status: "failed" } : s)),
      };
    }
    default:
      return base;
  }
}

/**
 * The project WebSocket's frame handler calls this with each frame (useLiveProjectSync): a sandbox deploy's frame
 * patches the cached latest deploy, so its progress shows as it happens, wherever the person is in Studio.
 */
export function applySandboxDeployFrame(client: QueryClient | null | undefined, projectId: string, frame: unknown): void {
  if (!client || !projectId || typeof frame !== "object" || frame === null) return;
  const typed = frame as Frame;
  if (!isSandboxDeployFrame(typed)) return;
  client.setQueryData<ProjectSandboxPayload>(sandboxKey(projectId), (old) => {
    const next = nextLastDeploy(old?.lastDeploy ?? null, typed);
    if (next === null) return old;
    return { project: old?.project ?? projectId, orgId: old?.orgId ?? "", sandbox: old?.sandbox ?? null, lastDeploy: next };
  });
}

/**
 * The project WebSocket's frame handler calls this with each frame (useLiveProjectSync). A deploy that finished, failed
 * or started refreshes the sandbox (a BYOC promote tears it down, so every deploy outcome counts); a reconnect
 * (`connected`) refreshes it once, joining a load in flight. Story 8.11: a sandbox deploy's start does not, because its
 * frames patch the entry and a read answered before later frames would put their steps back out.
 */
export function invalidateSandboxOnFrame(client: QueryClient | null | undefined, projectId: string, frame: unknown): void {
  if (!client || !projectId || typeof frame !== "object" || frame === null) return;
  const typed = frame as { type?: unknown; event?: unknown };
  if (isDeployOutcomeFrame(typed)) {
    if (typed.event === "deploy_started" && isSandboxDeployFrame(typed as Frame)) return;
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

/** What a Try your app request remembers of the moment it was sent: the latest deploy then, and its measured total. */
export interface TryYourAppVariables {
  previousDeployId: string | null;
  lastTryMs: number | null;
}

/**
 * Starts Try your app's sandbox deploy. Its state is kept under one key per project, so `useTryYourAppState` reads it
 * from any page: whether this tab's deploy request is still open, and how the latest one ended.
 */
export function useTryYourApp(projectId: string, orgId?: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: tryYourAppKey(projectId),
    mutationFn: (_variables: TryYourAppVariables) => startSandboxDeploy(projectId, orgId ?? undefined),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: sandboxKey(projectId) });
      void client.invalidateQueries({ queryKey: environmentsKey(projectId) });
    },
  });
}

/** This tab's latest Try your app request for the project (null when it sent none): still open, its error, what it saw. */
export function useTryYourAppState(projectId: string): ({ pending: boolean; error: unknown } & TryYourAppVariables) | null {
  const states = useMutationState({
    filters: { mutationKey: tryYourAppKey(projectId) },
    select: (mutation) => ({
      status: mutation.state.status,
      error: mutation.state.error,
      variables: mutation.state.variables as TryYourAppVariables | undefined,
    }),
  });
  const latest = states.at(-1);
  if (!latest) return null;
  return {
    pending: latest.status === "pending",
    error: latest.status === "error" ? latest.error : null,
    previousDeployId: latest.variables?.previousDeployId ?? null,
    lastTryMs: latest.variables?.lastTryMs ?? null,
  };
}
