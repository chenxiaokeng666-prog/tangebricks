import { BellRingingIcon, SignOutIcon, UserCircleIcon } from "@phosphor-icons/react";
import { useMatches, useRouter } from "@tanstack/react-router";
import { useId, useLayoutEffect, useMemo, useState } from "react";
import { PHONE_COPY, PHONE_PUSH_COPY } from "../copy/phone.ts";
import { useApprovalClock, useApprovals } from "../data/approvals.ts";
import { useCan } from "../data/permissions.ts";
import { useProposalList } from "../data/proposals.ts";
import { InboxNotifications } from "../notifications/inbox-notifications.tsx";
import { useSignOut } from "../pages/_shared/use-sign-out.ts";
import { useStudioStore } from "../store.ts";
import { projectLabel } from "../types.ts";
import { Button } from "../ui/button.tsx";
import { Menu } from "../ui/menu.tsx";
import { Toaster } from "../ui/toast.tsx";
import { useProjectLoad } from "../useProjectLoad.ts";
import { OpenOnDesktop } from "./open-on-desktop.tsx";
import { PhonePushPanel, useProjectOrgId } from "./push-panel.tsx";
import { openOnDesktopCopy, phonePageFor, phoneTabOf } from "./routes.ts";
import type { StudioRouteId } from "./routes.ts";
import { PhoneTabBar } from "./tab-bar.tsx";
import { UseDesktopButton } from "./view-switch.tsx";

// Story 12.1 (AD-12; EXPERIENCE.md Responsive & Platform): below 1024px a project URL renders this frame instead of the
// desktop shell, over the same routes. A header with the project's name, "Use desktop view" and the account menu's
// sign-out, the page area, and the bottom tab bar (Overview, Inbox, History, Deploys). The page area never renders the
// router Outlet's desktop page: it shows the matched route's phone page (routes.ts), and "Open on desktop" for every
// route without one, so no canvas, inspector or state-changing sheet mounts on the phone. The project still loads and
// stays live (the project socket, through useProjectLoad), and the in-tab Inbox pop-ups keep running. An org page shows
// the org's name and no tab bar (no project is in its URL).

/** The deepest matched route: the page the URL names. */
function useMatchedRoute(): StudioRouteId | undefined {
  const matches = useMatches();
  return matches[matches.length - 1]?.routeId as StudioRouteId | undefined;
}

const phoneInboxTab = (): HTMLElement | null =>
  typeof document === "undefined" ? null : document.querySelector<HTMLElement>('[data-testid="phone-tab-inbox"]');

/**
 * While the phone frame is shown, the page may draw under a phone's notch and home indicator (`viewport-fit=cover`), and
 * the frame pads itself by the safe-area insets. The desktop shell and the auth pages keep the default viewport.
 */
function useCoverViewport(): void {
  useLayoutEffect(() => {
    const meta = typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta) return;
    const before = meta.content;
    if (!before.includes("viewport-fit")) meta.content = `${before}, viewport-fit=cover`;
    return () => {
      meta.content = before;
    };
  }, []);
}

export type PhoneFrameProps = {
  /** "Use desktop view": the desktop shell now, and for the session. */
  onChooseDesktop: () => void;
  /** What the page area shows instead of the route's page (a user with no project yet). */
  notice?: { title: string; body: string };
} & ({ project: string | null; org?: undefined } | { project?: undefined; org: { id: string; name: string } });

export function PhoneFrame({ project = null, org, notice, onChooseDesktop }: PhoneFrameProps) {
  const user = useStudioStore((s) => s.user);
  const known = useStudioStore((s) => (project ? s.projects.find((p) => p.project === project) : undefined));
  const routeId = useMatchedRoute();
  const router = useRouter();
  useCoverViewport();
  useProjectLoad(project);
  const proposalsQuery = useProposalList(project);
  const approvalsQuery = useApprovals(project, "pending");
  const approvals = useMemo(() => approvalsQuery.data ?? [], [approvalsQuery.data]);
  const now = useApprovalClock(approvals);
  const signOut = useSignOut();
  const approveGate = useCan("approve_requests");
  // Story 12.11: "Notify me on this phone" from the account menu opens the push panel under the header.
  const projectOrgId = useProjectOrgId(project);
  const pushOrgId = org ? org.id : projectOrgId;
  const [pushOpen, setPushOpen] = useState(false);
  const pushPanelId = useId();

  const Page = notice ? null : phonePageFor(routeId);
  const title = org ? org.name : known ? projectLabel(known) : (project ?? PHONE_COPY.noProject);
  const tab = phoneTabOf(routeId);
  const fallback = notice ? { page: PHONE_COPY.noProject, ...notice } : openOnDesktopCopy(routeId);

  return (
    <div
      data-testid="phone-frame"
      data-route={routeId ?? ""}
      data-scope={org ? "org" : "project"}
      className="flex h-dvh min-w-0 flex-col bg-surface-0 pr-safe-right pl-safe-left text-text-primary"
    >
      <header data-testid="phone-header" className="flex shrink-0 items-center gap-2 border-b border-border-1 bg-surface-0 pt-safe-top pr-2 pl-4">
        <p data-testid="phone-header-title" className="flex h-topbar-height min-w-0 flex-1 items-center type-label text-text-primary">
          <span className="truncate">{title}</span>
        </p>
        <UseDesktopButton onChoose={onChooseDesktop} />
        {user ? (
          <Menu
            align="end"
            trigger={
              <Button variant="ghost" iconOnly icon={UserCircleIcon} aria-label={PHONE_COPY.accountLabel(user.name)} data-testid="phone-account-trigger" />
            }
            items={[
              { header: user.name, lines: [user.email], testId: "phone-account-header" },
              ...(pushOrgId ? [{ label: PHONE_PUSH_COPY.entry, icon: BellRingingIcon, onSelect: () => setPushOpen(true), testId: "phone-account-push" }] : []),
              { separator: true, key: "before-sign-out" },
              { label: PHONE_COPY.signOut, icon: SignOutIcon, onSelect: signOut, testId: "phone-sign-out" },
            ]}
          />
        ) : null}
      </header>

      {pushOpen && pushOrgId ? (
        <div className="shrink-0 border-b border-border-1 px-4 py-3">
          <PhonePushPanel id={pushPanelId} orgId={pushOrgId} testId="phone-account-push-panel" onClose={() => setPushOpen(false)} />
        </div>
      ) : null}

      <main data-testid="phone-page" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        {Page && project ? <Page project={project} /> : <OpenOnDesktop page={fallback.page} title={fallback.title} body={fallback.body} />}
      </main>

      {project ? <PhoneTabBar project={project} current={tab} /> : null}

      <Toaster />
      {project ? (
        <InboxNotifications
          project={project}
          proposals={proposalsQuery.data}
          approvals={approvalsQuery.data}
          now={now}
          userId={user?.id ?? null}
          onInboxPage={tab === "inbox"}
          canApprove={approveGate.allowed}
          fallbackFocus={phoneInboxTab}
          onReview={(itemId) => {
            void router.navigate({ to: "/p/$project/inbox/$itemId", params: { project, itemId } });
          }}
        />
      ) : null}
    </div>
  );
}
