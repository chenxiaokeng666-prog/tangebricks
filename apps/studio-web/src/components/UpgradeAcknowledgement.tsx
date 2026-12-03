import { useId } from "react";
import type { Ref } from "react";
import type { UpgradeRefusalPayload } from "../api.ts";

// Story 6.2: Studio refuses a major brick upgrade nobody acknowledged (UPGRADE_MAJOR_REQUIRES_ACK, story 6.1). This panel
// shows which bricks need it, one checkbox per brick, and a confirm that sends the refused action again with the
// acknowledgements (`<brick>@<major>`). Patch and minor upgrades never reach it. One acknowledgement covers one brick's
// major only: what is not checked stays refused.

/** One major move a refused plan, deploy, promote or rollback named. */
export interface MajorUpgrade {
  brick: string;
  from: string;
  to: string;
  /** The acknowledgement that allows it: `<brick>@<major>`. */
  acknowledge: string;
}

/** The unacknowledged majors of a refusal (its `refusals`, else its bare `requiresAcknowledgement` list). */
export function majorUpgradesOf(
  error: { code?: string; refusals?: UpgradeRefusalPayload[]; requiresAcknowledgement?: string[] } | null | undefined,
): MajorUpgrade[] {
  if (!error || error.code !== "UPGRADE_MAJOR_REQUIRES_ACK") return [];
  const fromRefusals = (error.refusals ?? [])
    .filter((r) => r.code === "UPGRADE_MAJOR_REQUIRES_ACK")
    .map((r) => ({ brick: r.brick, from: r.from, to: r.to, acknowledge: r.acknowledge ?? `${r.brick}@${r.to.split(".")[0]}` }));
  const named = new Set(fromRefusals.map((m) => m.acknowledge));
  const bare = (error.requiresAcknowledgement ?? [])
    .filter((key) => !named.has(key))
    .map((key) => {
      const at = key.lastIndexOf("@");
      return { brick: at > 0 ? key.slice(0, at) : key, from: "?", to: at > 0 ? key.slice(at + 1) : "?", acknowledge: key };
    });
  return [...fromRefusals, ...bare];
}

/** The acknowledgements to send: what was sent before plus what is checked now, each once, in a stable order. */
export function mergeAcknowledgements(previous: readonly string[], checked: readonly string[]): string[] {
  return [...new Set([...previous, ...checked])].sort();
}

export interface UpgradeAcknowledgementProps {
  /** The majors still refused. */
  upgrades: MajorUpgrade[];
  /** Acknowledgements already sent (shown as such; the refusal still names any other brick). */
  acknowledged: readonly string[];
  checked: readonly string[];
  onToggle: (acknowledge: string, checked: boolean) => void;
  onConfirm: () => void;
  busy: boolean;
  /** What the confirm does, e.g. "Acknowledge and plan again". */
  confirmLabel: string;
  testIdPrefix: string;
  /** The heading, focusable from code (tabIndex -1): where focus goes when a brick is still refused after a confirm. */
  headingRef?: Ref<HTMLHeadingElement>;
}

export function UpgradeAcknowledgement({
  upgrades,
  acknowledged,
  checked,
  onToggle,
  onConfirm,
  busy,
  confirmLabel,
  testIdPrefix,
  headingRef,
}: UpgradeAcknowledgementProps) {
  const headingId = useId();
  if (upgrades.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`${testIdPrefix}-upgrade-ack`}
      className="p-4 rounded-md bg-amber-950/80 border-2 border-amber-500 text-amber-50 space-y-3 text-xs"
    >
      <h4
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="font-bold text-amber-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-300"
      >
        Major brick upgrade needs your acknowledgement (<code className="font-mono">UPGRADE_MAJOR_REQUIRES_ACK</code>)
      </h4>
      <p className="text-amber-100/90">
        A major version can change how a brick behaves. Nothing was deployed. Before you acknowledge a brick, read its release notes for the breaking changes
        (the upgrade review shows them, with the migrations and settings that change). Each acknowledgement covers that brick&apos;s major only.
      </p>
      <fieldset className="space-y-1.5">
        <legend className="sr-only">Bricks to acknowledge</legend>
        {upgrades.map((u) => (
          <div
            key={u.acknowledge}
            data-testid={`${testIdPrefix}-upgrade-ack-row-${u.brick}`}
            className="p-2 rounded-sm bg-slate-950/60 border border-amber-600/60 space-y-1"
          >
            <label className="flex items-center gap-2.5 cursor-pointer select-none font-semibold">
              <input
                type="checkbox"
                data-testid={`${testIdPrefix}-upgrade-ack-checkbox-${u.brick}`}
                checked={checked.includes(u.acknowledge)}
                onChange={(e) => onToggle(u.acknowledge, e.target.checked)}
                className="h-4 w-4 rounded-sm border-amber-400"
              />
              <span>
                <code className="font-mono">{u.brick}</code>: {u.from} → {u.to} (major)
              </span>
            </label>
            <div className="pl-6 text-[11px] text-amber-200/90">
              Read the {u.to} release notes in the upgrade review first · acknowledges <code className="font-mono">{u.acknowledge}</code>
            </div>
          </div>
        ))}
      </fieldset>
      {acknowledged.length > 0 && (
        <p data-testid={`${testIdPrefix}-upgrade-ack-sent`} className="text-[11px] text-amber-200">
          Already acknowledged: <span className="font-mono">{acknowledged.join(", ")}</span>
        </p>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          data-testid={`${testIdPrefix}-upgrade-ack-confirm`}
          // busy: aria-disabled, not disabled, so the button keeps focus while the request runs
          disabled={checked.length === 0}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onConfirm();
          }}
          className="px-3.5 py-1.5 rounded-sm bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs disabled:opacity-40 disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:cursor-wait"
        >
          {confirmLabel}
        </button>
      </div>
    </section>
  );
}
