import { ArrowCounterClockwiseIcon, ArrowSquareOutIcon, XIcon } from "@phosphor-icons/react";
import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { describeError, errorText } from "../../copy/errors.ts";
import { REPLAY_COPY, RUNS_COPY } from "../../copy/workflows.ts";
import { useCan } from "../../data/permissions.ts";
import { invalidateRuns } from "../../data/runs.ts";
import { useStudioStore } from "../../store.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Tag } from "../../ui/tag.tsx";
import type { Status } from "../../ui/tag.tsx";
import { rerunDisabledReason } from "./test-run.ts";

// Story 9.8 (R8; EXPERIENCE.md Workflows; the epic's 2026-12-07 decisions): the banner over a replayed run. It says
// which run this is (its status, when, its revision, the step that failed), that the canvas is how the workflow was then
// when it has changed since, and offers Rerun from the selected step (not for a test run, AD-13 `run_tests`), Open in
// Monitor (the run's full logs: the logs drawer, the Monitor stand-in, until epic-studio-ship-pages) and Exit replay.
// While the run loads it says so; a run that can't be shown says why (AD-10), with Try again and Exit.

const STATUS: Record<string, Status> = { failed: "danger", succeeded: "ok", running: "info", queued: "neutral" };

/** When the run started, for the banner's heading: the local date and time, or the raw value when it doesn't parse. */
function startedAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString();
}

export function ReplayBanner() {
  const replay = useStudioStore((s) => s.activeReplayRun);
  const loading = useStudioStore((s) => s.replayLoading);
  const problem = useStudioStore((s) => s.replayProblem);
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const selection = useStudioStore((s) => s.selection);
  const isRunningWorkflow = useStudioStore((s) => s.isRunningWorkflow);
  const project = useStudioStore((s) => s.activeProjectId);
  const exitRunReplay = useStudioStore((s) => s.exitRunReplay);
  const startRunReplay = useStudioStore((s) => s.startRunReplay);
  const openRunInMonitor = useStudioStore((s) => s.openRunInMonitor);
  const rerunFromNode = useStudioStore((s) => s.rerunFromNode);
  const runGate = useCan("run_tests");
  // Without a query client (a unit test rendering the page alone) there is no runs list to refresh.
  const queryClient = useContext(QueryClientContext) ?? null;
  const [rerunProblem, setRerunProblem] = useState<{ runId: string; text: string; details?: string } | null>(null);

  const exit = (
    <Button variant="ghost" size="dense" icon={XIcon} data-testid="exit-run-replay-button" onClick={exitRunReplay}>
      {REPLAY_COPY.exit}
    </Button>
  );

  if (!replay && problem) {
    return (
      <div data-testid="run-replay-problem" className="flex min-w-0 flex-col gap-2">
        <Callout
          variant="danger"
          title={REPLAY_COPY.problemTitle}
          details={problem.code ? `${problem.code}: ${problem.message}` : problem.message}
          action={{
            label: REPLAY_COPY.retry,
            icon: ArrowCounterClockwiseIcon,
            onClick: () => void startRunReplay(problem.runId, undefined, null, { replace: true }),
          }}
        >
          {errorText(problem.code)}
        </Callout>
        <span className="self-start">{exit}</span>
      </div>
    );
  }

  if (!replay) {
    if (!loading) return null;
    return (
      <section aria-label={REPLAY_COPY.label} data-testid="run-replay-loading" className="flex min-w-0 items-center gap-3 rounded-md px-3 py-2 elev-2">
        <span role="status" className="flex-1 type-body text-text-secondary">
          {REPLAY_COPY.loading}
        </span>
        {exit}
      </section>
    );
  }

  const run = replay.run;
  const workflow = replay.historicalWorkflow;
  const stepName = (id: string) => workflow?.nodes.find((n) => n.id === id)?.label || id;
  const historical = replay.isHistoricalRevision || run.revision !== currentRevision;
  const step =
    selection?.kind === "node" && selection.workflowId === run.workflowId && workflow?.nodes.some((n) => n.id === selection.id) ? selection.id : null;
  const rerunReason = rerunDisabledReason(runGate, run.triggerType === "test", isRunningWorkflow) ?? (step ? null : REPLAY_COPY.rerunPick);
  const shownProblem = rerunProblem?.runId === run.runId ? rerunProblem : null;

  return (
    <section
      aria-label={REPLAY_COPY.label}
      data-testid="run-replay-banner"
      data-run={run.runId}
      className="flex min-w-0 flex-col gap-2 rounded-md px-3 py-2 elev-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <span data-testid="run-replay-status-badge" data-status={run.status} className="inline-flex shrink-0">
          <Tag status={STATUS[run.status] ?? "neutral"}>{RUNS_COPY.status[run.status] ?? run.status}</Tag>
        </span>
        <span className="min-w-0 type-body text-text-primary">{REPLAY_COPY.heading(startedAt(run.startedAt))}</span>
        <span className="type-mono text-text-secondary">{run.runId}</span>
        <span className="type-caption text-text-secondary tabular-nums">{REPLAY_COPY.revision(run.revision)}</span>
        {run.status === "failed" && run.failedNodeId ? (
          <span data-testid="run-replay-failed-step" className="type-caption text-text-secondary">
            {REPLAY_COPY.failedAt(stepName(run.failedNodeId))}
          </span>
        ) : null}
        <span className="flex-1" />
        <Button
          size="dense"
          icon={ArrowCounterClockwiseIcon}
          data-testid="replay-banner-rerun"
          disabled={rerunReason !== null}
          disabledReason={rerunReason ?? ""}
          loading={isRunningWorkflow && rerunReason === null}
          onClick={async () => {
            if (!step) return;
            setRerunProblem(null);
            const res = await rerunFromNode(run.runId, step, true);
            if (res.ok) {
              invalidateRuns(queryClient, project);
              return;
            }
            const described = res.code ? { text: errorText(res.code), details: `${res.code}: ${res.error}` } : describeError(res.error);
            setRerunProblem({ runId: run.runId, text: described.text, ...(described.details ? { details: described.details } : {}) });
          }}
        >
          {step ? REPLAY_COPY.rerun(stepName(step)) : REPLAY_COPY.rerunNoStep}
        </Button>
        <Button
          variant="ghost"
          size="dense"
          icon={ArrowSquareOutIcon}
          data-testid="replay-open-in-monitor"
          tooltip={REPLAY_COPY.openInMonitorHelp}
          onClick={() => openRunInMonitor({ runId: run.runId, workflowId: run.workflowId })}
        >
          {REPLAY_COPY.openInMonitor}
        </Button>
        {exit}
      </div>
      {historical ? (
        <p data-testid="run-replay-historical-rev-badge" className="type-caption text-text-secondary">
          {REPLAY_COPY.historical(run.revision, currentRevision)}
        </p>
      ) : null}
      {shownProblem ? (
        <div data-testid="replay-banner-rerun-error">
          <Callout variant="danger" title={shownProblem.text} {...(shownProblem.details ? { details: shownProblem.details } : {})} />
        </div>
      ) : null}
    </section>
  );
}
