import { DesktopIcon, DeviceMobileIcon } from "@phosphor-icons/react";
import { useLocation, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { PHONE_COPY } from "../copy/phone.ts";
import { FOCUS_RING, HOVER_MOTION, cn } from "../ui/lib/utils.ts";
import { PHONE_VIEW_STATE, useNarrowWindow } from "./use-phone.ts";

// Review of #230 (H1): the two ways between the frames on a narrow window. Each is a link to the page shown.
// "Use desktop view" (phone header) shows the desktop shell now and for the session. "Phone view" (desktop, below 1024px
// only) navigates to the project's Overview (another page, so the leave guard asks first if a page has unsaved edits; a
// move within the same page is not guarded) and the phone frame opens there.

const SWITCH_LINK = cn("inline-flex items-center gap-1 rounded px-2 py-1 type-label text-text-secondary hover:text-text-primary", HOVER_MOTION, FOCUS_RING);

/** The phone header's "Use desktop view". */
export function UseDesktopLink({ onChoose }: { onChoose: () => void }) {
  const href = useLocation({ select: (l) => l.href });
  return (
    <a
      href={href}
      data-testid="phone-use-desktop"
      className={SWITCH_LINK}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        onChoose();
      }}
    >
      <DesktopIcon size={16} aria-hidden="true" />
      {PHONE_COPY.useDesktop}
    </a>
  );
}

/**
 * The desktop's "Phone view", shown only while the window is narrower than 1024px. `href` is where it opens: the
 * project's Overview, or (an org page, which has no editors) the page shown.
 */
export function PhoneViewLink({ href: target }: { href?: string }) {
  const narrow = useNarrowWindow();
  const current = useLocation({ select: (l) => l.href });
  const href = target ?? current;
  const router = useRouter();
  if (!narrow) return null;
  return (
    <a
      href={href}
      data-testid="desktop-phone-view"
      className={cn("fixed bottom-4 left-1/2 z-50 -translate-x-1/2 elev-3", SWITCH_LINK)}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        event.preventDefault();
        void router.navigate({ href, state: (prev) => ({ ...prev, ...PHONE_VIEW_STATE }) });
      }}
    >
      <DeviceMobileIcon size={16} aria-hidden="true" />
      {PHONE_COPY.phoneView}
    </a>
  );
}
