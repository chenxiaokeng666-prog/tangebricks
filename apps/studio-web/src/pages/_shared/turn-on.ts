import { TURN_ON_COPY } from "../../copy/bricks.ts";
import type { BrickEnablePreview } from "../../types.ts";

// Story 10.2: the one batch the turn-on sheet commits. Every brick the brick needs, then the brick, then (as before) the
// identity switch when a sign-in brick lands on a project still on the stub identity, then whatever its caller adds (9.11's
// step picker adds the step). One batch is one revision and one undo, and studio-api's AD-V8 gate classifies the whole
// batch at once, so an op a caller adds can never slip past a proposal on its own.

export type StudioOp = Record<string, unknown>;

export function turnOnOps(preview: BrickEnablePreview, identity: string | undefined, extraOps: readonly StudioOp[] = [], stamp = Date.now()): StudioOp[] {
  const ops: StudioOp[] = [];
  for (const provider of preview.missingProviders) {
    ops.push({ opId: `enable-${provider.brickId}-${stamp}`, type: "enable_brick", brickId: provider.brickId, config: {} });
  }
  ops.push({ opId: `enable-${preview.brickId}-${stamp}`, type: "enable_brick", brickId: preview.brickId, config: {} });
  if (
    preview.manifest.provides.includes("user-identity") &&
    preview.manifest.worker?.guard?.capability === "user-identity" &&
    (identity ?? "stub") === "stub"
  ) {
    ops.push({ opId: `set-identity-${preview.brickId}-${stamp}`, type: "set_identity", identity: preview.brickId });
  }
  return [...ops, ...extraOps];
}

/** The revision's summary: the caller's label when it gives one, else "Turn on Credit wallet and Multi-workspace". */
export function turnOnSummary(preview: BrickEnablePreview, label?: string): string {
  const trimmed = label?.trim();
  if (trimmed) return trimmed;
  return TURN_ON_COPY.summary(
    brickName(preview),
    preview.missingProviders.map((p) => p.displayName),
  );
}

export function brickName(preview: BrickEnablePreview): string {
  return preview.manifest.ui?.displayName ?? preview.brickId;
}
