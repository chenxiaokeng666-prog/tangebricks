import { useLocation } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";
import { breakpointPx } from "../ui/lib/utils.ts";

// Story 12.1 (AD-12): below the `phone` breakpoint (tokens.json, 1024px; DESIGN.md Layout breakpoints) a project URL
// renders the phone frame instead of the desktop shell, over the same routes.
//
// Review of #230 (H1): the frame is chosen at load and on each navigation, never while a page is mounted, so narrowing
// a desktop window keeps the page (and any unsaved edit) until the next navigation, where the leave guard asks first.
// A person can choose the desktop view on a narrow window ("Use desktop view"), kept for the session, and go back with
// "Phone view".

const PHONE_QUERY = `(max-width: ${breakpointPx("phone") - 0.02}px)`;
const DESKTOP_CHOICE_KEY = "studio.desktopView";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mql = window.matchMedia(PHONE_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}

function isNarrow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** True while the window is narrower than the `phone` breakpoint (1024px), live. */
export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribe, isNarrow, () => false);
}

/** The person chose the desktop view on a narrow window, this session. */
function desktopChosen(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(DESKTOP_CHOICE_KEY) === "1";
  } catch {
    return false;
  }
}

function chooseDesktop(chosen: boolean): void {
  try {
    if (chosen) globalThis.sessionStorage?.setItem(DESKTOP_CHOICE_KEY, "1");
    else globalThis.sessionStorage?.removeItem(DESKTOP_CHOICE_KEY);
  } catch {
    // Storage refused (private mode): the choice lasts until the next navigation.
  }
}

/** The navigation state a "Phone view" link carries: the next page opens in the phone frame. */
export const PHONE_VIEW_STATE = { studioView: "phone" };

const phoneWanted = (): boolean => isNarrow() && !desktopChosen();

export interface FrameMode {
  /** Render the phone frame. */
  phone: boolean;
  /** "Use desktop view": the desktop shell now, and for the rest of the session. */
  chooseDesktopView: () => void;
}

/**
 * Which frame to render: the phone frame below 1024px unless the person chose the desktop view this session. Decided at
 * mount and again on each navigation (a new history entry), never on a resize alone.
 */
export function useFrameMode(): FrameMode {
  const navigation = useLocation({ select: (l) => ({ key: l.state.__TSR_key ?? l.href, view: (l.state as { studioView?: unknown }).studioView }) });
  const [decided, setDecided] = useState(() => ({ key: navigation.key, phone: phoneWanted() }));
  let phone = decided.phone;
  if (decided.key !== navigation.key) {
    // A navigation: a "Phone view" link clears the desktop choice, then the window decides (derived state, no flash).
    if (navigation.view === "phone") chooseDesktop(false);
    phone = phoneWanted();
    setDecided({ key: navigation.key, phone });
  }
  return {
    phone,
    chooseDesktopView: () => {
      chooseDesktop(true);
      setDecided({ key: navigation.key, phone: false });
    },
  };
}
