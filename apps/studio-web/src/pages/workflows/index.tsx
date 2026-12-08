import { FlowArrowIcon, PlusIcon } from "@phosphor-icons/react";
import { useMemo } from "react";
import { WorkflowCanvasView } from "../../components/WorkflowCanvasView.tsx";
import { WORKFLOWS_COPY } from "../../copy/workflows.ts";
import { useCan } from "../../data/permissions.ts";
import { useStudioStore } from "../../store.ts";
import { isTriggerNodeType } from "../../types.ts";
import type { BlueprintState, WorkflowDefinition } from "../../types.ts";
import { EmptyState } from "../../ui/empty-state.tsx";
import { InspectorLayout } from "../../ui/inspector.tsx";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";
import { WorkflowHeader } from "./header.tsx";
import { useWorkflowInspector } from "./inspector.tsx";
import { workflowTriggerKind } from "./step-face.ts";

// Story 9.1 (EXPERIENCE.md Workflows; AD-1, AD-2, AD-13; the epic's tracer): the Workflows page on the new shell.
// `/p/$project/workflows/$workflowId` shows that workflow on the canvas, with the floating header (switcher, trigger
// tag, save state, a viewer's lock) and the redesigned step cards; the selected step is `?step=`, mirrored by the store.
// The page owns its states: loading, no workflows (teaching, with New workflow), and a workflow the URL names that does
// not exist. The canvas itself is still the legacy WorkflowCanvasView, mounted here until the stories that replace its
// pieces (palette, inspector, runs drawer, test panel, toolbar) land; it draws the steps with ui/canvas.

/** The workflows the canvas can show: the project's, or while comparing, the compared state's plus the removed ones. */
function canvasWorkflows(projectState: BlueprintState | null, diff: { fromState: BlueprintState; toState: BlueprintState } | null): WorkflowDefinition[] {
  if (!diff) return projectState?.workflows ?? [];
  const to = diff.toState.workflows ?? [];
  const toIds = new Set(to.map((w) => w.id));
  return [...to, ...(diff.fromState.workflows ?? []).filter((w) => !toIds.has(w.id))];
}

export type WorkflowsPageState =
  | { kind: "loading" }
  | { kind: "missing"; first: WorkflowDefinition }
  | { kind: "canvas"; workflows: WorkflowDefinition[]; current: WorkflowDefinition | null };

/** What the page shows for the URL's workflow id, the store's state and a replayed run's workflow. */
export function workflowsPageState(input: {
  loaded: boolean;
  workflows: WorkflowDefinition[];
  workflowId: string | null;
  activeWorkflowId: string | null;
  replayed: WorkflowDefinition | null;
}): WorkflowsPageState {
  const { loaded, workflows, workflowId, activeWorkflowId, replayed } = input;
  if (!loaded) return { kind: "loading" };
  if (replayed) return { kind: "canvas", workflows, current: replayed };
  if (workflowId) {
    const named = workflows.find((wf) => wf.id === workflowId);
    if (named) return { kind: "canvas", workflows, current: named };
    // A project with no workflows shows its empty state whatever the URL names.
    const first = workflows[0];
    return first ? { kind: "missing", first } : { kind: "canvas", workflows, current: null };
  }
  const current = workflows.find((wf) => wf.id === activeWorkflowId) ?? workflows[0] ?? null;
  return { kind: "canvas", workflows, current };
}

export function WorkflowsPage({ workflowId }: { workflowId: string | null }) {
  const projectState = useStudioStore((s) => s.projectState);
  const canvasVisualDiff = useStudioStore((s) => s.canvasVisualDiff);
  const activeWorkflowId = useStudioStore((s) => s.activeWorkflowId);
  const replayed = useStudioStore((s) => s.activeReplayRun?.historicalWorkflow ?? null);
  const syncStatus = useStudioStore((s) => s.syncStatus);
  const setActiveWorkflowId = useStudioStore((s) => s.setActiveWorkflowId);
  const selectItem = useStudioStore((s) => s.selectItem);
  const edit = useCan("edit_blueprint");
  const catalog = useStudioStore((s) => s.catalog);
  const commitOps = useStudioStore((s) => s.commitOps);
  const isMutating = useStudioStore((s) => s.isMutating);

  const workflows = useMemo(() => canvasWorkflows(projectState, canvasVisualDiff), [projectState, canvasVisualDiff]);
  const state = workflowsPageState({ loaded: projectState !== null, workflows, workflowId, activeWorkflowId, replayed });
  // Story 9.3: the inspector for the workflow on the canvas (a step's Settings and Test, or the workflow's details).
  const { inspector, guard } = useWorkflowInspector(state.kind === "canvas" ? state.current : null);

  const open = (id: string) => {
    setActiveWorkflowId(id);
    selectItem({ kind: "workflow", id });
  };

  // Story 9.4 (R10; AD-S2): a rename is one rename_workflow op, so one revision and one undo; the id is kept, so the
  // URL, steps, runs and pins stay with the workflow. Not for a viewer, during a replay or while comparing.
  const renameDisabledReason = !edit.allowed
    ? edit.reason
    : replayed
      ? WORKFLOWS_COPY.renameDuringReplay
      : canvasVisualDiff
        ? WORKFLOWS_COPY.renameDuringCompare
        : null;
  const rename = (workflowId: string, name: string) => {
    if (renameDisabledReason) return;
    void commitOps([{ opId: `rename-wf-${workflowId}-${Date.now()}`, type: "rename_workflow", workflowId, name }], WORKFLOWS_COPY.renameSummary(name));
  };

  if (state.kind === "loading") {
    return (
      <div data-testid="workflows-page" data-state="loading" className="flex min-w-0 flex-col gap-4">
        <Loading label={WORKFLOWS_COPY.loading}>
          <Skeleton shape="control" className="w-full" />
          <Skeleton shape="row" className="w-1/2" />
          <Skeleton shape="row" className="w-1/3" />
          <Skeleton shape="row" className="w-1/2" />
        </Loading>
      </div>
    );
  }

  if (state.kind === "missing") {
    const first = state.first;
    return (
      <div data-testid="workflows-page" data-state="missing" className="flex min-w-0 flex-col gap-4 rounded-md elev-1">
        <EmptyState
          title={WORKFLOWS_COPY.missingTitle}
          body={WORKFLOWS_COPY.missingBody(first.name)}
          action={{ label: WORKFLOWS_COPY.missingAction(first.name), icon: FlowArrowIcon, onClick: () => open(first.id) }}
        />
      </div>
    );
  }

  const current = state.current;
  return (
    <div
      data-testid="workflows-page"
      data-state={current ? "canvas" : "empty"}
      data-workflow={current?.id ?? ""}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <InspectorLayout storageKey="workflows" className="h-full min-h-0" inspector={inspector}>
        <div data-testid="workflows-content" className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto pr-2">
          <WorkflowCanvasView
            bar={
              current ? (
                <WorkflowHeader
                  workflows={state.workflows}
                  current={current}
                  triggerKind={workflowTriggerKind(current, (type) => isTriggerNodeType(type, catalog, projectState?.integrations))}
                  syncStatus={syncStatus}
                  readOnlyReason={edit.allowed ? null : edit.reason}
                  onSelect={open}
                  onRename={rename}
                  renameDisabledReason={renameDisabledReason}
                  renameBusyReason={isMutating ? WORKFLOWS_COPY.renameBusy : null}
                />
              ) : null
            }
            renderEmpty={(newWorkflow) => (
              <div data-testid="workflows-empty" className="rounded-md elev-1">
                <EmptyState
                  title={WORKFLOWS_COPY.emptyTitle}
                  body={WORKFLOWS_COPY.emptyBody}
                  action={{ label: WORKFLOWS_COPY.emptyAction, icon: PlusIcon, onClick: newWorkflow, ...(edit.reason ? { disabledReason: edit.reason } : {}) }}
                />
              </div>
            )}
          />
        </div>
      </InspectorLayout>
      {guard}
    </div>
  );
}
