import { useEffect, useMemo, useState } from "react";
import { plainMaturityReason } from "../../components/tier-blockers.ts";
import { TURN_ON_COPY } from "../../copy/bricks.ts";
import { useCan } from "../../data/permissions.ts";
import { useStudioStore } from "../../store.ts";
import { computeBrickEnablePreview } from "../../types.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Checkbox } from "../../ui/checkbox.tsx";
import { ChipList } from "../../ui/chip-list.tsx";
import { Sheet, SheetSection } from "../../ui/sheet.tsx";
import { brickName, turnOnOps, turnOnSummary } from "./turn-on.ts";
import type { StudioOp } from "./turn-on.ts";

// Story 10.2 (EXPERIENCE.md Bricks; component-specs 12; R4, R13): the turn-on sheet, a page piece shared by the Bricks
// page and (story 9.11) the step picker, so it lives in pages/_shared rather than in either page. It shows what else
// turns on, any conflict (confirm disabled with the reason), what the brick adds, a note when money moves, and a tick
// for an experimental brick. Confirm commits every enable_brick and the caller's extra ops in one commitOps batch:
// one revision, one undo. AD-13: it asks the role again where it opens, and shows nothing to a person who may not edit.

export interface TurnOnSheetProps {
  /** The brick to turn on; the sheet is open while this is set. */
  brickId: string | null;
  /** Ops the caller adds to the same batch (9.11: the new step), committed after the enable ops. */
  extraOps?: readonly StudioOp[];
  /** The revision's summary in place of "Turn on {brick}". */
  label?: string;
  /** Called when the sheet closes; `turnedOn` is the brick when it was turned on. */
  onClose: (turnedOn: string | null) => void;
}

export function TurnOnSheet({ brickId, extraOps, label, onClose }: TurnOnSheetProps) {
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const isMutating = useStudioStore((s) => s.isMutating);
  const mutationError = useStudioStore((s) => s.mutationError);
  const commitOps = useStudioStore((s) => s.commitOps);
  const edit = useCan("edit_blueprint");
  const [understood, setUnderstood] = useState(false);
  const [failed, setFailed] = useState(false);

  // A new brick starts unticked, with no failure from the last one.
  useEffect(() => {
    setUnderstood(false);
    setFailed(false);
  }, [brickId]);

  const preview = useMemo(
    () => (brickId && edit.allowed ? computeBrickEnablePreview(brickId, projectState, catalog) : null),
    [brickId, edit.allowed, projectState, catalog],
  );
  if (!preview) return null;

  const name = brickName(preview);
  const needed = preview.missingProviders;
  const nameOf = (id: string) => catalog[id]?.ui?.displayName ?? id;
  const firstConflict = preview.conflicts[0];
  const conflictOther = firstConflict ? (firstConflict.brickA === preview.brickId ? firstConflict.brickB : firstConflict.brickA) : null;
  const blockedReason = firstConflict
    ? TURN_ON_COPY.blockedByConflict(nameOf(conflictOther ?? ""), firstConflict.reason)
    : preview.isExperimental && !understood
      ? TURN_ON_COPY.needsExperimentalTick
      : null;
  const steps = preview.adds.nodes.map((n) => TURN_ON_COPY.step(n.label, n.role));
  const addsNothing = preview.adds.routes.length === 0 && steps.length === 0 && preview.adds.tables.length === 0;

  const close = (turnedOn: string | null) => {
    setUnderstood(false);
    setFailed(false);
    onClose(turnedOn);
  };

  const confirm = async () => {
    if (blockedReason || isMutating) return;
    setFailed(false);
    const res = await commitOps(turnOnOps(preview, projectState?.identity, extraOps), turnOnSummary(preview, label));
    if (res.ok) close(preview.brickId);
    else setFailed(true);
  };

  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next) close(null);
      }}
      title={TURN_ON_COPY.title(name)}
      description={preview.manifest.ui?.summary}
      footer={
        <>
          <Button data-testid="brick-enable-cancel" onClick={() => close(null)}>
            {TURN_ON_COPY.cancel}
          </Button>
          {blockedReason ? (
            <Button data-testid="brick-enable-confirm" variant="primary" disabled disabledReason={blockedReason}>
              {TURN_ON_COPY.confirm(needed.length + 1, name)}
            </Button>
          ) : (
            <Button data-testid="brick-enable-confirm" variant="primary" loading={isMutating} onClick={() => void confirm()}>
              {TURN_ON_COPY.confirm(needed.length + 1, name)}
            </Button>
          )}
        </>
      }
    >
      <div data-testid="brick-enable-sheet" className="contents">
        {failed && mutationError ? (
          <div data-testid="brick-enable-error">
            <Callout variant="danger" title={TURN_ON_COPY.failed} details={mutationError} />
          </div>
        ) : null}

        {preview.conflicts.length > 0 ? (
          <div data-testid="brick-enable-conflicts" className="flex flex-col gap-2">
            {preview.conflicts.map((c) => {
              const other = c.brickA === preview.brickId ? c.brickB : c.brickA;
              return (
                <Callout key={`${c.brickA}:${c.brickB}`} variant="danger" title={TURN_ON_COPY.conflict(nameOf(other))}>
                  {c.reason}
                </Callout>
              );
            })}
          </div>
        ) : null}

        <SheetSection title={TURN_ON_COPY.alsoTurnsOnTitle}>
          <div data-testid="brick-enable-requires" className="flex flex-col gap-2">
            {needed.length === 0 ? (
              <p className="type-body text-text-secondary">{TURN_ON_COPY.nothingElse}</p>
            ) : (
              <>
                <p className="type-body text-text-primary">{TURN_ON_COPY.alsoTurnsOnLead(needed.map((p) => p.displayName))}</p>
                <ul className="flex flex-col gap-1">
                  {needed.map((p) => (
                    <li key={p.brickId} data-testid={`brick-enable-req-${p.brickId}`} className="flex min-w-0 items-baseline gap-2">
                      <span className="type-label text-text-primary">{p.displayName}</span>
                      <span className="type-caption text-text-muted">{TURN_ON_COPY.provides(p.providesCapability)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </SheetSection>

        <SheetSection title={TURN_ON_COPY.addsTitle}>
          <div data-testid="brick-enable-adds" className="flex flex-col gap-3">
            {addsNothing ? <p className="type-body text-text-secondary">{TURN_ON_COPY.addsNothing}</p> : null}
            {preview.adds.routes.length > 0 ? <ChipList label={TURN_ON_COPY.addsRoutes} items={preview.adds.routes} mono /> : null}
            {steps.length > 0 ? <ChipList label={TURN_ON_COPY.addsSteps} items={steps} /> : null}
            {preview.adds.tables.length > 0 ? <ChipList label={TURN_ON_COPY.addsTables} items={preview.adds.tables} mono /> : null}
          </div>
        </SheetSection>

        {preview.moneyBricks.length > 0 ? (
          <div data-testid="brick-enable-money">
            <Callout variant="info" title={TURN_ON_COPY.moneyTitle(preview.moneyBricks.map(nameOf))}>
              {TURN_ON_COPY.moneyBody}
            </Callout>
          </div>
        ) : null}

        {preview.isExperimental ? (
          <SheetSection title={TURN_ON_COPY.experimentalTitle}>
            <div data-testid="experimental-confirm-box">
              <Checkbox
                label={TURN_ON_COPY.experimentalLabel}
                description={plainMaturityReason(preview.maturityReason) ?? TURN_ON_COPY.experimentalFallback}
                checked={understood}
                onCheckedChange={setUnderstood}
              />
            </div>
          </SheetSection>
        ) : null}
      </div>
    </Sheet>
  );
}
