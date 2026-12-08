import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { useStudioStore } from "../store.ts";
import { formatEntityDdl } from "../types.ts";
import { SameObjectConflictCard } from "./HistoryAndLedgerView.tsx";

export function RightDock() {
  const activeNav = useStudioStore((s) => s.activeNav);
  const open = useStudioStore((s) => s.rightDockOpen);
  const selection = useStudioStore((s) => s.selection);
  const projectState = useStudioStore((s) => s.projectState);
  const revisions = useStudioStore((s) => s.revisions);
  const toggleRightDock = useStudioStore((s) => s.toggleRightDock);

  // Story 10.4: the Bricks page has its own inspector beside the cards (src/pages/bricks/inspector.tsx), so the dock
  // stays off there, and it no longer shows bricks anywhere.
  if (activeNav === "bricks") return null;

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

  const renderEntityInspector = (entityName: string) => {
    const entity = projectState?.entities.find((e) => e.name === entityName);
    if (!entity) {
      return (
        <div className="text-xs text-text-muted">
          Entity <span className="font-mono">{entityName}</span> not found in blueprint.
        </div>
      );
    }

    const ddl = formatEntityDdl(entity);
    const baseRoute = `/api/entities/${entity.name}`;

    return (
      <div data-testid="inspector-entity-detail" className="space-y-4 text-xs">
        <div>
          <h3 className="text-sm font-bold text-text-primary">Entity: {entity.name}</h3>
          <div className="font-mono text-[11px] text-text-muted mt-0.5">
            Table: ent_{entity.name} · {entity.fields.length} fields · workspace_id isolated
          </div>
        </div>

        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Generated REST CRUD Routes</div>
          <ul data-testid="inspector-entity-routes" className="space-y-1 font-mono text-[11px] text-sky-400">
            <li>GET {baseRoute}</li>
            <li>POST {baseRoute}</li>
            <li>GET {baseRoute}/:id</li>
            <li>PATCH {baseRoute}/:id</li>
            <li>DELETE {baseRoute}/:id</li>
          </ul>
        </div>

        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Deterministic SQLite DDL Preview</div>
          <pre
            data-testid="inspector-entity-ddl"
            className="p-2.5 rounded bg-surface-base border border-border font-mono text-[11px] text-emerald-300 overflow-x-auto whitespace-pre-wrap"
          >
            {ddl}
          </pre>
        </div>
      </div>
    );
  };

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
          {!selection ? (
            <div data-testid="inspector-empty" className="p-4 rounded bg-surface-base border border-border text-text-muted text-xs text-center">
              Select a table, workflow or revision to inspect its read-only configuration and schema.
            </div>
          ) : selection.kind === "entity" ? (
            renderEntityInspector(selection.id)
          ) : (
            renderWorkflowOrNodeInspector()
          )}
        </div>
      </div>
    </aside>
  );
}
