import { FlowArrowIcon, LightningIcon } from "@phosphor-icons/react";
import { WORKFLOWS_COPY, triggerTagText } from "../../copy/workflows.ts";
import type { SyncStatus, WorkflowDefinition, WorkflowTrigger } from "../../types.ts";
import { CanvasBar, CanvasBarDivider, CanvasBarFact, CanvasReadOnly, CanvasSaveStatus, CanvasSwitcher } from "../../ui/canvas/canvas-bar.tsx";
import type { CanvasSaveState } from "../../ui/canvas/canvas-bar.tsx";

// Story 9.1 (EXPERIENCE.md Workflows, State Patterns; AD-13): the Workflows page's floating header. The workflow
// switcher, the trigger tag, the save state (Saved, Saving, Offline) and, for a viewer, the lock and the reason. Runs,
// More and Test join it in stories 9.7-9.9; until then their legacy controls stay in the canvas toolbar.

const SAVE_STATE: Record<SyncStatus, CanvasSaveState> = { Saved: "saved", Saving: "saving", Offline: "offline" };

/** The trigger kind a workflow starts from (a workflow without one starts by hand). */
function triggerKind(trigger: WorkflowTrigger | undefined): string {
  if (!trigger) return "manual";
  return typeof trigger === "string" ? trigger : trigger.kind;
}

export interface WorkflowHeaderProps {
  workflows: WorkflowDefinition[];
  current: WorkflowDefinition;
  syncStatus: SyncStatus;
  /** Why this person can't change the workflow (a viewer), if they can't. */
  readOnlyReason: string | null;
  onSelect: (workflowId: string) => void;
}

export function WorkflowHeader({ workflows, current, syncStatus, readOnlyReason, onSelect }: WorkflowHeaderProps) {
  const items = workflows.some((wf) => wf.id === current.id) ? workflows : [current, ...workflows];
  return (
    <CanvasBar label={WORKFLOWS_COPY.barLabel} testId="workflow-bar" className="w-full">
      <CanvasSwitcher
        heading={WORKFLOWS_COPY.switcherHeading}
        prefix={WORKFLOWS_COPY.switcherPrefix}
        icon={FlowArrowIcon}
        items={items.map((wf) => ({ id: wf.id, name: wf.name }))}
        current={current.id}
        onSelect={onSelect}
        testId="workflow-switcher"
      />
      <CanvasBarFact icon={LightningIcon} testId="workflow-trigger-tag">
        {triggerTagText(triggerKind(current.trigger))}
      </CanvasBarFact>
      <span className="flex-1" />
      {readOnlyReason ? (
        <>
          <CanvasReadOnly reason={readOnlyReason} testId="workflow-read-only" />
          <CanvasBarDivider />
        </>
      ) : null}
      <span className="pr-1.5">
        <CanvasSaveStatus state={SAVE_STATE[syncStatus]} testId="workflow-save-state" />
      </span>
    </CanvasBar>
  );
}
