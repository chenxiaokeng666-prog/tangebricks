import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, Ref } from "react";
import type { EnvironmentUpgradesPayload, UpgradeReviewBrickPayload, UpgradeReviewPayload } from "../api.ts";

// Story 6.3: the upgrade review. Before a builder previews an upgrade, Studio shows for each brick whose version moves:
// the version change (and a major's acknowledgement), the brick's release notes for the versions it gains, the
// migrations it adds (a destructive one flagged, and still blocked until confirmed in the deploy plan), and the settings
// that change or need a value. Release notes are the changelog's markdown, shown as text: never rendered as HTML.

function formatValue(value: unknown): string {
  return value === undefined ? "(none)" : JSON.stringify(value);
}

function settingLine(s: UpgradeReviewBrickPayload["settings"][number]): string {
  switch (s.change) {
    case "added":
      // Story 6.17: an upgradeDefault keeps this app's old behaviour; new apps get another default.
      return s.newAppsDefault !== undefined
        ? `added, set to ${formatValue(s.to)} for this app to keep its behaviour (new apps default to ${formatValue(s.newAppsDefault)})`
        : `added, default ${formatValue(s.to)}`;
    case "removed":
      return `removed (was ${formatValue(s.from)})`;
    case "changed":
      return `changes from ${formatValue(s.from)} to ${formatValue(s.to)}`;
    case "default-changed":
      return `default changes from ${formatValue(s.from)} to ${formatValue(s.to)}`;
    case "invalid":
      return `${formatValue(s.from)} is refused by the new version${s.problem ? ` (${s.problem})` : ""}`;
    default:
      return `has no value${s.problem ? ` (${s.problem})` : ""}`;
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
  /**
   * What the review describes: the build a loaded deploy plan deploys ("plan"), or the next new revision assembled from
   * Studio's catalog ("next-revision", before a plan has loaded and from the upgrade badge).
   */
  source?: "plan" | "next-revision";
}

export function UpgradeReview({ review, acknowledged = [], testIdPrefix, id, headingRef, source = "next-revision" }: UpgradeReviewProps) {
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
        className="font-bold text-text-primary focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
      >
        Upgrade review of {source === "plan" ? "the build this plan deploys" : "the next new revision"}: {bricks.length} brick
        {bricks.length === 1 ? "" : "s"} change
      </h4>
      <p data-testid={`${p}-source`} data-source={source} className="text-text-secondary">
        {source === "plan"
          ? "What this plan's build changes against what runs here, brick by brick (a cached or promoted build included)."
          : "What the next new revision, assembled from this Studio's catalog, changes against what runs here."}{" "}
        Read it before you deploy to preview, then promote. Nothing changes until you deploy. Release notes are the changelog&apos;s markdown, shown as text.
      </p>
      <ul className="space-y-3">
        {bricks.map((b) => {
          const acked = isAcknowledged(b, acknowledged);
          return (
            <li key={b.id} data-testid={`${p}-brick-${b.id}`} className="p-3 rounded-sm bg-surface-base border border-border space-y-2.5">
              <h5 className="font-semibold text-text-primary flex flex-wrap items-center gap-2">
                <span data-testid={`${p}-version-${b.id}`}>
                  <code className="font-mono">{b.id}</code>: {b.from} → {b.to} ({b.kind})
                </span>
                {b.acknowledgement && (
                  <span
                    data-testid={`${p}-ack-${b.id}`}
                    data-acknowledged={acked ? "true" : "false"}
                    className={`px-2 py-0.5 rounded-sm border text-[11px] font-mono ${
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
                      <pre className="p-2 rounded-sm bg-surface-raised border border-border font-sans text-[11px] text-text-primary whitespace-pre-wrap wrap-break-word max-h-48 overflow-y-auto">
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
                  <div className="text-[11px] text-text-secondary">
                    Not known: this Studio&apos;s catalog does not serve {b.to}, and no build of it is planned.
                  </div>
                ) : b.migrations.length === 0 ? (
                  <div className="text-[11px] text-text-secondary">No new migrations</div>
                ) : (
                  <ul className="space-y-1">
                    {b.migrations.map((m) => (
                      <li
                        key={m.name}
                        data-testid={`${p}-migration-${m.name}`}
                        data-destructive={m.destructive ? "true" : "false"}
                        className={`p-1.5 rounded-sm border font-mono text-[11px] ${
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
                {b.settingsUnknown ? (
                  <div className="text-[11px] text-text-secondary">Not known: this Studio&apos;s catalog does not serve {b.to}.</div>
                ) : b.settings.length === 0 && b.settingErrors.length === 0 ? (
                  <div className="text-[11px] text-text-secondary">No settings change</div>
                ) : (
                  <ul className="space-y-1">
                    {b.settings.map((s) => (
                      <li key={s.setting} data-testid={`${p}-setting-${b.id}-${s.setting}`} data-change={s.change} className="text-[11px] text-text-primary">
                        <code className="font-mono">{s.setting}</code>: {settingLine(s)}
                        {s.needsValue && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded-sm bg-amber-950 border border-amber-500 text-amber-100 font-semibold">
                            needs a value
                          </span>
                        )}
                      </li>
                    ))}
                    {b.settingErrors.map((e) => (
                      <li key={e} className="text-[11px] text-rose-200 bg-rose-950 rounded-sm px-1.5 py-0.5">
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
  /** Continue to the deploy plan of the environment reviewed (preview first, then promote). */
  onContinue: (envName: "preview" | "production") => void;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Story 6.3: the review reached from the top bar's upgrade badge, with the way on to the deploy plan of that environment. */
export function UpgradeReviewDialog({ open, upgrades, onClose, onContinue }: UpgradeReviewDialogProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) titleRef.current?.focus();
  }, [open]);
  if (!open || !upgrades) return null;
  const envName: "preview" | "production" = upgrades.envName === "production" ? "production" : "preview";
  // Escape closes this dialog only, and Tab stays inside it
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !panelRef.current) return;
    const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === titleRef.current || !panelRef.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !panelRef.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div
      data-testid="upgrade-review-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upgrade-review-dialog-title"
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div
        ref={panelRef}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-lg bg-surface-overlay border border-border-strong shadow-2xl p-6 space-y-4 text-text-primary"
      >
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <h3
            id="upgrade-review-dialog-title"
            ref={titleRef}
            tabIndex={-1}
            className="text-base font-bold text-text-primary focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
          >
            Review upgrade ({upgrades.highest ?? "none"}) of <span className="font-mono text-amber-300">{envName}</span>
          </h3>
          <button
            type="button"
            data-testid="upgrade-review-dialog-close"
            aria-label="Close upgrade review"
            onClick={onClose}
            className="px-2.5 py-1 rounded-sm bg-surface-control border border-border text-xs text-text-secondary hover:text-text-primary"
          >
            ✕
          </button>
        </div>
        <p data-testid="upgrade-review-dialog-env" className="text-xs text-text-secondary">
          This review compares what runs in <span className="font-mono text-text-primary">{envName}</span> with the next new revision; the deploy plan opens on{" "}
          <span className="font-mono text-text-primary">{envName}</span>.
        </p>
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
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-sm bg-surface-control border border-border text-xs text-text-secondary">
            Close
          </button>
          <button
            type="button"
            data-testid="upgrade-review-dialog-continue"
            onClick={() => onContinue(envName)}
            className="px-4 py-1.5 rounded-sm bg-accent text-text-on-accent font-bold text-xs hover:opacity-90"
          >
            Continue to the deploy plan ({envName})
          </button>
        </div>
      </div>
    </div>
  );
}
