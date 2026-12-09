import { MONITOR_COPY } from "../../copy/monitor.ts";
import type { MonitorWindow } from "../../navigation.ts";
import { Link } from "../../ui/link.tsx";

// Story 11.7: what Monitor's Runs and Failing tabs share: the page's link context, a workflow's name, and the two links every run and failing workflow carries: to the run's replay on the canvas, and
// to the Runs tab filtered to a workflow's failed runs.

/** What a tab needs to list runs and link out of Monitor. */
export interface MonitorLinkContext {
  project: string;
  /** The environment in view, sent with the runs request (the runs API lists the project's runs whatever it is, for now). */
  env: "preview" | "production";
  /** Monitor's health window, which Failing lists over. */
  window: MonitorWindow;
  /** What a link to another page keeps (AD-2): the environment (Preview omitted) and the suggested change under review. */
  carried: { env?: "production"; proposal?: string };
  /** The project's workflows, for their names and the workflow filter. */
  workflows: ReadonlyArray<{ id: string; name: string }>;
}

/** A workflow's name, or its id when the project no longer has it. */
export function workflowName(workflows: MonitorLinkContext["workflows"], workflowId: string): string {
  return workflows.find((w) => w.id === workflowId)?.name || workflowId;
}

/** The Runs tab's search for one workflow's failed runs over Monitor's window (the window kept, as the counts are its). */
export function failedRunsSearch(context: MonitorLinkContext, workflowId: string) {
  return {
    ...context.carried,
    ...(context.window !== "24h" ? { window: context.window } : {}),
    status: "failed" as const,
    workflow: workflowId,
    since: context.window,
  };
}

/** A run's id, linking to its replay on the canvas (story 9.8's URL). */
export function ReplayLink({ context, runId, workflowId }: { context: MonitorLinkContext; runId: string; workflowId: string }) {
  return (
    <Link
      to="/p/$project/workflows/$workflowId"
      params={{ project: context.project, workflowId }}
      search={{ ...context.carried, run: runId }}
      aria-label={MONITOR_COPY.runs.openRun(runId)}
      data-testid={`monitor-run-link-${runId}`}
    >
      {runId}
    </Link>
  );
}

/** A workflow's name, linking to the Runs tab filtered to its failed runs. */
export function FailedRunsLink({ context, workflowId, testId }: { context: MonitorLinkContext; workflowId: string; testId?: string }) {
  const name = workflowName(context.workflows, workflowId);
  return (
    <Link
      to="/p/$project/monitor"
      params={{ project: context.project }}
      search={failedRunsSearch(context, workflowId)}
      aria-label={MONITOR_COPY.failing.showRuns(name)}
      data-testid={testId}
    >
      {name}
    </Link>
  );
}
