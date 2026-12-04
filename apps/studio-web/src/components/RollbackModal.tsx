import { useCallback, useEffect, useRef, useState } from "react";
import { rollbackProjectEnvironment } from "../api.ts";
import { useCan } from "../data/permissions.ts";
import type { DeployPlanPayload, EnvironmentDeploymentRecordPayload, ProjectDeployEnvironmentRecord, RollbackReviewPayload } from "../api.ts";
import { UpgradeAcknowledgement, majorUpgradesOf, mergeAcknowledgements } from "./UpgradeAcknowledgement.tsx";
import type { MajorUpgrade } from "./UpgradeAcknowledgement.tsx";

export interface RollbackModalProps {
  open: boolean;
  projectSlug: string;
  orgId: string;
  envName: "preview" | "production";
  targetDeployment: EnvironmentDeploymentRecordPayload | null;
  currentDeployment?: EnvironmentDeploymentRecordPayload | null;
  onClose: () => void;
  onRolledBack?: (result: {
    deployId?: string;
    rollbackFromDeploymentId: string | null;
    targetDeploymentId: string;
    revision?: number;
    buildHash?: string;
    environment?: ProjectDeployEnvironmentRecord;
  }) => void;
}

export function RollbackModal({ open, projectSlug, orgId, envName, targetDeployment, currentDeployment, onClose, onRolledBack }: RollbackModalProps) {
  // Story 7.10 (AD-13): asked again while the dialog is open, so a role taken away mid-review disables the confirm.
  const rollbackGate = useCan("rollback");
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [plan, setPlan] = useState<DeployPlanPayload | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Story 6.4: what the rollback does to the data (code only by default), and the owner's opt-in data restore: a
  // separate checkbox, then the environment's name typed to confirm the loss window.
  const [review, setReview] = useState<RollbackReviewPayload | null>(null);
  const [restoreData, setRestoreData] = useState(false);
  const [typedConfirmation, setTypedConfirmation] = useState("");
  const [executing, setExecuting] = useState(false);
  const [rolledBackSuccess, setRolledBackSuccess] = useState<{
    deployId?: string;
    rollbackFromDeploymentId: string | null;
    revision?: number;
    buildHash?: string;
    statusMessage?: string;
    dataRestored: boolean;
  } | null>(null);
  // Story 6.2: a rollback that moves a brick forward across a major (a roll forward) needs the same acknowledgement as a
  // deploy. The majors refused, the acknowledgements sent, the boxes checked now, and whether the refusal was the dry run.
  const [pendingMajors, setPendingMajors] = useState<MajorUpgrade[]>([]);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [ackChecked, setAckChecked] = useState<string[]>([]);
  const [refusedDryRun, setRefusedDryRun] = useState(true);
  // Each dry run gets a number; an answer to any but the latest one (the dialog's first review, a review after an
  // acknowledgement, or one for a target or project since replaced) is dropped. Closing the dialog drops them all.
  const dryRunRequest = useRef(0);
  // After an acknowledgement's request settles, focus moves to what is still there (see the effect below).
  const [focusAfterAck, setFocusAfterAck] = useState(false);
  const ackHeadingRef = useRef<HTMLHeadingElement>(null);
  const ackBannerRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  const runDryRun = useCallback(
    (acknowledgeUpgrades: string[]) => {
      if (!targetDeployment || !projectSlug) return;
      const request = ++dryRunRequest.current;
      const isCancelled = () => request !== dryRunRequest.current;
      setLoadingPlan(true);
      setErrorMessage(null);
      void rollbackProjectEnvironment(projectSlug, envName, {
        targetDeploymentId: targetDeployment.deployId,
        dryRun: true,
        orgId,
        ...(acknowledgeUpgrades.length > 0 ? { acknowledgeUpgrades } : {}),
      })
        .then((res) => {
          if (isCancelled()) return;
          if (res.ok) {
            setPlan(res.plan);
            setReview(res.rollback ?? null);
            setPendingMajors([]);
          } else {
            setErrorMessage(res.error.message);
            if (res.plan) {
              setPlan(res.plan);
            }
            if (res.rollback) setReview(res.rollback);
            setPendingMajors(majorUpgradesOf(res.error));
            setRefusedDryRun(true);
          }
        })
        .catch((err) => {
          if (!isCancelled()) {
            setErrorMessage(err instanceof Error ? err.message : "Failed to load rollback diff plan");
          }
        })
        .finally(() => {
          if (!isCancelled()) {
            setLoadingPlan(false);
          }
        });
    },
    [projectSlug, orgId, envName, targetDeployment],
  );

  useEffect(() => {
    if (!open || !targetDeployment || !projectSlug) return;
    setReview(null);
    setRestoreData(false);
    setTypedConfirmation("");
    setRolledBackSuccess(null);
    setPendingMajors([]);
    setAcknowledged([]);
    setAckChecked([]);
    setFocusAfterAck(false);
    runDryRun([]);
    return () => {
      dryRunRequest.current += 1;
    };
  }, [open, projectSlug, targetDeployment, runDryRun]);

  // Story 6.2: once an acknowledgement's request settles, focus goes to what is there now: the panel's heading when a
  // brick is still refused, else the acknowledged banner (or the cancel button).
  useEffect(() => {
    if (!focusAfterAck || loadingPlan || executing) return;
    setFocusAfterAck(false);
    const target = pendingMajors.length > 0 ? ackHeadingRef.current : (ackBannerRef.current ?? cancelButtonRef.current);
    target?.focus();
  }, [focusAfterAck, loadingPlan, executing, pendingMajors.length]);

  if (!open || !targetDeployment) return null;

  // Story 6.4: code only unless a migration since the target is not purely additive; a data restore needs its bookmark
  // and the environment's name typed.
  const dataRestore = review?.dataRestore ?? null;
  const restoreAvailable = dataRestore?.available === true;
  const codeOnlyAllowed = review?.schema.codeOnlyAllowed ?? true;
  // Story 6.4 review: the target needs migrations the database does not have: no rollback runs (deploy forward instead)
  const rollbackAllowed = review?.schema.rollbackAllowed !== false;
  const restoreConfirmed = restoreData && restoreAvailable && typedConfirmation.trim() === envName;
  const canSend = rollbackGate.allowed && !loadingPlan && !executing && rollbackAllowed && (restoreData ? restoreConfirmed : codeOnlyAllowed);
  const canConfirm = canSend && pendingMajors.length === 0;
  // Why the confirm button is disabled, said next to it (and read with it by a screen reader).
  const confirmBlockedReason = rolledBackSuccess
    ? null
    : !rollbackGate.allowed
      ? rollbackGate.reason
      : loadingPlan || executing
        ? null
        : !rollbackAllowed
          ? "This rollback is refused: the target deployment needs migrations this database does not have. Deploy that revision forward instead."
          : pendingMajors.length > 0
            ? "Acknowledge the major upgrades above first."
            : restoreData && !restoreConfirmed
              ? `Type ${envName} in the confirmation field to enable the data restore.`
              : !restoreData && !codeOnlyAllowed
                ? "The code-only rollback is refused (see above): tick Restore the data too to roll back."
                : null;
  const confirmReasonId = `rollback-confirm-reason-${envName}`;

  /** `acknowledging`: sent from the acknowledgement confirm, so the majors it answers are still listed as pending. */
  const handleConfirmRollback = async (acknowledgeUpgrades: string[] = acknowledged, acknowledging = false) => {
    if (!(acknowledging ? canSend : canConfirm)) return;
    setExecuting(true);
    setErrorMessage(null);
    try {
      const res = await rollbackProjectEnvironment(projectSlug, envName, {
        targetDeploymentId: targetDeployment.deployId,
        ...(restoreData ? { restoreData: true, confirmDataLoss: typedConfirmation.trim() } : {}),
        orgId,
        ...(acknowledgeUpgrades.length > 0 ? { acknowledgeUpgrades } : {}),
      });

      if (!res.ok) {
        setErrorMessage(res.error.message);
        if (res.plan) {
          setPlan(res.plan);
        }
        if (res.rollback) setReview(res.rollback);
        // Story 6.2: refused for a major nobody acknowledged: show which; the confirm sends this rollback again.
        setPendingMajors(majorUpgradesOf(res.error));
        setRefusedDryRun(false);
        return;
      }
      setPendingMajors([]);

      setRolledBackSuccess({
        deployId: res.deployId,
        rollbackFromDeploymentId: res.rollbackFromDeploymentId,
        revision: res.revision ?? targetDeployment.revision,
        buildHash: res.buildHash ?? targetDeployment.buildHash,
        statusMessage: res.statusMessage ?? `Rolled back to r${targetDeployment.revision}`,
        dataRestored: res.restoreData?.restored === true,
      });
      onRolledBack?.({
        deployId: res.deployId,
        rollbackFromDeploymentId: res.rollbackFromDeploymentId,
        targetDeploymentId: targetDeployment.deployId,
        revision: res.revision ?? targetDeployment.revision,
        buildHash: res.buildHash ?? targetDeployment.buildHash,
        environment: res.environment,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to execute rollback");
    } finally {
      setExecuting(false);
    }
  };

  /** Story 6.2: the acknowledgement confirm: the refused dry run or rollback again, with every acknowledgement so far. */
  const handleAcknowledgeUpgrades = () => {
    const next = mergeAcknowledgements(acknowledged, ackChecked);
    setAcknowledged(next);
    setAckChecked([]);
    setFocusAfterAck(true);
    if (refusedDryRun) {
      runDryRun(next);
    } else {
      void handleConfirmRollback(next, true);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Roll back ${envName} environment`}
      data-testid="rollback-confirmation-modal"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="w-full max-w-2xl rounded-lg bg-surface-raised border border-border-strong p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
              <span>↶</span>
              <span>
                Roll back {envName} to {targetDeployment.versionLabel} (r
                {targetDeployment.revision})
              </span>
            </h2>
            <p className="text-xs text-text-secondary mt-1">
              Redeploys cached build{" "}
              <code data-testid="rollback-target-build-hash" className="font-mono text-amber-300">
                {targetDeployment.buildHash.slice(0, 14)}
              </code>{" "}
              and restores workflow graphs &amp; schedules without rebuilding from scratch.
            </p>
          </div>
          <button
            type="button"
            data-testid="close-rollback-modal"
            onClick={onClose}
            className="px-2 py-1 rounded bg-surface-control hover:bg-slate-700 text-xs text-text-secondary"
          >
            ✕
          </button>
        </div>

        {/* Version transition summary */}
        <div
          data-testid="rollback-diff-summary"
          className="p-3 rounded bg-surface-base border border-border flex items-center justify-between gap-3 flex-wrap text-xs"
        >
          <div className="space-y-0.5">
            <div className="text-text-muted">Currently Deployed</div>
            <div className="font-mono font-semibold text-text-primary">
              {currentDeployment
                ? `${currentDeployment.versionLabel} · r${currentDeployment.revision} (${currentDeployment.buildHash.slice(0, 10)})`
                : "Current active deployment"}
            </div>
          </div>
          <span className="text-amber-300 font-bold">→ Roll back to →</span>
          <div className="space-y-0.5">
            <div className="text-text-muted">Target Historical Deployment</div>
            <div data-testid="rollback-target-summary" className="font-mono font-semibold text-emerald-300">
              {targetDeployment.versionLabel} · r{targetDeployment.revision} ({targetDeployment.buildHash.slice(0, 10)})
            </div>
          </div>
        </div>

        {loadingPlan && (
          <div data-testid="rollback-plan-loading" className="p-4 rounded bg-surface-base border border-border text-xs text-text-secondary">
            Computing rollback diff against current {envName} state…
          </div>
        )}

        {errorMessage && (
          <div role="alert" data-testid="rollback-error-banner" className="p-3 rounded bg-rose-950/80 border border-rose-700 text-rose-200 text-xs">
            ✕ {errorMessage}
          </div>
        )}

        <UpgradeAcknowledgement
          upgrades={pendingMajors}
          acknowledged={acknowledged}
          checked={ackChecked}
          onToggle={(key, on) => setAckChecked((prev) => (on ? mergeAcknowledgements(prev, [key]) : prev.filter((k) => k !== key)))}
          onConfirm={handleAcknowledgeUpgrades}
          busy={loadingPlan || executing}
          confirmLabel={refusedDryRun ? "Acknowledge and review the rollback again" : "Acknowledge and roll back"}
          testIdPrefix="rollback"
          headingRef={ackHeadingRef}
        />

        {pendingMajors.length === 0 && acknowledged.length > 0 && plan && (
          <div
            ref={ackBannerRef}
            tabIndex={-1}
            data-testid="rollback-acknowledged-upgrades"
            className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 text-xs text-amber-200 font-mono"
          >
            Major upgrades acknowledged for this rollback: {acknowledged.join(", ")}
          </div>
        )}

        {plan && (
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div data-testid="rollback-worker-diff-card" className="p-3 rounded bg-surface-base border border-border space-y-1">
                <div className="font-semibold text-text-primary flex items-center justify-between">
                  <span>Worker Bundle ({plan.worker.scriptName})</span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">Cached Build Reused</span>
                </div>
                <div className="font-mono text-[11px] text-text-secondary">
                  Code: {(plan.worker.currentCodeHash ?? "none").slice(0, 10)} → {(plan.worker.nextCodeHash ?? targetDeployment.codeHash).slice(0, 10)}
                </div>
                <div className="font-mono text-[11px] text-text-secondary">
                  Graph: {(plan.worker.currentGraphHash ?? "none").slice(0, 10)} → {(plan.worker.nextGraphHash ?? targetDeployment.graphHash).slice(0, 10)}
                </div>
              </div>

              <div data-testid="rollback-workflows-diff-card" className="p-3 rounded bg-surface-base border border-border space-y-1">
                <div className="font-semibold text-text-primary">Workflows &amp; Schedules ({plan.d1.databaseName})</div>
                <div className="text-text-secondary">
                  Workflows: {plan.workflows.length === 0 ? "0 workflows" : plan.workflows.map((w) => `${w.workflowName} (${w.action})`).join(", ")}
                </div>
                <div className="text-text-secondary">
                  Cron schedules: {plan.cronTriggers.currentCrons.length} → {plan.cronTriggers.nextCrons.length}
                </div>
              </div>
            </div>
          </div>
        )}

        {plan && (
          <RollbackDataPanel
            envName={envName}
            review={review}
            restoreData={restoreData}
            typed={typedConfirmation}
            busy={loadingPlan || executing}
            onRestoreData={(on) => {
              setRestoreData(on);
              if (!on) setTypedConfirmation("");
            }}
            onTyped={setTypedConfirmation}
          />
        )}

        {rolledBackSuccess && (
          <div data-testid="rollback-success-banner" className="p-3 rounded bg-emerald-950/80 border border-emerald-600 text-emerald-200 text-xs space-y-1">
            <div className="font-bold">
              ✓ {rolledBackSuccess.statusMessage} (Cached artifact <code className="font-mono">{rolledBackSuccess.buildHash?.slice(0, 12)}</code>)
            </div>
            <div data-testid="rollback-success-data" className="text-[11px]">
              {rolledBackSuccess.dataRestored ? "The data was restored to the snapshot." : "Code only: the data was kept."}
            </div>
            {rolledBackSuccess.rollbackFromDeploymentId && (
              <div className="font-mono text-[11px] text-emerald-300">
                Recorded new deployment {rolledBackSuccess.deployId} (rolled back from {rolledBackSuccess.rollbackFromDeploymentId})
              </div>
            )}
          </div>
        )}

        {confirmBlockedReason && (
          <p id={confirmReasonId} data-testid="rollback-confirm-reason" className="text-xs text-text-secondary text-right">
            {confirmBlockedReason}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
          <button
            type="button"
            ref={cancelButtonRef}
            data-testid="cancel-rollback-button"
            onClick={onClose}
            className="px-3 py-1.5 rounded bg-surface-control border border-border text-xs text-text-secondary"
          >
            {rolledBackSuccess ? "Close" : "Cancel"}
          </button>
          {!rolledBackSuccess && (
            <button
              type="button"
              data-testid="confirm-rollback-button"
              disabled={!canConfirm}
              aria-describedby={confirmBlockedReason ? confirmReasonId : undefined}
              onClick={() => void handleConfirmRollback()}
              className="px-3.5 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {executing
                ? "Rolling back…"
                : restoreData
                  ? `Roll back code and restore data to ${targetDeployment.versionLabel} (r${targetDeployment.revision})`
                  : `Confirm Rollback to ${targetDeployment.versionLabel} (r${targetDeployment.revision})`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Story 6.4: what the rollback does to the data. The code goes back by default and the data is kept (older code runs on
 * the current schema, which only grew). Restoring the data is opt-in: a separate checkbox shows the loss window in plain
 * words, and the environment's name must be typed to confirm. With no restore point, or one past D1 Time Travel's
 * retention, the restore is unavailable and says why; the code-only rollback is still offered.
 */
function RollbackDataPanel({
  envName,
  review,
  restoreData,
  typed,
  busy,
  onRestoreData,
  onTyped,
}: {
  envName: "preview" | "production";
  review: RollbackReviewPayload | null;
  restoreData: boolean;
  typed: string;
  busy: boolean;
  onRestoreData: (on: boolean) => void;
  onTyped: (value: string) => void;
}) {
  const schema = review?.schema ?? null;
  const dataRestore = review?.dataRestore ?? null;
  const blocking = schema?.migrationsSinceTarget.filter((m) => !m.additive) ?? [];
  const confirmId = `rollback-confirm-data-${envName}`;
  const lossId = `rollback-data-loss-window-${envName}`;
  // Story 6.4 review: ticking the restore moves focus to the confirmation field it reveals.
  const confirmRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (restoreData) confirmRef.current?.focus();
  }, [restoreData]);
  // the time and "how long ago" are worked out now, from the bookmark's time (never a stale server sentence)
  const restoreWindow = dataRestore?.available ? describeRestoreWindow(dataRestore.takenAt) : null;
  return (
    <div className="space-y-3 text-xs">
      <section
        aria-labelledby={`rollback-code-heading-${envName}`}
        data-testid="rollback-code-only-card"
        className="p-3 rounded bg-surface-base border border-border space-y-1.5"
      >
        <h3 id={`rollback-code-heading-${envName}`} className="font-semibold text-text-primary">
          Code rollback {schema?.codeOnlyAllowed === false ? "(refused on its own)" : "(default): the data is kept"}
        </h3>
        <p data-testid="rollback-schema-note" className="text-text-secondary">
          {schema?.note ?? "The previous build goes back; no migration runs and the data is kept as it is."}
        </p>
        {blocking.length > 0 && (
          <ul data-testid="rollback-non-additive-migrations" className="list-disc list-inside font-mono text-[11px] text-amber-200">
            {blocking.map((m) => (
              <li key={m.name}>
                {m.name}: {m.reason}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-labelledby={`rollback-data-heading-${envName}`}
        data-testid="rollback-data-restore"
        className="p-3 rounded bg-surface-base border border-border space-y-2"
      >
        <h3 id={`rollback-data-heading-${envName}`} className="font-semibold text-text-primary">
          Restore the data too (opt-in)
        </h3>
        {dataRestore === null && (
          <p className="text-text-secondary">Studio did not say whether the data can be restored; this rollback restores the code only.</p>
        )}
        {dataRestore && !dataRestore.available && (
          <p data-testid="rollback-data-restore-unavailable" className="text-text-secondary">
            Data restore is unavailable: {dataRestore.reason} {schema?.codeOnlyAllowed === false ? "" : "The code-only rollback is offered instead."}
          </p>
        )}
        {dataRestore?.available && (
          <>
            <label className="flex items-start gap-2 cursor-pointer text-text-primary">
              <input
                type="checkbox"
                data-testid="rollback-restore-data-checkbox"
                checked={restoreData}
                disabled={busy}
                onChange={(e) => onRestoreData(e.target.checked)}
                aria-describedby={lossId}
                className="mt-0.5 rounded border-amber-500"
              />
              <span>
                Also restore the data to the snapshot taken at {restoreWindow?.when} ({restoreWindow?.ago})
              </span>
            </label>
            <p id={lossId} data-testid="rollback-data-loss-window" className="p-2 rounded bg-amber-950/70 border border-amber-600/70 text-amber-100">
              {restoreWindow?.sentence}
            </p>
            {dataRestore.retentionWarning && (
              <p data-testid="rollback-data-retention-warning" className="text-amber-200">
                {dataRestore.retentionWarning}
              </p>
            )}
            {restoreData && (
              <div className="space-y-1">
                <label htmlFor={confirmId} className="block font-semibold text-text-primary">
                  Type {envName} to confirm the data restore
                </label>
                <input
                  id={confirmId}
                  ref={confirmRef}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-testid="rollback-confirm-data-input"
                  value={typed}
                  disabled={busy}
                  onChange={(e) => onTyped(e.target.value)}
                  aria-describedby={lossId}
                  className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-text-primary"
                />
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Story 6.4 review: a restore point's time for people ("14:02 UTC on 30 Nov 2026"), how long ago that is now, and the
 * loss-window sentence, worked out when shown (the dialog and the pending approval), never copied from an older answer.
 */
export function describeRestoreWindow(takenAt: string, now: number = Date.now()): { when: string; ago: string; sentence: string } {
  const at = new Date(takenAt);
  if (Number.isNaN(at.getTime())) return { when: takenAt, ago: "time unknown", sentence: `Restoring data loses every write made since ${takenAt}.` };
  const pad = (n: number) => String(n).padStart(2, "0");
  const when = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC on ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
  const minutes = Math.max(0, Math.floor((now - at.getTime()) / 60_000));
  const hours = Math.round(minutes / 60);
  const ago =
    minutes < 1
      ? "less than a minute ago"
      : minutes < 90
        ? `about ${minutes} minute${minutes === 1 ? "" : "s"} ago`
        : hours < 48
          ? `about ${hours} hours ago`
          : `about ${Math.round(hours / 24)} days ago`;
  return { when, ago, sentence: `Restoring data loses every write made since ${when} (${ago}).` };
}
