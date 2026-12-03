import { ArrowClockwiseIcon, ArrowCounterClockwiseIcon, RobotIcon, UserIcon } from "@phosphor-icons/react";
import { getActiveRole, useStudioStore } from "../store.ts";
import { Button } from "../ui/button.tsx";
import { Tag } from "../ui/tag.tsx";
import type { Status } from "../ui/tag.tsx";

// Story 7.7: the legacy page toolbar, a strip at the top of the main area for the controls the 2026-12-04 roundtable
// moved out of the top bar until their pages are redesigned. Each behaves exactly as it did in the old top bar.
//
// The list is closed: nothing is added to this strip. Later epics only remove items, as each control moves to its
// page (AGENTS.md, "The legacy page toolbar"):
//   - undo and redo: the canvas and data editing (epics 9 and 10)
//   - Follow AI: the Inbox and the canvas (epics 8 and 9)
//   - sync status: the Overview and Monitor (epics 8 and 11)
//   - presence: the Inbox and the canvas (epics 8 and 9)
// The strip goes away with its last item.

/** The closed list of the strip's items, in order. Later epics remove from it; nothing is added. */
export const LEGACY_PAGE_TOOLBAR_ITEMS = ["undo", "redo", "follow-ai", "sync", "presence"] as const;

const SYNC: Record<string, { status: Status; text: string }> = {
  Live: { status: "ok", text: "Live" },
  "Connecting…": { status: "info", text: "Connecting…" },
};
const OFFLINE = { status: "warn" as const, text: "Offline" };

export function LegacyPageToolbar() {
  const user = useStudioStore((s) => s.user);
  const orgs = useStudioStore((s) => s.orgs);
  const activeOrgId = useStudioStore((s) => s.activeOrgId);
  const revisions = useStudioStore((s) => s.revisions);
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const undoStack = useStudioStore((s) => s.undoStack);
  const redoStack = useStudioStore((s) => s.redoStack);
  const isMutating = useStudioStore((s) => s.isMutating);
  const followAi = useStudioStore((s) => s.followAi);
  const syncStatus = useStudioStore((s) => s.syncStatus);
  const presence = useStudioStore((s) => s.presence);
  const setFollowAi = useStudioStore((s) => s.setFollowAi);
  const undoLastBatch = useStudioStore((s) => s.undoLastBatch);
  const redoLastBatch = useStudioStore((s) => s.redoLastBatch);

  const isViewer = getActiveRole({ orgs, activeOrgId }) === "viewer";
  const canUndo = !isViewer && !isMutating && (undoStack.length > 0 || (revisions.length > 0 && currentRevision > 0));
  const canRedo = !isViewer && !isMutating && redoStack.length > 0;
  const blocked = isViewer ? "Viewers can't change the project" : isMutating ? "Saving the last change" : null;
  const sync = SYNC[syncStatus] ?? OFFLINE;
  const agents = presence.filter((p) => p.kind === "agent");

  return (
    <div role="group" aria-label="Page tools" data-testid="legacy-page-toolbar" className="flex shrink-0 items-center gap-2 border-b border-border-1 px-4 py-1">
      <Button
        variant="ghost"
        size="dense"
        icon={ArrowCounterClockwiseIcon}
        kbd="Ctrl+Z"
        data-testid="undo-button"
        disabled={!canUndo}
        disabledReason={blocked ?? "Nothing to undo"}
        tooltip={undoStack.length > 0 ? `Undo: ${undoStack[undoStack.length - 1]?.summary ?? "last action"} (Ctrl+Z)` : "Undo last revision (Ctrl+Z)"}
        onClick={() => void undoLastBatch()}
      >
        {undoStack.length > 0 ? `Undo (${undoStack.length})` : "Undo"}
      </Button>
      <Button
        variant="ghost"
        size="dense"
        icon={ArrowClockwiseIcon}
        kbd="Ctrl+Shift+Z"
        data-testid="redo-button"
        disabled={!canRedo}
        disabledReason={blocked ?? "Nothing to redo"}
        tooltip={redoStack.length > 0 ? `Redo: ${redoStack[redoStack.length - 1]?.summary ?? "next action"} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
        onClick={() => void redoLastBatch()}
      >
        {redoStack.length > 0 ? `Redo (${redoStack.length})` : "Redo"}
      </Button>
      <Button variant="ghost" size="dense" icon={RobotIcon} aria-pressed={followAi} data-testid="follow-ai-toggle" onClick={() => setFollowAi(!followAi)}>
        {followAi ? "Follow AI: on" : "Follow AI: off"}
      </Button>
      <span data-testid="sync-status-chip" className="ml-auto flex shrink-0">
        <Tag status={sync.status}>{sync.text}</Tag>
      </span>
      <span data-testid="presence-indicator" className="flex min-w-0 items-center gap-3 type-caption text-text-secondary">
        <span className="flex min-w-0 items-center gap-1">
          <UserIcon size={16} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{user?.name || user?.email || "Human"}</span>
        </span>
        {agents.map((agent) => (
          <span key={agent.id} className="flex min-w-0 items-center gap-1">
            <RobotIcon size={16} aria-hidden="true" className="shrink-0 text-status-info" />
            <span className="truncate type-mono">{agent.label}</span>
          </span>
        ))}
      </span>
    </div>
  );
}
