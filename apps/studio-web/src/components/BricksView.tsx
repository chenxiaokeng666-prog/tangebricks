import { useMemo, useState } from "react";
import { useCan } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import { computeBrickDisableImpact, computeBrickEnablePreview } from "../types.ts";
import { MaturityBadge } from "./Badges.tsx";
import { ImportApiDialog } from "./ImportApiDialog.tsx";
import { plainMaturityReason } from "./tier-blockers.ts";

// The legacy Bricks dialogs: the turn-on modal (dependency preview, conflicts, what the brick adds, the experimental
// confirm), the turn-off modal (dependent bricks and workflows) and the Import API dialog. Story 10.1 moved the Bricks
// page to src/pages/bricks, which opens these from its cards and header until stories 10.2, 10.3 and 10.6 replace them
// with sheets. AD-13: each one checks the role again where it opens, and shows nothing to a person who may not use it.

export interface BrickLegacyDialogsProps {
  /** The brick whose turn-on modal is open. */
  enableBrickId: string | null;
  /** The brick whose turn-off modal is open. */
  disableBrickId: string | null;
  /** The project the Import API dialog imports into, while it is open. */
  importProject: string | null;
  /** Closes the turn-on modal; `turnedOn` is the brick when it was turned on. */
  onCloseEnable: (turnedOn: string | null) => void;
  onCloseDisable: () => void;
  onCloseImport: () => void;
}

export function BrickLegacyDialogs({ enableBrickId, disableBrickId, importProject, onCloseEnable, onCloseDisable, onCloseImport }: BrickLegacyDialogsProps) {
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const isMutating = useStudioStore((s) => s.isMutating);
  const commitOps = useStudioStore((s) => s.commitOps);
  const editGate = useCan("edit_blueprint");
  const importGate = useCan("import_api");
  const [experimentalConfirmed, setExperimentalConfirmed] = useState(false);

  const enablePreview = useMemo(() => {
    if (!enableBrickId || !editGate.allowed) return null;
    return computeBrickEnablePreview(enableBrickId, projectState, catalog);
  }, [enableBrickId, editGate.allowed, projectState, catalog]);

  const disableImpact = useMemo(() => {
    if (!disableBrickId || !editGate.allowed) return null;
    return computeBrickDisableImpact(disableBrickId, projectState, catalog);
  }, [disableBrickId, editGate.allowed, projectState, catalog]);

  const handleConfirmEnable = async () => {
    if (!enablePreview || enablePreview.conflicts.length > 0) return;
    if (enablePreview.isExperimental && !experimentalConfirmed) return;

    const stamp = Date.now();
    const ops: Array<Record<string, unknown>> = [];

    for (const provider of enablePreview.missingProviders) {
      ops.push({
        opId: `enable-${provider.brickId}-${stamp}`,
        type: "enable_brick",
        brickId: provider.brickId,
        config: {},
      });
    }

    ops.push({
      opId: `enable-${enablePreview.brickId}-${stamp}`,
      type: "enable_brick",
      brickId: enablePreview.brickId,
      config: {},
    });

    if (
      enablePreview.manifest.provides.includes("user-identity") &&
      enablePreview.manifest.worker?.guard?.capability === "user-identity" &&
      (projectState?.identity ?? "stub") === "stub"
    ) {
      ops.push({
        opId: `set-identity-${enablePreview.brickId}-${stamp}`,
        type: "set_identity",
        identity: enablePreview.brickId,
      });
    }

    const res = await commitOps(
      ops,
      enablePreview.missingProviders.length > 0
        ? `Enable ${enablePreview.brickId} (+ ${enablePreview.missingProviders.map((p) => p.brickId).join(", ")})`
        : `Enable ${enablePreview.brickId}`,
    );
    if (res.ok) {
      setExperimentalConfirmed(false);
      onCloseEnable(enablePreview.brickId);
    }
  };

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

      {/* Dependency & Impact Preview Modal (Enable Brick) */}
      {enablePreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Turn on ${enablePreview.manifest.ui?.displayName ?? enablePreview.brickId}`}
          data-testid="brick-enable-modal"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-lg bg-surface-raised border border-border-strong p-5 space-y-4 text-xs shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-text-primary">Turn on {enablePreview.manifest.ui?.displayName ?? enablePreview.brickId}</h3>
                <div className="font-mono text-[11px] text-text-muted mt-0.5">{enablePreview.brickId}</div>
              </div>
              <MaturityBadge
                testId="brick-enable-modal-maturity"
                tier={enablePreview.manifest.ui?.maturity}
                derivedTier={enablePreview.manifest.ui?.derivedTier}
                blockers={enablePreview.manifest.ui?.blockers}
                evidence={enablePreview.manifest.ui?.evidence}
                reason={enablePreview.maturityReason}
              />
            </div>

            {enablePreview.manifest.ui?.summary && <p className="text-text-secondary">{enablePreview.manifest.ui.summary}</p>}

            {/* Transitive Required Providers */}
            <div data-testid="brick-enable-requires" className="p-3 rounded bg-surface-base border border-border space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Dependency Preview</div>
              {enablePreview.missingProviders.length === 0 ? (
                <div className="text-emerald-400">✓ All required capabilities are already satisfied.</div>
              ) : (
                <div className="space-y-1">
                  <div className="text-amber-300 font-semibold">
                    Also turns on: {enablePreview.missingProviders.map((p) => `${p.brickId} (required)`).join(", ")}
                  </div>
                  <ul className="space-y-1 text-text-secondary font-mono text-[11px]">
                    {enablePreview.missingProviders.map((p) => (
                      <li key={p.brickId} data-testid={`brick-enable-req-${p.brickId}`}>
                        + {p.brickId} ({p.displayName}) — provides {p.providesCapability}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Conflicts */}
            {enablePreview.conflicts.length > 0 && (
              <div role="alert" data-testid="brick-enable-conflicts" className="p-3 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 space-y-1.5">
                <div className="font-bold text-rose-300">✕ Conflict with enabled brick — cannot turn on:</div>
                <ul className="space-y-1 font-mono text-[11px]">
                  {enablePreview.conflicts.map((c, idx) => (
                    <li key={`${c.brickA}:${c.brickB}:${idx}`}>
                      {c.brickA} × {c.brickB}: {c.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* What this brick adds */}
            <div data-testid="brick-enable-adds" className="p-3 rounded bg-surface-base border border-border space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">What This Brick Adds</div>
              <div>
                <span className="text-text-muted">Migrations: </span>
                <span className="font-mono text-text-secondary">
                  {enablePreview.adds.migrations.length > 0 ? enablePreview.adds.migrations.join(", ") : "None"}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Routes: </span>
                <span className="font-mono text-sky-400">{enablePreview.adds.routes.length > 0 ? enablePreview.adds.routes.join(", ") : "None"}</span>
              </div>
              <div>
                <span className="text-text-muted">Workflow Actions / Triggers: </span>
                <span className="font-mono text-emerald-400">
                  {enablePreview.adds.nodes.length > 0 ? enablePreview.adds.nodes.map((n) => `${n.type} (${n.role})`).join(", ") : "None"}
                </span>
              </div>
            </div>

            {/* Experimental Confirmation Checkbox */}
            {enablePreview.isExperimental && (
              <label
                data-testid="experimental-confirm-box"
                className="flex items-start gap-2.5 p-3 rounded bg-amber-500/10 border border-amber-500/40 text-amber-200 cursor-pointer select-none"
              >
                <input
                  type="checkbox"
                  data-testid="experimental-confirm-checkbox"
                  checked={experimentalConfirmed}
                  onChange={(e) => setExperimentalConfirmed(e.target.checked)}
                  className="mt-0.5 rounded accent-amber-500"
                />
                <span>I understand this brick is experimental: {plainMaturityReason(enablePreview.maturityReason) ?? "Experimental maturity tier"}</span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                data-testid="brick-enable-cancel"
                onClick={() => {
                  onCloseEnable(null);
                  setExperimentalConfirmed(false);
                }}
                className="px-3 py-1.5 rounded bg-surface-control border border-border-strong text-text-secondary hover:text-text-primary font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="brick-enable-confirm"
                disabled={isMutating || enablePreview.conflicts.length > 0 || (enablePreview.isExperimental && !experimentalConfirmed)}
                onClick={() => void handleConfirmEnable()}
                className="px-3 py-1.5 rounded bg-accent text-slate-950 font-bold hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isMutating ? "Turning on…" : "Confirm & Turn on"}
              </button>
            </div>
          </div>
        </div>
      )}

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
