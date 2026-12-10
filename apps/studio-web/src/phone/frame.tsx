import { SignOutIcon, UserCircleIcon } from "@phosphor-icons/react";
import { useMatches, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { PHONE_COPY } from "../copy/phone.ts";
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
import { phonePageFor, phoneTabOf, routeName } from "./routes.ts";
import type { StudioRouteId } from "./routes.ts";
import { PhoneTabBar } from "./tab-bar.tsx";

// Story 12.1 (AD-12; EXPERIENCE.md Responsive & Platform): below 1024px a project URL renders this frame instead of the
// desktop shell, over the same routes. A header with the project's name and the account menu's sign-out, the page area,
// and the bottom tab bar (Overview, Inbox, History, Deploys). The page area never renders the router Outlet's desktop
// page: it shows the matched route's phone page (routes.ts), and "Open on desktop" for every route without one, so no
// canvas, inspector or state-changing sheet mounts on the phone. The project still loads and stays live (the project
// socket, through useProjectLoad), and the in-tab Inbox pop-ups keep running.

/** The deepest matched route: the page the URL names. */
function useMatchedRoute(): StudioRouteId | undefined {
  const matches = useMatches();
  return matches[matches.length - 1]?.routeId as StudioRouteId | undefined;
}

const phoneInboxTab = (): HTMLElement | null =>
  typeof document === "undefined" ? null : document.querySelector<HTMLElement>('[data-testid="phone-tab-inbox"]');

export interface PhoneFrameProps {
  /** The project the URL names; null on an org page with no project, or for a user with no project yet. */
  project: string | null;
  /** What the page area shows instead of the route's page (a user with no project yet). */
  notice?: { title: string; body: string };
}

export function PhoneFrame({ project, notice }: PhoneFrameProps) {
  const user = useStudioStore((s) => s.user);
  const known = useStudioStore((s) => (project ? s.projects.find((p) => p.project === project) : undefined));
  const routeId = useMatchedRoute();
  const router = useRouter();
  useProjectLoad(project);
  const proposalsQuery = useProposalList(project);
  const approvalsQuery = useApprovals(project, "pending");
  const approvals = useMemo(() => approvalsQuery.data ?? [], [approvalsQuery.data]);
  const now = useApprovalClock(approvals);
  const signOut = useSignOut();
  const approveGate = useCan("approve_requests");

  const Page = notice ? null : phonePageFor(routeId);
  const title = known ? projectLabel(known) : (project ?? PHONE_COPY.noProject);
  const tab = phoneTabOf(routeId);

  return (
    <div data-testid="phone-frame" data-route={routeId ?? ""} className="flex h-dvh min-w-0 flex-col bg-surface-0 text-text-primary">
      <header data-testid="phone-header" className="flex shrink-0 items-center gap-2 border-b border-border-1 bg-surface-0 pt-safe-top pr-2 pl-4">
        <p data-testid="phone-project-name" className="flex h-topbar-height min-w-0 flex-1 items-center type-label text-text-primary">
          <span className="truncate">{title}</span>
        </p>
        {user ? (
          <Menu
            align="end"
            trigger={
              <Button variant="ghost" iconOnly icon={UserCircleIcon} aria-label={PHONE_COPY.accountLabel(user.name)} data-testid="phone-account-trigger" />
            }
            items={[
              { header: user.name, lines: [user.email], testId: "phone-account-header" },
              { separator: true, key: "before-sign-out" },
              { label: PHONE_COPY.signOut, icon: SignOutIcon, onSelect: signOut, testId: "phone-sign-out" },
            ]}
          />
        ) : null}
      </header>

      <main data-testid="phone-page" className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
        {notice ? (
          <OpenOnDesktop page={PHONE_COPY.noProject} title={notice.title} body={notice.body} />
        ) : Page && project ? (
          <Page project={project} />
        ) : (
          <OpenOnDesktop page={routeName(routeId)} />
        )}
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
