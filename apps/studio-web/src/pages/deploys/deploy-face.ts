import type { EnvironmentDeploymentRecordPayload, EnvironmentHealthPayload, ProjectDeployEnvironmentRecord, StudioSandboxSummaryPayload } from "../../api.ts";
import { DEPLOYS_COPY, HEALTH_WORDS } from "../../copy/deploys.ts";
import type { Status } from "../../ui/tag.tsx";

// Story 11.1: what the Deploys page shows for each environment, from the API's answers (page logic, no React): the health
// dot and its word, the revision, the meta line, and which deploy a card's Roll back goes to.

export type DeployEnvironment = "production" | "preview" | "sandbox";

/** The cards, left to right. */
export const DEPLOY_ENVIRONMENTS: readonly DeployEnvironment[] = ["production", "preview", "sandbox"];

type HealthKey = keyof typeof HEALTH_WORDS;

const HEALTH_STATUS: Record<HealthKey, Status> = {
  healthy: "ok",
  quiet: "neutral",
  degraded: "warn",
  failing: "danger",
  unknown: "neutral",
  checking: "neutral",
  "not-deployed": "neutral",
  running: "ok",
  expired: "warn",
  moved: "neutral",
};

export interface HealthFace {
  key: HealthKey;
  status: Status;
  word: string;
}

function face(key: HealthKey): HealthFace {
  return { key, status: HEALTH_STATUS[key], word: HEALTH_WORDS[key] };
}

/** Server errors at or above this share of requests, or failed runs above this share of runs, read as failing. */
const FAILING_PERCENT = 5;
const FAILING_RUNS_PERCENT = 10;

/**
 * A deployed environment's health from its summary: no requests and no runs is "No traffic yet"; server errors at 5% of
 * requests or more, or more than 10% of runs failed, is "Failing"; any server error or failed run is "Degraded"; else
 * "Healthy". Client errors (4xx) are the caller's, not the app's, and do not count.
 */
export function healthFromSummary(summary: Pick<EnvironmentHealthPayload, "requestCount" | "error5xxCount" | "workflows">): HealthFace {
  const requests = summary.requestCount ?? 0;
  const errors = summary.error5xxCount ?? 0;
  const runs = summary.workflows?.totalRuns ?? 0;
  const failed = summary.workflows?.failedRuns ?? 0;
  if (requests === 0 && runs === 0) return face("quiet");
  const errorPercent = requests > 0 ? (errors / requests) * 100 : 0;
  const failedPercent = runs > 0 ? (failed / runs) * 100 : 0;
  if (errorPercent >= FAILING_PERCENT || failedPercent > FAILING_RUNS_PERCENT) return face("failing");
  if (errors > 0 || failed > 0) return face("degraded");
  return face("healthy");
}

/** A Cloudflare environment's health: not deployed, still checking, unknown (the health read failed), or the summary's. */
export function environmentHealth(
  record: ProjectDeployEnvironmentRecord | undefined,
  health: { data?: EnvironmentHealthPayload; isError: boolean; isPending: boolean },
): HealthFace {
  if (!isDeployed(record)) return face("not-deployed");
  if (health.data) return healthFromSummary(health.data);
  if (health.isError) return face("unknown");
  return face("checking");
}

/** The sandbox's state as its health: running, expired, moved to the user's account, or never run. */
export function sandboxHealth(sandbox: StudioSandboxSummaryPayload | null | undefined): HealthFace {
  if (!sandbox) return face("not-deployed");
  if (sandbox.status === "expired") return face("expired");
  if (sandbox.status === "promoted") return face("moved");
  return face("running");
}

/** True when the environment runs a revision. */
export function isDeployed(record: ProjectDeployEnvironmentRecord | undefined): record is ProjectDeployEnvironmentRecord & { deployedRev: number } {
  return typeof record?.deployedRev === "number";
}

/** The revision the sandbox runs (studio-api names it `deployedRev`; older answers `revision`). */
export function sandboxRevision(sandbox: StudioSandboxSummaryPayload | null | undefined): number | null {
  if (!sandbox) return null;
  const rev = sandbox.deployedRev ?? sandbox.revision;
  return typeof rev === "number" ? rev : null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function relativeAge(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

/** The meta line of a Cloudflare environment: when it was deployed, and how many revisions are not live there yet. */
export function environmentMeta(record: ProjectDeployEnvironmentRecord | undefined, currentRevision: number | null, now: number): string[] {
  if (!isDeployed(record)) return [DEPLOYS_COPY.notDeployedMeta];
  const meta: string[] = [];
  const at = record.deployedAt ?? record.deployments?.[0]?.createdAt ?? null;
  const age = at ? relativeAge(at, now) : "";
  if (age) meta.push(DEPLOYS_COPY.deployed(age));
  if (currentRevision !== null) {
    const behind = currentRevision - record.deployedRev;
    meta.push(behind > 0 ? DEPLOYS_COPY.changesNotLive(behind) : DEPLOYS_COPY.upToDate);
  }
  return meta;
}

/** The sandbox's meta line: how long it has left, or what happened to it. */
export function sandboxMeta(sandbox: StudioSandboxSummaryPayload | null | undefined): string[] {
  if (!sandbox) return [DEPLOYS_COPY.sandboxTry];
  if (sandbox.status === "expired") return [DEPLOYS_COPY.sandboxExpired];
  if (sandbox.status === "promoted") return [DEPLOYS_COPY.sandboxMoved];
  return [DEPLOYS_COPY.sandboxExpires(Math.max(0, Math.floor(sandbox.remainingDays)))];
}

/** The deploy a card's Roll back goes to: the one before the live one, when there is one. */
export function previousDeployment(deployments: readonly EnvironmentDeploymentRecordPayload[] | undefined): EnvironmentDeploymentRecordPayload | null {
  return deployments && deployments.length > 1 ? deployments[1]! : null;
}

/** A deploy history action in plain words; an unknown one shows with its first letter raised. */
export function actionWord(action: string): string {
  return DEPLOYS_COPY.actions[action] ?? (action ? action[0]!.toUpperCase() + action.slice(1).replaceAll("_", " ") : action);
}

/** A deploy's result in plain words, with its colour. */
export function resultFace(status: string): { status: Status; word: string } {
  const word = DEPLOYS_COPY.results[status] ?? (status ? status[0]!.toUpperCase() + status.slice(1) : status);
  if (status === "failed") return { status: "danger", word };
  if (status === "running" || status === "pending") return { status: "info", word };
  // Only a status that says it worked is green; one this page does not know shows its own word, without a verdict.
  if (status === "succeeded" || status === "success" || status === "live") return { status: "ok", word };
  return { status: "neutral", word };
}
