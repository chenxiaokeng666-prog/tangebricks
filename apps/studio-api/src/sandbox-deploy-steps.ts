// Story 8.10: the sandbox deploy reports its real steps while it runs, and records their times.
//
// Each step is written to deployment_steps when it begins (status "running", started_at) and updated when it ends
// (status, action, summary, finished_at, duration_ms); a step that throws is marked "failed" and never gets a finish
// time. Each change is also sent on the project WebSocket as a `type: "deploy"` frame through the Blueprint DO's
// /deploy-broadcast (the BYOC deploy's channel): deploy_started, step_started, step (finished), then deploy_finished or
// deploy_failed. A broadcast that fails never fails the deploy. The deploy's own start, finish and duration are kept on
// its studio_sandboxes row (last_deploy_*), and `loadSandboxLastDeploy` reads them back with the steps.
import type { D1Like } from "@tangebricks/sdk";
import type { ProvisionerDeploymentStep, ProvisionerDeploymentStepStart } from "../../../packages/deploy/src/target.ts";

/** The sandbox environment's name, as the sandbox routes already use it. */
const SANDBOX_DEPLOY_ENV_NAME = "preview";

/** The provisioner's resource kinds, plus the handler's own phases around it. */
export type SandboxDeployStepKind = ProvisionerDeploymentStep["resourceKind"] | "build" | "data_schema";
export type SandboxDeployStepAction = ProvisionerDeploymentStep["action"];

export interface SandboxDeployFrameContext {
  sandboxId: string;
  revision: number;
  buildHash: string;
  codeHash: string;
  graphHash: string;
}

export interface SandboxDeployReporterOptions {
  db: D1Like;
  project: string;
  deployId: string;
  context: SandboxDeployFrameContext;
  /** Sends one `type: "deploy"` frame body to the project's sockets; its failures are swallowed here. */
  broadcast: (body: Record<string, unknown>) => Promise<unknown>;
}

interface RunningStep {
  stepOrder: number;
  stepId: string;
  stepName: string;
  resourceKind: SandboxDeployStepKind;
  resourceName: string;
  startedMs: number;
  startedAt: string;
}

interface SandboxDeployError {
  code: string;
  message: string;
}

/**
 * The code and message the request answers the failure with (app.onError): a refusal's own `{ error: { code, message } }`
 * for an error that carries its response, else the generic 500, named DEPLOY_FAILED here. No internals reach the socket.
 */
function sandboxDeployErrorOf(error: unknown): SandboxDeployError {
  const refusal = error as { getResponse?: unknown; code?: unknown; message?: unknown } | null;
  if (refusal && typeof refusal.getResponse === "function" && typeof refusal.code === "string" && typeof refusal.message === "string") {
    return { code: refusal.code, message: refusal.message };
  }
  return { code: "DEPLOY_FAILED", message: "Internal Server Error" };
}

function newStepId(): string {
  return `dstep_${crypto.randomUUID().replace(/-/g, "")}`;
}

export class SandboxDeployReporter {
  private readonly db: D1Like;
  private readonly project: string;
  private readonly deployId: string;
  private readonly context: SandboxDeployFrameContext;
  private readonly send: (body: Record<string, unknown>) => Promise<unknown>;
  private nextOrder = 1;
  private readonly running = new Map<number, RunningStep>();
  /** The provisioner numbers its own steps from 1; they are renumbered after the handler's steps. */
  private readonly provisionerOrders = new Map<number, number>();
  private deployStartedMs: number | null = null;

  constructor(options: SandboxDeployReporterOptions) {
    this.db = options.db;
    this.project = options.project;
    this.deployId = options.deployId;
    this.context = options.context;
    this.send = options.broadcast;
  }

  private frame(event: string, fields: Record<string, unknown>): Record<string, unknown> {
    return {
      event,
      deployId: this.deployId,
      envName: SANDBOX_DEPLOY_ENV_NAME,
      targetType: "platform-sandbox",
      sandboxId: this.context.sandboxId,
      revision: this.context.revision,
      buildHash: this.context.buildHash,
      codeHash: this.context.codeHash,
      graphHash: this.context.graphHash,
      ...fields,
    };
  }

  private async broadcast(event: string, fields: Record<string, unknown>): Promise<void> {
    try {
      await this.send(this.frame(event, fields));
    } catch {
      // A socket that is gone, or no socket at all, never fails the deploy.
    }
  }

  get startedMs(): number | null {
    return this.deployStartedMs;
  }

  async deployStarted(startedMs: number): Promise<void> {
    this.deployStartedMs = startedMs;
    await this.broadcast("deploy_started", { startedAt: new Date(startedMs).toISOString() });
  }

  /** A step begins its work: its row is written as running and step_started is sent. Returns its order. */
  async begin(stepName: string, resourceKind: SandboxDeployStepKind, resourceName: string, startedMs: number): Promise<number> {
    const stepOrder = this.nextOrder++;
    const startedAt = new Date(startedMs).toISOString();
    const step: RunningStep = { stepOrder, stepId: newStepId(), stepName, resourceKind, resourceName, startedMs, startedAt };
    this.running.set(stepOrder, step);
    await this.db
      .prepare(
        `INSERT INTO deployment_steps (
           step_id, deploy_id, project_id, env_name, step_order, step_name,
           resource_kind, resource_name, action, status, summary, created_at,
           started_at, finished_at, duration_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', '', ?, ?, NULL, NULL)`,
      )
      .bind(step.stepId, this.deployId, this.project, SANDBOX_DEPLOY_ENV_NAME, stepOrder, stepName, resourceKind, resourceName, "pending", startedAt, startedAt)
      .run();
    await this.broadcast("step_started", {
      stepOrder,
      stepName,
      startedAt,
      step: { stepOrder, stepName, resourceKind, resourceName, startedAt },
    });
    return stepOrder;
  }

  /** The step's work ended: its row gets the outcome and times, and the finished `step` frame is sent. */
  async finish(
    stepOrder: number,
    outcome: { action: SandboxDeployStepAction; status: "succeeded" | "skipped"; summary: string; resourceName?: string },
    finishedMs: number,
  ): Promise<void> {
    const step = this.running.get(stepOrder);
    if (!step) return;
    this.running.delete(stepOrder);
    const endMs = Math.max(finishedMs, step.startedMs);
    const finishedAt = new Date(endMs).toISOString();
    const durationMs = endMs - step.startedMs;
    const resourceName = outcome.resourceName ?? step.resourceName;
    await this.db
      .prepare(
        `UPDATE deployment_steps
         SET action = ?, status = ?, summary = ?, resource_name = ?, finished_at = ?, duration_ms = ?
         WHERE step_id = ?`,
      )
      .bind(outcome.action, outcome.status, outcome.summary, resourceName, finishedAt, durationMs, step.stepId)
      .run();
    await this.broadcast("step", {
      stepOrder,
      stepName: step.stepName,
      startedAt: step.startedAt,
      finishedAt,
      durationMs,
      step: {
        stepOrder,
        stepName: step.stepName,
        resourceKind: step.resourceKind,
        resourceName,
        action: outcome.action,
        status: outcome.status,
        summary: outcome.summary,
        timestamp: finishedAt,
        startedAt: step.startedAt,
        finishedAt,
        durationMs,
      },
    });
  }

  /** A step that already ran (the build, measured before the approval gate) is recorded and sent as begun and finished. */
  async completed(
    stepName: string,
    resourceKind: SandboxDeployStepKind,
    resourceName: string,
    outcome: { action: SandboxDeployStepAction; status: "succeeded" | "skipped"; summary: string },
    startedMs: number,
    finishedMs: number,
  ): Promise<void> {
    const order = await this.begin(stepName, resourceKind, resourceName, startedMs);
    await this.finish(order, outcome, finishedMs);
  }

  /** The provisioner's step start, renumbered into this deploy's order. */
  async provisionerStepStarted(step: ProvisionerDeploymentStepStart): Promise<void> {
    const startedMs = Date.parse(step.startedAt);
    const order = await this.begin(step.stepName, step.resourceKind, step.resourceName, Number.isFinite(startedMs) ? startedMs : Date.now());
    this.provisionerOrders.set(step.stepOrder, order);
  }

  /** The provisioner's step finish (times from the same clock as its start). */
  async provisionerStepFinished(step: ProvisionerDeploymentStep, fallbackNowMs: number): Promise<void> {
    let order = this.provisionerOrders.get(step.stepOrder);
    if (order === undefined) {
      // A provisioner that reports only finishes: the step is begun at its own start time, then finished.
      const startedMs = step.startedAt ? Date.parse(step.startedAt) : fallbackNowMs;
      order = await this.begin(step.stepName, step.resourceKind, step.resourceName, Number.isFinite(startedMs) ? startedMs : fallbackNowMs);
    }
    this.provisionerOrders.delete(step.stepOrder);
    const finishedMs = step.finishedAt ? Date.parse(step.finishedAt) : fallbackNowMs;
    await this.finish(
      order,
      { action: step.action, status: step.status, summary: step.summary, resourceName: step.resourceName },
      Number.isFinite(finishedMs) ? finishedMs : fallbackNowMs,
    );
  }

  async deployFinished(fields: { action: string; url: string; finishedMs: number }): Promise<{ startedAt: string; finishedAt: string; durationMs: number }> {
    const startMs = this.deployStartedMs ?? fields.finishedMs;
    const endMs = Math.max(fields.finishedMs, startMs);
    const timing = { startedAt: new Date(startMs).toISOString(), finishedAt: new Date(endMs).toISOString(), durationMs: endMs - startMs };
    await this.broadcast("deploy_finished", { action: fields.action, url: fields.url, stepCount: this.nextOrder - 1, ...timing });
    return timing;
  }

  /**
   * The deploy failed: the step that was running is marked failed (no finish time) and deploy_failed names it with the
   * error's code and message. Never throws, so the original error is what the request answers with.
   */
  async deployFailed(error: unknown, failedMs: number): Promise<void> {
    const failed = [...this.running.values()].sort((a, b) => b.stepOrder - a.stepOrder)[0] ?? null;
    if (failed) {
      this.running.delete(failed.stepOrder);
      try {
        await this.db.prepare("UPDATE deployment_steps SET status = 'failed' WHERE step_id = ?").bind(failed.stepId).run();
      } catch {
        // The failure itself is what the request reports.
      }
    }
    const startMs = this.deployStartedMs ?? failedMs;
    await this.broadcast("deploy_failed", {
      stepOrder: failed?.stepOrder ?? null,
      stepName: failed?.stepName ?? null,
      failedStep: failed ? { stepOrder: failed.stepOrder, stepName: failed.stepName, resourceKind: failed.resourceKind, startedAt: failed.startedAt } : null,
      error: sandboxDeployErrorOf(error),
      startedAt: new Date(startMs).toISOString(),
      failedAt: new Date(Math.max(failedMs, startMs)).toISOString(),
      durationMs: Math.max(failedMs, startMs) - startMs,
    });
  }
}

interface SandboxDeployStepRecord {
  stepOrder: number;
  stepName: string;
  resourceKind: string;
  resourceName: string;
  action: string;
  status: string;
  summary: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface SandboxLastDeploy {
  deployId: string;
  /** succeeded: the sandbox row records it as its last deploy; failed: a step failed; running: neither (yet). */
  status: "succeeded" | "failed" | "running";
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  steps: SandboxDeployStepRecord[];
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The project's latest sandbox deploy with its steps and times. Rows written before the times existed read as null. */
export async function loadSandboxLastDeploy(db: D1Like, project: string): Promise<SandboxLastDeploy | null> {
  const latest = await db
    .prepare(
      `SELECT deploy_id FROM deployment_steps
       WHERE project_id = ? AND env_name = ? AND deploy_id LIKE 'sbxdep\\_%' ESCAPE '\\'
       ORDER BY created_at DESC, deploy_id DESC
       LIMIT 1`,
    )
    .bind(project, SANDBOX_DEPLOY_ENV_NAME)
    .first<{ deploy_id: string }>();
  if (!latest) return null;
  const deployId = latest.deploy_id;

  const rows = await db
    .prepare(
      `SELECT step_order, step_name, resource_kind, resource_name, action, status, summary, started_at, finished_at, duration_ms
       FROM deployment_steps
       WHERE deploy_id = ? AND project_id = ?
       ORDER BY step_order ASC`,
    )
    .bind(deployId, project)
    .all<{
      step_order: number;
      step_name: string;
      resource_kind: string;
      resource_name: string;
      action: string;
      status: string;
      summary: string;
      started_at: string | null;
      finished_at: string | null;
      duration_ms: number | null;
    }>();
  const steps: SandboxDeployStepRecord[] = (rows.results ?? []).map((r) => ({
    stepOrder: Number(r.step_order),
    stepName: r.step_name,
    resourceKind: r.resource_kind,
    resourceName: r.resource_name,
    action: r.action,
    status: r.status,
    summary: r.summary,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    durationMs: nullableNumber(r.duration_ms),
  }));

  const recorded = await db
    .prepare(
      `SELECT last_deploy_started_at, last_deploy_finished_at, last_deploy_duration_ms
       FROM studio_sandboxes
       WHERE project_id = ? AND last_deploy_id = ?
       LIMIT 1`,
    )
    .bind(project, deployId)
    .first<{ last_deploy_started_at: string | null; last_deploy_finished_at: string | null; last_deploy_duration_ms: number | null }>();

  if (recorded) {
    return {
      deployId,
      status: "succeeded",
      startedAt: recorded.last_deploy_started_at ?? null,
      finishedAt: recorded.last_deploy_finished_at ?? null,
      durationMs: nullableNumber(recorded.last_deploy_duration_ms),
      steps,
    };
  }
  return {
    deployId,
    status: steps.some((s) => s.status === "failed") ? "failed" : "running",
    startedAt: steps[0]?.startedAt ?? null,
    finishedAt: null,
    durationMs: null,
    steps,
  };
}
