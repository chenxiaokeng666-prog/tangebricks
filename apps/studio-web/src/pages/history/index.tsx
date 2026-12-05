import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { describeError } from "../../copy/errors.ts";
import { useTimeline } from "../../data/timeline.ts";
import type { TimelineChange, TimelineFilters, TimelineSince, TimelineType } from "../../data/timeline.ts";
import type { HistorySearch } from "../../navigation.ts";
import { navigateToTarget } from "../../shell/navigate-target.ts";
import { sidebarTarget } from "../../shell/sidebar-items.ts";
import { useStudioStore } from "../../store.ts";
import { Callout } from "../../ui/callout.tsx";
import type { EmptyStateProps } from "../../ui/empty-state.tsx";
import { Field } from "../../ui/field.tsx";
import { List } from "../../ui/list-row.tsx";
import type { ListSelectHow } from "../../ui/list-row.tsx";
import { PageHeader } from "../../ui/page-header.tsx";
import { Select } from "../../ui/select.tsx";
import { AuditLogTab } from "./audit.tsx";
import { DeployDetail, RevisionDetail } from "./detail.tsx";
import { authorName, latestRevision, selectedRowId, timelineRow } from "./items.ts";
import { RetentionTab } from "./retention.tsx";

// Story 8.7 (EXPERIENCE.md History, Component Patterns list + detail; AD-2, AD-7, AD-13): History as one timeline. A
// list of the project's changes and deploys, newest first, beside the selected row's detail. What is shown is in the
// URL: the selected revision is the path (`/p/$project/history/$revision`), a selected deploy is `?deploy=<id>`, and the
// tab, the filters (author, type, time) and the compared revision are the search; a reload restores all of it, and a
// value the timeline does not know is dropped from the URL. The list is one tab stop and the arrow keys move through it
// with the detail following. The data comes only from the timeline hook (src/data/timeline.ts), which the project
// WebSocket keeps fresh. The audit log and the data retention settings (moved here from the legacy view, unchanged until
// Settings ships) are tabs.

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

const ANY = "any";

const TYPE_OPTIONS = [
  { value: ANY, label: "Changes and deploys" },
  { value: "changes", label: "Changes" },
  { value: "deploys", label: "Deploys" },
];

const SINCE_OPTIONS = [
  { value: ANY, label: "Any time" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
];

export interface HistoryPageProps {
  project: string;
  /** The selected revision, from the path; null when none is selected. */
  revision: string | null;
  search: HistorySearch;
}

export function HistoryPage({ project, revision, search }: HistoryPageProps) {
  const navigate = useNavigate();
  const now = useNow();
  const userId = useStudioStore((s) => s.user?.id ?? null);
  const environment = useStudioStore((s) => s.view.environment);
  const tab = search.tab ?? "timeline";
  const filters: TimelineFilters = useMemo(
    () => ({
      ...(search.author ? { author: search.author } : {}),
      ...(search.type ? { type: search.type as TimelineType } : {}),
      ...(search.since ? { since: search.since as TimelineSince } : {}),
    }),
    [search.author, search.type, search.since],
  );
  const query = useTimeline(project, filters);
  const timeline = query.data;
  const all = useMemo(() => timeline?.all ?? [], [timeline]);
  const changes = useMemo(() => all.filter((e): e is TimelineChange => e.kind === "change"), [all]);
  const rows = useMemo(() => (timeline?.entries ?? []).map((e) => timelineRow(e, userId, now)), [timeline, userId, now]);
  const latest = latestRevision(all);
  const selectedId = selectedRowId(revision, search.deploy);
  // Looked up among every entry, so a row a filter hides stays open.
  const selected = selectedId ? (all.find((e) => e.id === selectedId) ?? null) : null;
  const settled = query.isSuccess && !query.isFetching && !query.isPlaceholderData;
  const missing = selectedId !== null && settled && selected === null;
  const compare = search.compare !== undefined ? Number(search.compare) : null;
  const [announcement, setAnnouncement] = useState("");

  /** Goes to the timeline with `revision` selected (or none), the search changed by `patch`. */
  const go = (to: string | null, patch: Partial<HistorySearch>, replace = false) => {
    if (to !== null)
      void navigate({ to: "/p/$project/history/$revision", params: { project, revision: to }, search: (prev) => ({ ...prev, ...patch }), replace });
    else void navigate({ to: "/p/$project/history", params: { project }, search: (prev) => ({ ...prev, ...patch }), replace });
  };

  const select = (id: string, how: ListSelectHow) => {
    // Moving through the list with the arrow keys replaces the entry, so Back leaves the list rather than stepping
    // through every row passed; a click or Enter adds one.
    const replace = how === "move" && selectedId !== null;
    if (id.startsWith("rev:")) go(id.slice(4), { deploy: undefined, compare: undefined }, replace);
    else go(null, { deploy: id.slice(7), compare: undefined }, replace);
  };

  // A URL the timeline does not know is corrected once the timeline has loaded: an unknown author, a compared revision
  // that is the selected one or not listed, a deploy beside a selected revision.
  useEffect(() => {
    if (!settled || !timeline) return;
    const patch: Partial<HistorySearch> = {};
    if (search.author && !timeline.authors.some((a) => a.key === search.author)) patch.author = undefined;
    if (search.compare !== undefined && (revision === null || search.compare === revision || !changes.some((c) => String(c.revision) === search.compare)))
      patch.compare = undefined;
    if (search.deploy && revision !== null) patch.deploy = undefined;
    if (Object.keys(patch).length > 0) go(revision, patch, true);
    // `go` is rebuilt each render; the inputs it reads are listed.
  }, [settled, timeline, search.author, search.compare, search.deploy, revision, changes]);

  const setFilter = (key: "author" | "type" | "since", value: string | null) => go(revision, { [key]: value && value !== ANY ? value : undefined }, true);
  const setTab = (value: string) => go(revision, { tab: value === "timeline" ? undefined : (value as HistorySearch["tab"]) }, true);

  const authorOptions = useMemo(
    () => [{ value: ANY, label: "Anyone" }, ...(timeline?.authors ?? []).map((a) => ({ value: a.key, label: authorName(a.actor, userId) }))],
    [timeline, userId],
  );

  const filtered = Boolean(search.author || search.type || search.since);
  const overview = sidebarTarget("overview", { project, org: "", env: environment === "preview" ? undefined : environment });
  // The teaching empty state (EXPERIENCE.md: History teaches that every change is a revision you can go back to).
  const empty: EmptyStateProps = filtered
    ? {
        title: "Nothing in the history matches these filters.",
        body: "Clear the filters to see every change and deploy.",
        action: { label: "Clear filters", onClick: () => go(revision, { author: undefined, type: undefined, since: undefined }, true) },
      }
    : {
        title: "Every change to your app and every deploy shows here.",
        body: "Change something by hand or accept a suggested change, and it appears here. You can undo it from here too.",
        action: { label: "Go to Overview", onClick: () => navigateToTarget(navigate, overview) },
      };

  const failure = query.isError ? describeError(query.error) : null;
  const showDetail = !failure && (selectedId !== null || rows.length > 0);

  return (
    <div data-testid="view-history" data-tab={tab} className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title="History"
        description="Every change to your app and every deploy, newest first. Undo the latest change, or go back to an earlier one."
        tabs={{
          label: "History",
          value: tab,
          onValueChange: setTab,
          items: [
            { value: "timeline", label: "Timeline" },
            { value: "audit", label: "Audit log" },
            { value: "retention", label: "Data retention" },
          ],
        }}
      />

      <p role="status" data-testid="history-announcement" className="sr-only">
        {announcement}
      </p>

      {tab === "audit" ? (
        <AuditLogTab project={project} userId={userId} now={now} />
      ) : tab === "retention" ? (
        <RetentionTab project={project} />
      ) : (
        <div className="flex min-w-0 flex-col gap-4">
          <div data-testid="history-filters" className="flex min-w-0 flex-wrap items-start gap-4">
            <Field label="Author" className="w-56">
              <Select
                options={authorOptions}
                value={search.author ?? ANY}
                loading={query.isPending && query.fetchStatus !== "idle"}
                onValueChange={(value) => setFilter("author", value)}
              />
            </Field>
            <Field label="Type" className="w-56">
              <Select options={TYPE_OPTIONS} value={search.type ?? ANY} onValueChange={(value) => setFilter("type", value)} />
            </Field>
            <Field label="Time" className="w-56">
              <Select options={SINCE_OPTIONS} value={search.since ?? ANY} onValueChange={(value) => setFilter("since", value)} />
            </Field>
          </div>

          <div className="flex min-w-0 items-start gap-6">
            <List
              label="Changes and deploys"
              items={rows}
              density="two-line"
              selectedId={selectedId}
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
              <section aria-label="Selected change or deploy" className="flex min-w-0 flex-1 flex-col gap-4">
                {missing ? (
                  <div data-testid="history-missing">
                    <Callout variant="info" title="This change no longer exists.">
                      It may be older than the history Studio shows. Pick another change from the list.
                    </Callout>
                  </div>
                ) : selected?.kind === "change" && latest !== null ? (
                  <RevisionDetail
                    key={selected.id}
                    project={project}
                    change={selected}
                    changes={changes}
                    latest={latest}
                    compare={compare}
                    onCompare={(rev) => go(String(selected.revision), { compare: rev !== null ? String(rev) : undefined }, true)}
                    onReverted={(rev) => {
                      setAnnouncement(`Revision ${rev} created.`);
                      go(String(rev), { compare: undefined, deploy: undefined });
                    }}
                    userId={userId}
                    now={now}
                  />
                ) : selected?.kind === "deploy" ? (
                  <DeployDetail
                    key={selected.id}
                    deploy={selected}
                    onShowRevision={
                      selected.revision !== null && changes.some((c) => c.revision === selected.revision)
                        ? (rev) => go(String(rev), { deploy: undefined, compare: undefined })
                        : null
                    }
                    userId={userId}
                    now={now}
                  />
                ) : (
                  <p data-testid="history-no-selection" className="rounded-md elev-sunk px-4 py-6 type-body text-text-secondary">
                    {query.isSuccess ? "Pick a change or a deploy to see what it did." : "Loading the history."}
                  </p>
                )}
                {timeline?.hasOlder ? (
                  <p data-testid="history-older" className="type-caption text-text-secondary">
                    Studio lists the latest {changes.length} changes.
                  </p>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
