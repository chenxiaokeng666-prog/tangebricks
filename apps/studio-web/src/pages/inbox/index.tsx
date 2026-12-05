import { RobotIcon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { RISKY_EMPTY } from "../../copy/changes.ts";
import { describeError } from "../../copy/errors.ts";
import { useProposals } from "../../data/proposals.ts";
import { navigateToTarget } from "../../shell/navigate-target.ts";
import { sidebarTarget } from "../../shell/sidebar-items.ts";
import { useStudioStore } from "../../store.ts";
import { Callout } from "../../ui/callout.tsx";
import { List } from "../../ui/list-row.tsx";
import type { ListSelectHow } from "../../ui/list-row.tsx";
import type { EmptyStateProps } from "../../ui/empty-state.tsx";
import { PageHeader } from "../../ui/page-header.tsx";
import { Switch } from "../../ui/switch.tsx";
import { InboxDetail } from "./detail.tsx";
import { inboxItems, inboxRow } from "./items.ts";
import type { InboxFilter, InboxShow } from "./items.ts";

// Story 8.1 (EXPERIENCE.md Inbox, Component Patterns list + detail; AD-2, AD-7): the thinnest real Inbox. A list of the
// project's suggested changes, newest first, beside the selected one's detail, like email. What is shown is in the URL:
// the selected item is the path (`/p/$project/inbox/$itemId`, the raw server id) and the filter is the search
// (`?show=done` lists accepted and rejected items; story 8.4 adds `?filter=risky`, the items the server marks risky).
// Rows carry tags: Risky, from the server's risk (AD-9), and the change count. The list is one tab stop; Up and Down move through it and the
// detail follows. The data comes only from the proposals hook (src/data/proposals.ts), which the project WebSocket
// keeps fresh. States: loading skeleton rows, the teaching empty state, an error with Retry, and for a viewer the
// actions disabled with the reason.

/** How often the ages ("5 min ago") are worked out again; a clock, not a data poll. */
const AGE_TICK_MS = 30_000;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export interface InboxPageProps {
  project: string;
  /** The selected item's id, from the path; null when none is selected. */
  itemId: string | null;
  show: InboxShow;
  filter: InboxFilter;
}

export function InboxPage({ project, itemId, show, filter }: InboxPageProps) {
  const navigate = useNavigate();
  const now = useNow();
  const userId = useStudioStore((s) => s.user?.id ?? null);
  const environment = useStudioStore((s) => s.view.environment);
  const openReviewFromInbox = useStudioStore((s) => s.openReviewFromInbox);
  const query = useProposals(project);
  const all = useMemo(() => query.data ?? [], [query.data]);
  const pending = useMemo(() => inboxItems(all, "pending", filter), [all, filter]);
  const done = useMemo(() => inboxItems(all, "done", filter), [all, filter]);
  const shown = show === "done" ? done : pending;
  const rows = useMemo(() => shown.map((p) => inboxRow(p, userId, now)), [shown, userId, now]);
  // The selected item is looked up among all items, so an item just accepted stays open after it moves to done.
  const selected = itemId ? (all.find((p) => p.proposalId === itemId) ?? null) : null;
  const missing = itemId !== null && query.isSuccess && selected === null;

  const select = (id: string, how: ListSelectHow) =>
    void navigate({
      to: "/p/$project/inbox/$itemId",
      params: { project, itemId: id },
      search: (prev) => prev,
      // Moving through the list with the arrow keys replaces the entry, so Back leaves the list rather than stepping
      // through every row passed; a click or Enter on a row adds one, so Back returns to the item before.
      replace: how === "move" && itemId !== null,
    });
  const setSearch = (patch: { show?: "done" | undefined; filter?: "risky" | undefined }) => {
    if (itemId) void navigate({ to: "/p/$project/inbox/$itemId", params: { project, itemId }, search: (prev) => ({ ...prev, ...patch }), replace: true });
    else void navigate({ to: "/p/$project/inbox", params: { project }, search: (prev) => ({ ...prev, ...patch }), replace: true });
  };
  const setShow = (value: string) => setSearch({ show: value === "done" ? "done" : undefined });
  const setRiskyOnly = (on: boolean) => setSearch({ filter: on ? "risky" : undefined });

  // The teaching empty state (EXPERIENCE.md: suggested change is taught here). Connecting an agent lives on the Agents
  // page, a stand-in until epic 11, so the action goes where the sidebar's Agents item goes.
  const agents = sidebarTarget("agents", { project, org: "", env: environment === "preview" ? undefined : environment });
  const empty: EmptyStateProps =
    filter === "risky" && all.some((p) => (show === "done" ? p.status !== "pending" : p.status === "pending"))
      ? {
          title: RISKY_EMPTY.title,
          body: RISKY_EMPTY.body,
          action: { label: RISKY_EMPTY.action, onClick: () => setRiskyOnly(false) },
        }
      : show === "done"
        ? {
            title: "Suggested changes you accept or reject move here.",
            body: "Nothing has been accepted or rejected yet.",
            action: { label: "Show changes to review", onClick: () => setShow("pending") },
          }
        : {
            title: "Your coding agent's suggested changes wait here for your review.",
            body: "Connect a coding agent and ask it for a change. Nothing changes in your app until you accept it.",
            action: {
              label: "Connect your coding agent",
              icon: RobotIcon,
              onClick: () => navigateToTarget(navigate, agents),
            },
          };

  const failure = query.isError ? describeError(query.error) : null;
  // When the list could not load, the list's error (with Retry) is the whole answer: no detail beside it, which could
  // only say "Loading" for an item that is not coming.
  const showDetail = !failure && (itemId !== null || rows.length > 0);

  return (
    <div data-testid="view-inbox" data-show={show} data-filter={filter} className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Inbox"
        description="Review what your coding agents suggest. Nothing changes until you accept."
        tabs={{
          label: "Show",
          value: show,
          onValueChange: setShow,
          items: [
            { value: "pending", label: "To review", ...(query.isSuccess ? { count: pending.length } : {}) },
            { value: "done", label: "Done", ...(query.isSuccess ? { count: done.length } : {}) },
          ],
        }}
      />
      <Switch label="Only risky changes" checked={filter === "risky"} onCheckedChange={setRiskyOnly} className="self-start" />
      <div className="flex min-w-0 items-start gap-6">
        <List
          label={show === "done" ? "Done suggested changes" : "Suggested changes to review"}
          items={rows}
          density="two-line"
          selectedId={itemId}
          onSelect={select}
          loading={query.isPending && query.fetchStatus !== "idle"}
          error={
            failure
              ? {
                  sentence: failure.text,
                  ...(failure.details ? { details: failure.details } : {}),
                  onRetry: () => void query.refetch(),
                  retrying: query.isFetching,
                }
              : undefined
          }
          empty={empty}
          className={showDetail ? "w-inspector-width shrink-0" : "flex-1"}
        />
        {showDetail ? (
          <section aria-label="Selected suggested change" className="flex min-w-0 flex-1 flex-col gap-4">
            {missing ? (
              <div data-testid="inbox-missing">
                <Callout variant="info" title="This item no longer exists.">
                  It may have been removed. Pick another item from the list.
                </Callout>
              </div>
            ) : selected ? (
              <InboxDetail
                key={selected.proposalId}
                project={project}
                proposal={selected}
                userId={userId}
                now={now}
                onShowOnCanvas={(workflowId) => {
                  // The review bar offers "Back to Inbox" for a preview opened from here; the chosen changes ride along
                  // as the review draft the detail keeps.
                  openReviewFromInbox(selected.proposalId);
                  void navigate({
                    to: "/p/$project/workflows/$workflowId",
                    params: { project, workflowId },
                    // The canvas opens the proposal preview the URL names (`?proposal=`); its review bar leads back here.
                    search: { proposal: selected.proposalId },
                  });
                }}
              />
            ) : (
              <p data-testid="inbox-no-selection" className="rounded-md elev-sunk px-4 py-6 type-body text-text-secondary">
                {query.isSuccess ? "Pick an item to see what it changes." : "Loading the item."}
              </p>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
