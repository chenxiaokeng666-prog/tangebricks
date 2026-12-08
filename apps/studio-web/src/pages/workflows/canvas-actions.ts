import { createContext, useContext } from "react";
import type { CommitOutcome } from "./more-outcome.ts";

// Story 9.9 (R9): what the canvas lends the header's More menu. Copy, paste and auto-layout work on the canvas's own
// state (its clipboard, its multi-selection, the positions it is showing), so the canvas provides them here and the
// header, which the canvas renders over its top edge, reads them. Each write goes through the store's commitOps.

export interface CanvasActions {
  /** How many steps Copy would take (the selected steps), 0 when none is selected. */
  copyCount: number;
  /** How many steps are on the canvas clipboard. */
  clipboardCount: number;
  /** How many steps the workflow on the canvas has. */
  stepCount: number;
  copy: () => number;
  paste: () => Promise<CommitOutcome | null>;
  autoLayout: () => Promise<CommitOutcome | null>;
}

export const CanvasActionsContext = createContext<CanvasActions | null>(null);

/** The canvas's actions, or null outside a canvas (the header rendered alone in a test). */
export function useCanvasActions(): CanvasActions | null {
  return useContext(CanvasActionsContext);
}
