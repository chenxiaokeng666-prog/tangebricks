import { useEffect, useId, useRef } from "react";
import type { Ref } from "react";
import type { EnvironmentUpgradesPayload, UpgradeReviewBrickPayload, UpgradeReviewPayload } from "../api.ts";

// Story 6.3: the upgrade review. Before a builder previews an upgrade, Studio shows for each brick whose version moves:
// the version change (and a major's acknowledgement), the brick's release notes for the versions it gains, the
// migrations it adds (a destructive one flagged, and still blocked until confirmed in the deploy plan), and the settings
// that change or need a value. Release notes are plain text from the brick's changelog: rendered as text, never as HTML.

function formatValue(value: unknown): string {
  return value === undefined ? "(none)" : JSON.stringify(value);
}

function settingLine(s: UpgradeReviewBrickPayload["settings"][number]): string {
  switch (s.change) {
    case "added":
      return `added, default ${formatValue(s.to)}`;
    case "removed":
      return `removed (was ${formatValue(s.from)})`;
    case "default-changed":
      return `default changes from ${formatValue(s.from)} to ${formatValue(s.to)}`;
    default:
      return "has no value";
  }
}

/** Whether a major's acknowledgement was given: by the review itself, or by what this dialog already sent. */
function isAcknowledged(brick: UpgradeReviewBrickPayload, acknowledged: readonly string[]): boolean {
  if (!brick.acknowledgement) return false;
  return brick.acknowledgement.acknowledged || acknowledged.includes(brick.acknowledgement.key) || acknowledged.includes(`${brick.id}@${brick.to}`);
}

export interface UpgradeReviewProps {
  review: UpgradeReviewPayload | null | undefined;
  /** Acknowledgements already sent from the surrounding dialog (shown as given). */
  acknowledged?: readonly string[];
  testIdPrefix: string;
  id?: string;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function UpgradeReview({ review, acknowledged = [], testIdPrefix, id, headingRef }: UpgradeReviewProps) {
  const headingId = useId();
  const bricks = review?.bricks ?? [];
  if (bricks.length === 0) return null;
  const p = `${testIdPrefix}-upgrade-review`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      data-testid={p}
      className="p-4 rounded-md bg-surface-raised border border-border-strong text-text-primary space-y-3 text-xs"
    >
      <h4
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="font-bold text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        Upgrade review: {bricks.length} brick{bricks.length === 1 ? "" : "s"} change
      </h4>
      <p className="text-text-secondary">
        What the next deploy changes, brick by brick: read it before you deploy to preview, then promote. Nothing changes until you deploy.
      </p>
      <ul className="space-y-3">
        {bricks.map((b) => {
          const acked = isAcknowledged(b, acknowledged);
          return (
            <li key={b.id} data-testid={`${p}-brick-${b.id}`} className="p-3 rounded bg-surface-base border border-border space-y-2.5">
              <h5 className="font-semibold text-text-primary flex flex-wrap items-center gap-2">
                <span data-testid={`${p}-version-${b.id}`}>
                  <code className="font-mono">{b.id}</code>: {b.from} → {b.to} ({b.kind})
                </span>
                {b.acknowledgement && (
                  <span
                    data-testid={`${p}-ack-${b.id}`}
                    data-acknowledged={acked ? "true" : "false"}
                    className={`px-2 py-0.5 rounded border text-[11px] font-mono ${
                      acked ? "bg-emerald-950 border-emerald-500 text-emerald-200" : "bg-amber-950 border-amber-500 text-amber-100"
                    }`}
                  >
                    {acked ? `Acknowledged (${b.acknowledgement.key})` : `Needs acknowledgement (${b.acknowledgement.key})`}
                  </span>
                )}
              </h5>

              <div data-testid={`${p}-notes-${b.id}`} className="space-y-1">
                <div className="font-semibold text-text-secondary">Release notes</div>
                {b.changelog.map((entry) =>
                  entry.notes ? (
                    <div key={entry.version} data-testid={`${p}-notes-${b.id}-${entry.version}`} className="space-y-0.5">
                      <div className="font-mono text-[11px] text-text-secondary">{entry.version}</div>
                      {/* plain text, as written in the brick's changelog: React renders it as text, never as markup */}
                      <pre className="p-2 rounded bg-surface-raised border border-border font-sans text-[11px] text-text-primary whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                        {entry.notes}
                      </pre>
                    </div>
                  ) : (
                    <div key={entry.version} data-testid={`${p}-notes-${b.id}-${entry.version}`} className="text-[11px] text-text-secondary">
                      No notes for {entry.version}
                    </div>
                  ),
                )}
              </div>

              <div data-testid={`${p}-migrations-${b.id}`} className="space-y-1">
                <div className="font-semibold text-text-secondary">Migrations</div>
                {b.migrations === null ? (
                  <div className="text-[11px] text-text-secondary">Not known: nothing is deployed here to compare with.</div>
                ) : b.migrations.length === 0 ? (
                  <div className="text-[11px] text-text-secondary">No new migrations</div>
                ) : (
                  <ul className="space-y-1">
                    {b.migrations.map((m) => (
                      <li
                        key={m.name}
                        data-testid={`${p}-migration-${m.name}`}
                        data-destructive={m.destructive ? "true" : "false"}
                        className={`p-1.5 rounded border font-mono text-[11px] ${
                          m.destructive ? "bg-rose-950 border-rose-500 text-rose-100" : "bg-surface-raised border-border text-text-primary"
                        }`}
                      >
                        <div>{m.name}</div>
                        {m.destructive && (
                          <div className="font-sans mt-0.5">
                            <strong>Destructive</strong>: blocked until you confirm it in the deploy plan&apos;s destructive migration guard. {m.destructive}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div data-testid={`${p}-settings-${b.id}`} className="space-y-1">
                <div className="font-semibold text-text-secondary">Settings</div>
                {b.settings.length === 0 && b.settingErrors.length === 0 ? (
                  <div className="text-[11px] text-text-secondary">No settings change</div>
                ) : (
                  <ul className="space-y-1">
                    {b.settings.map((s) => (
                      <li key={s.setting} data-testid={`${p}-setting-${b.id}-${s.setting}`} data-change={s.change} className="text-[11px] text-text-primary">
                        <code className="font-mono">{s.setting}</code>: {settingLine(s)}
                        {s.needsValue && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-950 border border-amber-500 text-amber-100 font-semibold">needs a value</span>
                        )}
                      </li>
                    ))}
                    {b.settingErrors.map((e) => (
                      <li key={e} className="text-[11px] text-rose-200 bg-rose-950 rounded px-1.5 py-0.5">
                        Refused: {e}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export interface UpgradeReviewDialogProps {
  open: boolean;
  upgrades: EnvironmentUpgradesPayload | null;
  onClose: () => void;
  /** Continue to the deploy plan (preview first, then promote). */
  onContinue: () => void;
}

/** Story 6.3: the review reached from the top bar's upgrade badge, with the way on to the deploy plan. */
export function UpgradeReviewDialog({ open, upgrades, onClose, onContinue }: UpgradeReviewDialogProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!open) return;
    titleRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open || !upgrades) return null;
  const envName = upgrades.envName;
  return (
    <div
      data-testid="upgrade-review-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upgrade-review-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-lg bg-surface-overlay border border-border-strong shadow-2xl p-6 space-y-4 text-text-primary">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <h3
            id="upgrade-review-dialog-title"
            ref={titleRef}
            tabIndex={-1}
            className="text-base font-bold text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Review upgrade ({upgrades.highest ?? "none"}) of <span className="font-mono text-amber-300">{envName}</span>
          </h3>
          <button
            type="button"
            data-testid="upgrade-review-dialog-close"
            aria-label="Close upgrade review"
            onClick={onClose}
            className="px-2.5 py-1 rounded bg-surface-control border border-border text-xs text-text-secondary hover:text-text-primary"
          >
            ✕
          </button>
        </div>
        {upgrades.review && upgrades.review.bricks.length > 0 ? (
          <UpgradeReview review={upgrades.review} testIdPrefix="upgrade-review-dialog" />
        ) : (
          <p className="text-xs text-text-secondary">This Studio did not send a review of the upgrade.</p>
        )}
        {upgrades.requiresAcknowledgement.length > 0 && (
          <p data-testid="upgrade-review-dialog-ack-note" className="text-xs text-amber-200">
            A major upgrade needs your acknowledgement: the deploy plan asks for it, brick by brick, before anything deploys.
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded bg-surface-control border border-border text-xs text-text-secondary">
            Close
          </button>
          <button
            type="button"
            data-testid="upgrade-review-dialog-continue"
            onClick={onContinue}
            className="px-4 py-1.5 rounded bg-accent text-text-on-accent font-bold text-xs hover:opacity-90"
          >
            Continue to the deploy plan (preview)
          </button>
        </div>
      </div>
    </div>
  );
}
