// Story 9.1 (AD-10: copy lives in src/copy): the words the canvas parts in src/ui/canvas show. The step card's run,
// review and issue words, its rename field and hint, and the canvas bar's save state.

export const STEP_CARD_COPY = {
  run: {
    queued: "Queued",
    running: "Running",
    succeeded: "Succeeded",
    failed: "Failed",
    skipped: "Skipped",
  },
  review: {
    added: "Added",
    changed: "Changed",
    removed: "Removed",
  },
  issue: "Needs a fix",
  pinned: "Pinned",
  nameField: "Step name",
  renameHint: (name: string) => `${name}. Double-click or press F2 to rename.`,
  duration: (ms: number) => `${Math.round(ms)} ms`,
} as const;

export const CANVAS_BAR_COPY = {
  saveState: {
    saved: "Saved",
    saving: "Saving",
    offline: "Offline",
  },
} as const;
