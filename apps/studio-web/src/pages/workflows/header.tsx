import { FlowArrowIcon, LightningIcon, PencilSimpleIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { WORKFLOWS_COPY, triggerTagText } from "../../copy/workflows.ts";
import type { SyncStatus, WorkflowDefinition } from "../../types.ts";
import { CanvasBar, CanvasBarDivider, CanvasBarFact, CanvasNameField, CanvasReadOnly, CanvasSaveStatus, CanvasSwitcher } from "../../ui/canvas/canvas-bar.tsx";
import type { CanvasSaveState } from "../../ui/canvas/canvas-bar.tsx";

// Story 9.1 (EXPERIENCE.md Workflows, State Patterns; AD-13): the Workflows page's floating header. The workflow
// switcher, the trigger tag, the save state (Saved, Saving, Offline) and, for a viewer, the lock and the reason. Runs,
// More and Test join it in stories 9.7-9.9; until then their legacy controls stay in the canvas toolbar.
// Story 9.4 (R10; AD-S2, AD-13): the switcher's menu holds Rename workflow; the name is edited in the bar and saved as
// one rename_workflow op (the page sends it). Unavailable to a viewer, during a replay or while comparing, with the reason.

const SAVE_STATE: Record<SyncStatus, CanvasSaveState> = { Saved: "saved", Saving: "saving", Offline: "offline" };

export interface WorkflowHeaderProps {
  workflows: WorkflowDefinition[];
  current: WorkflowDefinition;
  /** The trigger kind the tag shows (workflowTriggerKind: the trigger step first, then the workflow record). */
  triggerKind: string;
  syncStatus: SyncStatus;
  /** Why this person can't change the workflow (a viewer), if they can't. */
  readOnlyReason: string | null;
  onSelect: (workflowId: string) => void;
  /** Renames the current workflow (a trimmed, changed, non-empty name). */
  onRename: (workflowId: string, name: string) => void;
  /** Why the workflow can't be renamed now (a viewer, a replay, compare), if it can't. */
  renameDisabledReason: string | null;
  /** Why a typed name can't be saved yet (another change is still saving): the field stays open and says so. */
  renameBusyReason: string | null;
}

/** The longest workflow name the blueprint takes. */
const WORKFLOW_NAME_MAX = 120;

export function WorkflowHeader({
  workflows,
  current,
  triggerKind,
  syncStatus,
  readOnlyReason,
  onSelect,
  onRename,
  renameDisabledReason,
  renameBusyReason,
}: WorkflowHeaderProps) {
  const items = workflows.some((wf) => wf.id === current.id) ? workflows : [current, ...workflows];
  const [renaming, setRenaming] = useState<string | null>(null);
  const editing = renaming === current.id && !renameDisabledReason;

  const [busyShown, setBusyShown] = useState(false);

  const finishRename = (next: string | null, how: "enter" | "escape" | "blur"): boolean => {
    const name = next?.trim() ?? "";
    const changed = Boolean(name) && name !== current.name;
    // Story 9.4 review: a name typed while another change saves is kept, with the reason, until it can be sent.
    if (changed && renameBusyReason) {
      setBusyShown(true);
      return false;
    }
    setRenaming(null);
    setBusyShown(false);
    if (changed) onRename(current.id, name);
    // Back on the switcher after Enter or Esc, so the keyboard keeps its place; leaving the field moved focus on purpose.
    if (how !== "blur") requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="workflow-switcher"]')?.focus());
    return true;
  };

  return (
    <CanvasBar label={WORKFLOWS_COPY.barLabel} testId="workflow-bar" className="w-full">
      {editing ? (
        <CanvasNameField
          name={current.name}
          label={WORKFLOWS_COPY.renameField}
          maxLength={WORKFLOW_NAME_MAX}
          onDone={finishRename}
          message={busyShown ? renameBusyReason : null}
          testId="workflow-name-field"
        />
      ) : (
        <CanvasSwitcher
          heading={WORKFLOWS_COPY.switcherHeading}
          prefix={WORKFLOWS_COPY.switcherPrefix}
          icon={FlowArrowIcon}
          items={items.map((wf) => ({ id: wf.id, name: wf.name }))}
          current={current.id}
          onSelect={onSelect}
          actions={[
            {
              label: WORKFLOWS_COPY.rename,
              icon: PencilSimpleIcon,
              testId: "workflow-rename",
              onSelect: () => setRenaming(current.id),
              ...(renameDisabledReason ? { disabledReason: renameDisabledReason } : {}),
            },
          ]}
          testId="workflow-switcher"
        />
      )}
      <CanvasBarFact icon={LightningIcon} testId="workflow-trigger-tag">
        {triggerTagText(triggerKind)}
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
