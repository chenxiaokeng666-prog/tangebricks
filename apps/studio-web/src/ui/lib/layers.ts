import { createContext, useSyncExternalStore } from "react";

// The open modal layers: sheets, dialogs and the command palette. Each registers here while it is open.
// - A Dialog asked to open while a sheet is open refuses (component-specs 12: a dialog never opens on top of a sheet):
//   in dev it logs why, and the sheet's inline confirm step is the way.
// - The command palette's Ctrl+K does nothing while another modal layer is open.

type LayerKind = "sheet" | "dialog" | "palette";

const open: Record<LayerKind, number> = { sheet: 0, dialog: 0, palette: 0 };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Marks one layer of `kind` open; the returned function marks it closed again. */
export function registerOpenLayer(kind: LayerKind): () => void {
  open[kind] += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    open[kind] -= 1;
    emit();
  };
}

/** Whether a modal layer other than `except` is open now. */
export function isModalLayerOpen(except?: LayerKind): boolean {
  return (Object.keys(open) as LayerKind[]).some((kind) => kind !== except && open[kind] > 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether any sheet is open now. */
export function useSheetOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => open.sheet > 0,
    () => false,
  );
}

/** True inside a Sheet's content, so a Dialog rendered there knows it would sit on the sheet. */
export const InsideSheetContext = createContext(false);

export const DIALOG_ON_SHEET_ERROR =
  "Dialog: a dialog never opens on top of a sheet (component-specs 12). Use the sheet's inline confirm step (the Sheet `confirm` prop) instead.";
