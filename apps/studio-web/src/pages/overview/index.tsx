import { CubeIcon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { describeError } from "../../copy/errors.ts";
import { readinessCopy, subjectOfIssue } from "../../copy/readiness.ts";
import { useApprovals } from "../../data/approvals.ts";
import { useEnvironments } from "../../data/environments.ts";
import { useCan } from "../../data/permissions.ts";
import { useProposals } from "../../data/proposals.ts";
import { useReadinessIssues } from "../../data/readiness.ts";
import { useSandbox } from "../../data/sandbox.ts";
import { useTimeline } from "../../data/timeline.ts";
import { navigateToTarget } from "../../shell/navigate-target.ts";
import { openDeploy } from "../../shell/open-deploy.ts";
import { inboxCount } from "../../shell/sidebar-items.ts";
import { useStudioStore } from "../../store.ts";
import type { StudioValidationIssue } from "../../types.ts";
import { Callout } from "../../ui/callout.tsx";
import { EmptyState } from "../../ui/empty-state.tsx";
import type { ErrorStateProps } from "../../ui/error-state.tsx";
import { PageHeader } from "../../ui/page-header.tsx";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";
import { RecentActivity } from "./activity.tsx";
import { NeedsAttention } from "./attention.tsx";
import { WhatsInYourApp } from "./contents.tsx";
import type { ContentItem } from "./contents.tsx";
import { RECENT_ACTIVITY, activityRow, deployState, fixTarget, isEmptyProject, nextAction } from "./state.ts";
import { StatusPanel } from "./status.tsx";

// Story 8.8 (EXPERIENCE.md Overview; AD-2, AD-7, AD-10, AD-13): Overview for a project with content. It tells a builder
// where the app stands and what to do next: a status sentence with one next action (a blocking issue, then Inbox items,
// then never tried, then changes not live, then nothing), the revision rail, Needs attention with Fix jumps, What's in
// your app and Recent activity. Everything comes from react-query hooks and store selectors in src/data/, which the
// project WebSocket keeps fresh (Overview handles no frames of its own and never polls). An empty project shows a
// minimal placeholder until story 8.9's template picker replaces it.

/** How often the ages ("5 min ago") are worked out again; a clock, not a data poll. */
const AGE_TICK_MS = 30_000;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function errorProps(error: unknown, retry: () => void, retrying: boolean): ErrorStateProps {
  const described = describeError(error);
  return { sentence: described.text, onRetry: retry, retrying, ...(described.details ? { details: described.details } : {}) };
}

export function OverviewPage({ project }: { project: string }) {
  const navigate = useNavigate();
  const now = useNow();
  const userId = useStudioStore((s) => s.user?.id ?? null);
  const orgId = useStudioStore((s) => s.activeOrgId);
  const environment = useStudioStore((s) => s.view.environment);
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const latestRevision = useStudioStore((s) => s.currentRevision);
  const setHighlightedInspectorField = useStudioStore((s) => s.setHighlightedInspectorField);

  const issues = useReadinessIssues();
  const proposals = useProposals(project);
  const approvals = useApprovals(project).data ?? [];
  const environments = useEnvironments(project, orgId);
  const sandbox = useSandbox(project, orgId);
  const timeline = useTimeline(project, {}, now);

  const editGate = useCan("edit_blueprint");
  const reviewGate = useCan("review_proposals");
  const deployGate = useCan("deploy");

  const env = environment === "preview" ? undefined : environment;
  const search = env ? { env } : {};

  const blocking = issues.filter((i) => i.severity === "error");
  const inbox = inboxCount(proposals.data ?? [], approvals);
  const deployLoaded = environments.isSuccess && sandbox.isSuccess;
  const deployFailed = environments.isError || sandbox.isError;
  const deploys = useMemo(
    () => (deployLoaded ? deployState(environments.data, sandbox.data.sandbox, sandbox.data.lastDeploy !== null) : null),
    [deployLoaded, environments.data, sandbox.data],
  );
  const action = nextAction({ blocking: blocking.length, inbox, latestRevision, deploys });
  // The action waits for what it depends on: a blocking issue is known at once; Inbox items and the deploy state load.
  const loading = action.kind !== "fix" && (proposals.isPending || (action.kind === "unknown" && !deployFailed));
  const firstIssue = blocking[0] ? readinessCopy(blocking[0].code, subjectOfIssue(blocking[0], projectState)).sentence : undefined;

  const fix = (issue: StudioValidationIssue) => {
    // The target page's inspector highlights the field the issue names (the existing highlight), and the URL opens the
    // object: the brick, the data table, or the workflow with its step (`?step=`).
    setHighlightedInspectorField(issue.fieldKey ?? null);
    navigateToTarget(navigate, fixTarget(issue, project, env));
  };
  const openInbox = () => void navigate({ to: "/p/$project/inbox", params: { project }, search });
  const openHistory = () => void navigate({ to: "/p/$project/history", params: { project }, search });

  const primary = (() => {
    switch (action.kind) {
      case "fix":
        return { onClick: () => blocking[0] && fix(blocking[0]), disabledReason: editGate.reason };
      case "review":
        return { onClick: openInbox, disabledReason: reviewGate.reason };
      case "try":
      case "deploy":
        return { onClick: openDeploy, disabledReason: deployGate.reason };
      default:
        return { onClick: () => undefined, disabledReason: null };
    }
  })();

  const deployError = deployFailed
    ? errorProps(
        environments.error ?? sandbox.error,
        () => {
          if (environments.isError) void environments.refetch();
          if (sandbox.isError) void sandbox.refetch();
        },
        environments.isFetching || sandbox.isFetching,
      )
    : null;

  const contents = useMemo(() => {
    const attention = (match: (i: StudioValidationIssue) => boolean, word: string) => (issues.some(match) ? word : undefined);
    const bricks: ContentItem[] = (projectState?.bricks ?? []).map((b) => ({
      id: b.id,
      name: catalog[b.id]?.ui?.displayName ?? b.id,
      attention: attention((i) => i.brickId === b.id, "Needs setup"),
    }));
    const tables: ContentItem[] = (projectState?.entities ?? []).map((e) => ({
      id: e.name,
      name: e.name,
      attention: attention((i) => i.entityName === e.name, "Needs attention"),
    }));
    const workflows: ContentItem[] = (projectState?.workflows ?? []).map((w) => ({
      id: w.id,
      name: w.name?.trim() ? w.name : w.id,
      attention: attention((i) => i.workflowId === w.id, "Needs attention"),
    }));
    const connections: ContentItem[] = Object.keys(projectState?.integrations ?? {}).map((app) => ({ id: app, name: app }));
    return { bricks, tables, workflows, connections };
  }, [projectState, catalog, issues]);

  const rows = useMemo(
    () => (timeline.data?.entries ?? []).slice(0, RECENT_ACTIVITY).map((entry) => activityRow(entry, userId, now)),
    [timeline.data, userId, now],
  );
  const openActivity = (id: string) => {
    if (id.startsWith("rev:")) void navigate({ to: "/p/$project/history/$revision", params: { project, revision: id.slice(4) }, search });
    else if (id.startsWith("deploy:")) void navigate({ to: "/p/$project/history", params: { project }, search: { ...search, deploy: id.slice(7) } });
  };

  const header = <PageHeader title="Overview" description="Where your app stands and what to do next." />;

  if (!projectState) {
    return (
      <div data-testid="view-overview" data-state="loading" className="flex min-w-0 flex-col gap-6">
        {header}
        <Loading label="Loading the project">
          <Skeleton shape="title" className="w-1/2" />
          <Skeleton shape="control" className="w-full" />
        </Loading>
      </div>
    );
  }

  // Story 8.9 replaces this placeholder with the template picker.
  if (isEmptyProject(projectState)) {
    return (
      <div data-testid="view-overview" data-state="empty" className="flex min-w-0 flex-col gap-6">
        {header}
        <div data-testid="overview-empty-state" className="rounded-md elev-sunk">
          <EmptyState
            title="Your app has nothing in it yet."
            body="Start by turning on a brick: each one adds the data tables, routes and steps a part of your app needs."
            action={{
              label: "Open Bricks",
              icon: CubeIcon,
              onClick: () => void navigate({ to: "/p/$project/bricks", params: { project }, search }),
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div data-testid="view-overview" data-state="content" className="flex min-w-0 flex-col gap-8">
      {header}
      <StatusPanel
        action={action}
        firstIssue={firstIssue}
        loading={loading}
        deployError={deployError}
        latestRevision={latestRevision}
        stops={deploys?.stops ?? []}
        live={deploys?.live ?? null}
        primary={primary}
        deploy={{ onClick: openDeploy, disabledReason: deployGate.reason }}
        onSeeHistory={openHistory}
      />
      {proposals.isError ? (
        <div data-testid="overview-inbox-error">
          <Callout
            variant="info"
            title="Studio couldn't check your Inbox."
            details={describeError(proposals.error).details ?? undefined}
            action={{ label: "Try again", onClick: () => void proposals.refetch() }}
          >
            Suggested changes waiting for you may not be counted above.
          </Callout>
        </div>
      ) : null}
      <NeedsAttention issues={issues} named={projectState} onFix={editGate.allowed ? fix : null} fixReason={editGate.reason} />
      <WhatsInYourApp project={project} search={search} {...contents} />
      <RecentActivity
        project={project}
        search={search}
        rows={rows}
        loading={timeline.isPending && timeline.fetchStatus !== "idle"}
        error={timeline.isError ? errorProps(timeline.error, () => void timeline.refetch(), timeline.isFetching) : undefined}
        onOpen={openActivity}
        onOpenHistory={openHistory}
      />
    </div>
  );
}
