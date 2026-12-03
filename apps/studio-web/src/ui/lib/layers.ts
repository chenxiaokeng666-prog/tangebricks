import { createContext, useSyncExternalStore } from "react";

// The open sheets (component-specs 12: a dialog never opens on top of a sheet). Each open Sheet registers here, and a
// Dialog asked to open while one is open refuses: in dev it logs why, and the sheet's inline confirm step is the way.

let openSheets = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Marks one sheet open; the returned function marks it closed again. */
export function registerOpenSheet(): () => void {
  openSheets += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openSheets -= 1;
    emit();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether any sheet is open now. */
export function useSheetOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => openSheets > 0,
    () => false,
  );
}

/** True inside a Sheet's content, so a Dialog rendered there knows it would sit on the sheet. */
export const InsideSheetContext = createContext(false);

export const DIALOG_ON_SHEET_ERROR =
  "Dialog: a dialog never opens on top of a sheet (component-specs 12). Use the sheet's inline confirm step (the Sheet `confirm` prop) instead.";
