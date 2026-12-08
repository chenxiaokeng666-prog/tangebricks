import { useMemo } from "react";
import { useCan } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import { computeBrickDisableImpact } from "../types.ts";
import { ImportApiDialog } from "./ImportApiDialog.tsx";

// The legacy Bricks dialogs: the turn-off modal (dependent bricks and workflows) and the Import API dialog. Story 10.1
// moved the Bricks page to src/pages/bricks, which opens these from its cards and header until stories 10.3 and 10.6
// replace them with sheets (10.2 replaced the turn-on modal with the shared turn-on sheet). AD-13: each one checks the
// role again where it opens, and shows nothing to a person who may not use it.

export interface BrickLegacyDialogsProps {
  /** The brick whose turn-off modal is open. */
  disableBrickId: string | null;
  /** The project the Import API dialog imports into, while it is open. */
  importProject: string | null;
  onCloseDisable: () => void;
  onCloseImport: () => void;
}

export function BrickLegacyDialogs({ disableBrickId, importProject, onCloseDisable, onCloseImport }: BrickLegacyDialogsProps) {
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const isMutating = useStudioStore((s) => s.isMutating);
  const commitOps = useStudioStore((s) => s.commitOps);
  const editGate = useCan("edit_blueprint");
  const importGate = useCan("import_api");
  const disableImpact = useMemo(() => {
    if (!disableBrickId || !editGate.allowed) return null;
    return computeBrickDisableImpact(disableBrickId, projectState, catalog);
  }, [disableBrickId, editGate.allowed, projectState, catalog]);

  const handleConfirmDisable = async () => {
    if (!disableImpact) return;

    const stamp = Date.now();
    const ops: Array<Record<string, unknown>> = [];

    if (projectState?.identity === disableImpact.brickId) {
      ops.push({
        opId: `reset-identity-${stamp}`,
        type: "set_identity",
        identity: "stub",
      });
    }

    for (const dep of disableImpact.dependentBricks) {
      ops.push({
        opId: `remove-dep-${dep.brickId}-${stamp}`,
        type: "remove_brick",
        brickId: dep.brickId,
      });
    }

    ops.push({
      opId: `remove-${disableImpact.brickId}-${stamp}`,
      type: "remove_brick",
      brickId: disableImpact.brickId,
    });

    const res = await commitOps(ops, `Disable ${disableImpact.brickId}`);
    if (res.ok) {
      onCloseDisable();
    }
  };

  return (
    <>
      {importProject && importGate.allowed ? <ImportApiDialog project={importProject} onClose={onCloseImport} /> : null}

      {/* Disable / Remove Brick Impact Modal */}
      {disableImpact && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Turn off ${disableImpact.manifest.ui?.displayName ?? disableImpact.brickId}`}
          data-testid="brick-disable-modal"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-lg bg-surface-raised border border-border-strong p-5 space-y-4 text-xs shadow-xl">
            <div>
              <h3 className="text-sm font-bold text-text-primary">Turn off {disableImpact.manifest.ui?.displayName ?? disableImpact.brickId}?</h3>
              <div className="font-mono text-[11px] text-text-muted mt-0.5">{disableImpact.brickId}</div>
            </div>

            <div data-testid="brick-disable-dependents" className="p-3 rounded bg-surface-base border border-border space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Dependent Bricks Impact</div>
              {disableImpact.dependentBricks.length === 0 ? (
                <div className="text-emerald-400">✓ No other enabled bricks depend exclusively on this brick.</div>
              ) : (
                <div className="space-y-1 text-amber-300">
                  <div className="font-semibold">Turning off {disableImpact.brickId} will also turn off dependent bricks:</div>
                  <ul className="font-mono text-[11px] space-y-1">
                    {disableImpact.dependentBricks.map((d) => (
                      <li key={d.brickId} data-testid={`brick-disable-dep-${d.brickId}`}>
                        - {d.brickId} (requires {d.requiredCapability})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div data-testid="brick-disable-workflows" className="p-3 rounded bg-surface-base border border-border space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Workflow Impact</div>
              {disableImpact.dependentWorkflows.length === 0 ? (
                <div className="text-emerald-400">✓ No workflows currently use {disableImpact.brickId} nodes.</div>
              ) : (
                <div className="space-y-1 text-amber-300">
                  <div className="font-semibold">Workflows referencing {disableImpact.brickId} nodes:</div>
                  <ul className="font-mono text-[11px] space-y-1">
                    {disableImpact.dependentWorkflows.map((w) => (
                      <li key={w.workflowId} data-testid={`brick-disable-wf-${w.workflowId}`}>
                        - {w.workflowName} ({w.workflowId}): nodes [{w.nodeIds.join(", ")}]
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                data-testid="brick-disable-cancel"
                onClick={onCloseDisable}
                className="px-3 py-1.5 rounded bg-surface-control border border-border-strong text-text-secondary hover:text-text-primary font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="brick-disable-confirm"
                disabled={isMutating}
                onClick={() => void handleConfirmDisable()}
                className="px-3 py-1.5 rounded bg-rose-500 text-slate-950 font-bold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isMutating ? "Turning off…" : "Confirm & Turn off"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
