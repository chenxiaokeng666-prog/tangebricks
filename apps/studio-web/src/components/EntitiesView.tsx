import { useMemo } from "react";
import { useCan } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import { formatEntityCrudPreview, formatEntityDdl, formatEntityIsolationPreview, takesEntitiesInManifest } from "../types.ts";
import type { EntityDefinition } from "../types.ts";

export interface EntitiesViewProps {
  /** Story 10.7: the Data page's selected table (its path). */
  table: string;
}

/**
 * What is left of the legacy schema designer. Story 10.9 moved its field editing, New table and table removal to the
 * Data page's Fields tab; the tab still mounts this below its field table for the read-only Used by, SQL, routes and
 * isolation panels, until story 10.10 moves them to the API tab.
 */
export function EntitiesView({ table }: EntitiesViewProps) {
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const isMutating = useStudioStore((s) => s.isMutating);
  const canvasVisualDiff = useStudioStore((s) => s.canvasVisualDiff);

  const selectItem = useStudioStore((s) => s.selectItem);
  const commitOps = useStudioStore((s) => s.commitOps);

  // AD-13: changing data tables follows the role helper.
  const editGate = useCan("edit_blueprint");
  const isViewer = !editGate.allowed;

  const entities = useMemo(() => {
    if (!canvasVisualDiff) {
      return projectState?.entities ?? [];
    }
    const toEntities = canvasVisualDiff.toState.entities ?? [];
    const toNames = new Set(toEntities.map((e) => e.name));
    const removedEntities = (canvasVisualDiff.fromState.entities ?? []).filter((e) => !toNames.has(e.name));
    return [...toEntities, ...removedEntities];
  }, [canvasVisualDiff, projectState?.entities]);
  const workflows = projectState?.workflows ?? [];
  const bricks = canvasVisualDiff?.toState.bricks ?? projectState?.bricks ?? [];

  const hasDynamicEntities = useMemo(() => bricks.some((b) => b.id === "dynamic-entities"), [bricks]);

  const activeEntity = useMemo(() => entities.find((e) => e.name === table) ?? null, [entities, table]);

  const usedByRefs = useMemo(() => {
    const refBricks: string[] = [];
    for (const b of bricks) {
      const m = catalog[b.id];
      if (m && takesEntitiesInManifest(m)) {
        refBricks.push(b.id);
      }
    }

    const refWorkflows: Array<{ id: string; name: string }> = [];
    for (const wf of workflows) {
      const touches = wf.nodes.some((node) => node.type.includes(table) || node.data?.entity === table || JSON.stringify(node.data).includes(table));
      if (touches) {
        refWorkflows.push({ id: wf.id, name: wf.name });
      }
    }

    return {
      bricks: refBricks,
      workflows: refWorkflows,
    };
  }, [table, bricks, catalog, workflows]);

  const handleTurnOnDynamicEntities = async () => {
    if (isViewer || isMutating) return;
    const stamp = Date.now();
    const ops: Array<Record<string, unknown>> = [];
    if (!bricks.some((b) => b.id === "multi-workspace")) {
      ops.push({
        opId: `enable-mw-${stamp}`,
        type: "enable_brick",
        brickId: "multi-workspace",
        config: {},
      });
    }
    ops.push({
      opId: `enable-de-${stamp}`,
      type: "enable_brick",
      brickId: "dynamic-entities",
      config: {},
    });
    await commitOps(ops, "Turn on dynamic-entities brick");
  };

  const previewEntity = useMemo<EntityDefinition>(() => activeEntity ?? { name: table, workspaceScoped: true, fields: [] }, [activeEntity, table]);
  const crudPreview = useMemo(() => formatEntityCrudPreview(previewEntity), [previewEntity]);
  const isolationPreview = useMemo(() => formatEntityIsolationPreview(previewEntity), [previewEntity]);
  const ddlPreview = useMemo(() => formatEntityDdl(previewEntity, null), [previewEntity]);

  if (!activeEntity) return null;

  return (
    <div data-testid="entities-designer" className="space-y-6">
      {!hasDynamicEntities && (
        <div
          role="region"
          aria-label="Entity handler brick required"
          data-testid="entity-missing-handler-banner"
          className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="text-amber-200">
            <span className="font-bold">⚠ Entity routes are not mounted yet:</span> Turn on <span className="font-mono font-semibold">dynamic-entities</span> so
            declared tables are served at <span className="font-mono">/api/entities/:entity</span>.
          </div>
          <button
            type="button"
            data-testid="turn-on-dynamic-entities-button"
            disabled={isViewer || isMutating}
            title={editGate.reason ?? undefined}
            onClick={() => void handleTurnOnDynamicEntities()}
            className="px-3 py-1.5 rounded bg-amber-400 text-slate-950 font-bold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Turn on dynamic-entities
          </button>
        </div>
      )}

      {/* "Used by" panel */}
      <div data-testid="entity-used-by-panel" className="p-4 rounded-lg bg-surface-raised border border-border space-y-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">Used By (Bricks & Workflows)</h4>
        <div className="flex flex-wrap gap-2 text-xs">
          {usedByRefs.bricks.map((brickId) => (
            <button
              key={brickId}
              type="button"
              data-testid={`entity-used-by-brick-${brickId}`}
              onClick={() => selectItem({ kind: "brick", id: brickId }, "bricks")}
              className="px-2.5 py-1 rounded bg-surface-control hover:bg-slate-700 border border-border-strong font-mono text-emerald-400"
            >
              ▣ Brick: {brickId}
            </button>
          ))}
          {usedByRefs.workflows.map((wf) => (
            <button
              key={wf.id}
              type="button"
              data-testid={`entity-used-by-workflow-${wf.id}`}
              onClick={() => selectItem({ kind: "workflow", id: wf.id }, "workflows")}
              className="px-2.5 py-1 rounded bg-surface-control hover:bg-slate-700 border border-border-strong font-mono text-sky-300"
            >
              ☍ Workflow: {wf.name} ({wf.id})
            </button>
          ))}
          {usedByRefs.bricks.length === 0 && usedByRefs.workflows.length === 0 && (
            <span className="text-text-muted">No enabled bricks or workflows reference this entity yet.</span>
          )}
        </div>
      </div>

      {/* Live Preview 1: SQLite Migration Preview (CREATE TABLE + ALTER TABLE diff) */}
      <div data-testid="entity-sql-preview-panel" className="p-4 rounded-lg bg-surface-raised border border-border space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">Generated SQLite DDL (workspace_id Scoped)</h4>
          <span className="font-mono text-[11px] text-sky-400">REST CRUD: /api/entities/{previewEntity.name}</span>
        </div>
        <pre
          data-testid="entity-sql-ddl-code"
          className="p-3 rounded bg-surface-base border border-border font-mono text-[11px] text-emerald-300 overflow-x-auto whitespace-pre-wrap"
        >
          {ddlPreview}
        </pre>
      </div>

      {/* Live Preview 2: REST CRUD Routes & JSON Payload Schemas */}
      <div data-testid="entity-crud-routes-preview" className="p-4 rounded-lg bg-surface-raised border border-border space-y-3 text-xs">
        <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">REST CRUD Routes & Request/Response Schema Preview</h4>
        <ul className="space-y-1 font-mono text-[11px] text-sky-400">
          {crudPreview.endpoints.map((ep) => (
            <li key={`${ep.method}:${ep.path}`}>
              <span className="font-bold text-text-primary">{ep.method}</span> {ep.path} <span className="text-text-muted font-sans">— {ep.description}</span>
            </li>
          ))}
        </ul>
        <div className="grid grid-cols-2 gap-3 pt-1">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1">POST / PATCH Body Schema</div>
            <pre
              data-testid="entity-crud-request-schema"
              // Scrollable code block: focusable so keyboard users can scroll it (axe scrollable-region-focusable).
              tabIndex={0}
              role="region"
              aria-label="POST / PATCH body schema"
              className="p-2.5 rounded bg-surface-base border border-border font-mono text-[11px] text-text-secondary overflow-x-auto"
            >
              {JSON.stringify(crudPreview.requestBodySchema, null, 2)}
            </pre>
          </div>
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1">Response Item Schema</div>
            <pre
              data-testid="entity-crud-response-schema"
              // Scrollable code block: focusable so keyboard users can scroll it (axe scrollable-region-focusable).
              tabIndex={0}
              role="region"
              aria-label="Response item schema"
              className="p-2.5 rounded bg-surface-base border border-border font-mono text-[11px] text-text-secondary overflow-x-auto"
            >
              {JSON.stringify(crudPreview.responseItemSchema, null, 2)}
            </pre>
          </div>
        </div>
      </div>

      {/* Live Preview 3: Cross-Workspace Isolation Contract */}
      <div data-testid="entity-isolation-preview" className="p-4 rounded-lg bg-surface-raised border border-border space-y-2 text-xs">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-text-primary">Cross-Workspace Tenant Isolation Preview (AD-7 / C1)</h4>
          <span className="font-mono text-[11px] text-emerald-400">WHERE "workspace_id" = :ctx.workspaceId</span>
        </div>
        <pre
          data-testid="entity-isolation-sql-code"
          className="p-3 rounded bg-surface-base border border-border font-mono text-[11px] text-amber-200 overflow-x-auto whitespace-pre-wrap"
        >
          {isolationPreview}
        </pre>
      </div>
    </div>
  );
}
