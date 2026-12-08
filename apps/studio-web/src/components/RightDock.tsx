import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useStudioStore } from "../store.ts";
import { SameObjectConflictCard } from "./HistoryAndLedgerView.tsx";

export function RightDock() {
  const open = useStudioStore((s) => s.rightDockOpen);
  const selection = useStudioStore((s) => s.selection);
  const projectState = useStudioStore((s) => s.projectState);
  const revisions = useStudioStore((s) => s.revisions);
  const toggleRightDock = useStudioStore((s) => s.toggleRightDock);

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
      return (
        <div data-testid="inspector-workflow-detail" className="space-y-3 text-xs">
          <h3 className="text-sm font-bold text-text-primary">{wf.name}</h3>
          <div className="font-mono text-[11px] text-text-muted">ID: {wf.id}</div>
          <div className="text-text-secondary">
            Nodes: {wf.nodes.length} · Edges: {wf.edges.length}
          </div>
        </div>
      );
    }

    // Story 9.3: a step's inspector is the Workflows page's own (src/pages/workflows/inspector.tsx); the shell does not
    // mount this dock there.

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
          {/* Story 10.12: a table opens on the Data page (its routes and SQL are on the API tab), so the dock shows only
              a conflict on it. */}
          {!selection ? (
            <div data-testid="inspector-empty" className="p-4 rounded bg-surface-base border border-border text-text-muted text-xs text-center">
              Select a table, workflow or revision to inspect its read-only configuration and schema.
            </div>
          ) : (
            renderWorkflowOrNodeInspector()
          )}
        </div>
      </div>
    </aside>
  );
}
