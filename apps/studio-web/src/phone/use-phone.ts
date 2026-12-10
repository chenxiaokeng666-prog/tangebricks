import { useSyncExternalStore } from "react";
import tokens from "../design/tokens.json";

// Story 12.1 (AD-12): below the `phone` breakpoint (tokens.json, 1024px; DESIGN.md Layout breakpoints) a project URL
// renders the phone frame instead of the desktop shell, over the same routes.

const PHONE_BREAKPOINT = tokens.breakpoint.phone.$value.value;
const PHONE_QUERY = `(max-width: ${PHONE_BREAKPOINT - 0.02}px)`;

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function isPhone(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** True while the window is narrower than the `phone` breakpoint (1024px). */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, () => false);
}
