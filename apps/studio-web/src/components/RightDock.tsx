import { ArrowRightIcon, CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { DOCK_TABLE_COPY } from "../copy/data.ts";
import { DOCK_WORKFLOW_COPY } from "../copy/workflows.ts";
import { useStudioStore } from "../store.ts";
import { Button } from "../ui/button.tsx";
import { SameObjectConflictCard } from "./HistoryAndLedgerView.tsx";

export function RightDock() {
  const open = useStudioStore((s) => s.rightDockOpen);
  const selection = useStudioStore((s) => s.selection);
  const projectState = useStudioStore((s) => s.projectState);
  const revisions = useStudioStore((s) => s.revisions);
  const toggleRightDock = useStudioStore((s) => s.toggleRightDock);
  const selectItem = useStudioStore((s) => s.selectItem);

  if (!open) {
    return (
      <aside
        aria-label="Right Dock (Collapsed)"
        data-testid="right-dock-collapsed"
        className="w-10 shrink-0 bg-surface-raised border-l border-border flex flex-col items-center py-3 gap-3"
      >
        <button
          type="button"
          onClick={toggleRightDock}
          aria-label="Expand right dock"
          data-testid="right-dock-toggle"
          title="Expand Right Dock"
          className="p-1.5 rounded bg-surface-control text-text-secondary hover:text-text-primary text-xs"
        >
          {/* Story 8.1: a Phosphor caret, not the "◀" glyph the tells check counts as an emoji on every page */}
          <CaretLeftIcon size={14} aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const renderWorkflowOrNodeInspector = () => {
    if (!selection) return null;
    if (selection.kind === "workflow") {
      const wf = projectState?.workflows.find((w) => w.id === selection.id);
      if (!wf) return <div className="text-xs text-text-muted">Workflow not found.</div>;
      // Story 9.12: a workflow's steps, settings and runs are on the Workflows page (its inspector replaced this dock
      // there, story 9.3), so the dock names it and opens it there, as the table card does for Data.
      return (
        <div data-testid="inspector-workflow-card" className="flex min-w-0 flex-col gap-2 rounded-md elev-1 p-3">
          <span className="type-label text-text-secondary">{DOCK_WORKFLOW_COPY.kind}</span>
          <span className="type-body text-text-primary break-all">{wf.name}</span>
          <p className="type-body text-text-secondary">{DOCK_WORKFLOW_COPY.body}</p>
          <div>
            <Button
              variant="secondary"
              size="dense"
              icon={ArrowRightIcon}
              aria-label={DOCK_WORKFLOW_COPY.openLabel(wf.name)}
              data-testid="inspector-workflow-open"
              onClick={() => selectItem({ kind: "workflow", id: wf.id }, "workflows")}
            >
              {DOCK_WORKFLOW_COPY.open}
            </Button>
          </div>
        </div>
      );
    }

    if (selection.kind === "revision") {
      const rev = revisions.find((r) => String(r.revision) === selection.id);
      if (!rev) return <div className="text-xs text-text-muted">Revision not found.</div>;
      const authorText = rev.author.type === "agent" ? `agent:${rev.author.client ?? rev.author.id}` : `human:${rev.author.id}`;
      return (
        <div data-testid="inspector-revision-detail" className="space-y-3 text-xs">
          <h3 className="text-sm font-bold text-text-primary">Revision #{rev.revision}</h3>
          <div className="font-mono text-[11px] text-text-muted">Author: {authorText}</div>
          <div className="text-text-secondary">{rev.summary ?? "Blueprint revision"}</div>
          <div className="font-mono text-[10px] text-text-muted break-all">Hash: {rev.semanticHash}</div>
        </div>
      );
    }

    return null;
  };

  return (
    <aside aria-label="Right Dock" data-testid="right-dock" className="w-80 shrink-0 bg-surface-raised border-l border-border flex flex-col">
      <div className="h-10 px-3 border-b border-border flex items-center justify-between gap-2">
        {/* Story 8.5: the Inspector is the dock's only panel; the change ledger tab left for Inbox and History */}
        <span className="type-label text-text-primary">Inspector</span>

        <button
          type="button"
          onClick={toggleRightDock}
          aria-label="Collapse right dock"
          data-testid="right-dock-toggle"
          title="Collapse Right Dock"
          className="p-1 rounded bg-surface-control text-text-secondary hover:text-text-primary text-xs"
        >
          <CaretRightIcon size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        <div data-testid="right-dock-inspector-panel" className="space-y-3">
          <SameObjectConflictCard />
          {!selection ? (
            <div data-testid="inspector-empty" className="p-4 rounded bg-surface-base border border-border text-text-muted text-xs text-center">
              Select a workflow or revision to inspect its read-only configuration.
            </div>
          ) : selection.kind === "entity" ? (
            // Story 10.12: a table's records, fields, routes and SQL are on the Data page, so the dock names it and
            // opens it there (the Data page list's own action).
            <div data-testid="inspector-table-card" className="flex min-w-0 flex-col gap-2 rounded-md elev-1 p-3">
              <span className="type-label text-text-secondary">{DOCK_TABLE_COPY.kind}</span>
              <span className="type-mono text-text-primary break-all">{selection.id}</span>
              <p className="type-body text-text-secondary">{DOCK_TABLE_COPY.body}</p>
              <div>
                <Button
                  variant="secondary"
                  size="dense"
                  icon={ArrowRightIcon}
                  aria-label={DOCK_TABLE_COPY.openLabel(selection.id)}
                  data-testid="inspector-table-open"
                  onClick={() => selectItem({ kind: "entity", id: selection.id }, "data")}
                >
                  {DOCK_TABLE_COPY.open}
                </Button>
              </div>
            </div>
          ) : (
            renderWorkflowOrNodeInspector()
          )}
        </div>
      </div>
    </aside>
  );
}
