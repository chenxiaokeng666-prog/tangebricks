import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { Op } from "@tangebricks/blueprint";
import { fetchActivityEvents, fetchRevisionHistory } from "../api.ts";
import type { ActivityFeedEventPayload } from "../api.ts";
import type { RevisionSummary } from "../types.ts";

// Story 8.7 (AD-7; EXPERIENCE.md History): a project's history as one timeline. The changes (revisions, from the
// revisions endpoint, with their ops) and the deploys (the activity endpoint's deploy events) are merged into one list,
// newest first. The key is `['p', projectId, 'timeline', filters]`; the filters (author, type, time) are applied to the
// merged list, so every filtered view also knows the full list (the author choices, a selected row a filter hides). No
// polling: the project WebSocket's `revision` and `deploy` frames invalidate every timeline key
// (`invalidateTimelineOnFrame`). History reads it, and Overview's Recent activity reuses it (story 8.8).

/** The newest revisions the timeline loads (the server pages revisions; older ones are not listed). */
const TIMELINE_REVISIONS = 200;
/** The newest deploys the timeline loads. */
const TIMELINE_DEPLOYS = 200;

export interface TimelineActor {
  type: "human" | "agent";
  id: string;
  client?: string;
}

interface TimelineEntryBase {
  /** `rev:<n>` or `deploy:<deployId>`: unique across both kinds. */
  id: string;
  /** ISO time. */
  at: string;
  actor: TimelineActor;
  /** Who did it, as one key (`agent:<name>`, `user:<id>`): the author filter's value. */
  authorKey: string;
}

/** A change: one revision of the project. */
export interface TimelineChange extends TimelineEntryBase {
  kind: "change";
  revision: number;
  parentRevision: number;
  /** What the author wrote; plain titles come from the ops (src/pages/history). */
  summary: string;
  ops: Op[];
}

/** A deploy (or a rollback) of a revision to an environment. */
export interface TimelineDeploy extends TimelineEntryBase {
  kind: "deploy";
  deployId: string;
  revision: number | null;
  env: string;
  /** The server's status word (succeeded, failed, ...). */
  status: string;
  /** The server's action (environment.deploy, deploy.rollback, ...). */
  action: string;
}

export type TimelineEntry = TimelineChange | TimelineDeploy;

export type TimelineType = "changes" | "deploys";
export type TimelineSince = "24h" | "7d" | "30d";

export interface TimelineFilters {
  /** An author key (`agent:<name>`, `user:<id>`). */
  author?: string;
  type?: TimelineType;
  since?: TimelineSince;
}

export interface Timeline {
  /** Every entry loaded, newest first. */
  all: TimelineEntry[];
  /** The entries the filters keep, newest first. */
  entries: TimelineEntry[];
  /** Everyone who appears in the timeline, in order of their newest entry. */
  authors: Array<{ key: string; actor: TimelineActor }>;
  /** True when the project has revisions older than the ones loaded. */
  hasOlder: boolean;
}

/** The author filter's key: an agent by its name, a person by their id. */
export function authorKeyOf(actor: TimelineActor): string {
  if (actor.type === "agent") return `agent:${(actor.client ?? actor.id).replace(/^agent:/, "")}`;
  return `user:${actor.id.replace(/^user:/, "")}`;
}

function actorOf(author: { type: "human" | "agent"; id: string; client?: string }): TimelineActor {
  const id = author.type === "human" ? author.id.replace(/^user:/, "") : author.id;
  return { type: author.type, id, ...(author.client ? { client: author.client } : {}) };
}

export function changeEntry(rev: RevisionSummary): TimelineChange {
  const actor = actorOf(rev.author);
  return {
    kind: "change",
    id: `rev:${rev.revision}`,
    at: rev.createdAt,
    actor,
    authorKey: authorKeyOf(actor),
    revision: rev.revision,
    parentRevision: typeof rev.parentRevision === "number" ? rev.parentRevision : Math.max(0, rev.revision - 1),
    summary: rev.summary ?? "",
    ops: (rev.ops ?? []) as unknown as Op[],
  };
}

export function deployEntry(event: ActivityFeedEventPayload): TimelineDeploy {
  const details = event.details ?? {};
  const actor = actorOf(event.actor);
  const deployId = typeof details.deployId === "string" && details.deployId ? details.deployId : event.id.replace(/^deploy_/, "");
  const env = typeof details.env === "string" ? details.env : typeof details.envName === "string" ? details.envName : "preview";
  return {
    kind: "deploy",
    id: `deploy:${deployId}`,
    at: event.timestamp,
    actor,
    authorKey: authorKeyOf(actor),
    deployId,
    revision: typeof event.revision === "number" ? event.revision : null,
    env,
    status: typeof details.status === "string" ? details.status : "",
    action: event.action,
  };
}

function timeOf(entry: TimelineEntry): number {
  const t = Date.parse(entry.at);
  return Number.isNaN(t) ? 0 : t;
}

/** Newest first; at the same moment a deploy comes before the change it shipped, and later revisions first. */
export function mergeTimeline(changes: readonly TimelineChange[], deploys: readonly TimelineDeploy[]): TimelineEntry[] {
  return [...changes, ...deploys].sort((a, b) => {
    const dt = timeOf(b) - timeOf(a);
    if (dt !== 0) return dt;
    if (a.kind !== b.kind) return a.kind === "deploy" ? -1 : 1;
    if (a.kind === "change" && b.kind === "change") return b.revision - a.revision;
    return 0;
  });
}

const HOUR = 3_600_000;
const SINCE_MS: Record<TimelineSince, number> = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR };

/** The entries the filters keep. `now` decides the time window. */
export function filterTimeline(entries: readonly TimelineEntry[], filters: TimelineFilters, now: number): TimelineEntry[] {
  const since = filters.since ? now - SINCE_MS[filters.since] : null;
  return entries.filter((e) => {
    if (filters.type === "changes" && e.kind !== "change") return false;
    if (filters.type === "deploys" && e.kind !== "deploy") return false;
    if (filters.author && e.authorKey !== filters.author) return false;
    if (since !== null) {
      const t = Date.parse(e.at);
      if (!Number.isNaN(t) && t < since) return false;
    }
    return true;
  });
}

export function timelineAuthors(entries: readonly TimelineEntry[]): Timeline["authors"] {
  const seen = new Map<string, TimelineActor>();
  for (const e of entries) if (!seen.has(e.authorKey)) seen.set(e.authorKey, e.actor);
  return [...seen.entries()].map(([key, actor]) => ({ key, actor }));
}

/** Loads the newest revisions and deploys and merges them. Either request failing fails the timeline. */
async function loadTimeline(projectId: string): Promise<Pick<Timeline, "all" | "hasOlder">> {
  const [page, deploys] = await Promise.all([
    fetchRevisionHistory(projectId, { limit: TIMELINE_REVISIONS }),
    fetchActivityEvents(projectId, { type: "deploy", limit: TIMELINE_DEPLOYS }),
  ]);
  const changes = page.revisions.map(changeEntry);
  const shipped = deploys.filter((e) => e.type === "deploy").map(deployEntry);
  return { all: mergeTimeline(changes, shipped), hasOlder: page.hasMore };
}

/** The filters as the key holds them: only the ones set, so `{}` and `{ type: undefined }` share a key. */
function keyFilters(filters: TimelineFilters): TimelineFilters {
  return {
    ...(filters.author ? { author: filters.author } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.since ? { since: filters.since } : {}),
  };
}

/** `['p', projectId, 'timeline', filters]`; without filters, the prefix every timeline key shares. */
export function timelineKey(projectId: string, filters?: TimelineFilters) {
  return filters ? (["p", projectId, "timeline", keyFilters(filters)] as const) : (["p", projectId, "timeline"] as const);
}

/** The project's timeline, filtered. While a new filter loads, the last list stays on screen. */
export function useTimeline(projectId: string | null, filters: TimelineFilters = {}) {
  return useQuery({
    queryKey: timelineKey(projectId ?? "", filters),
    queryFn: async (): Promise<Timeline> => {
      const { all, hasOlder } = await loadTimeline(projectId ?? "");
      return { all, entries: filterTimeline(all, filters, Date.now()), authors: timelineAuthors(all), hasOlder };
    },
    enabled: Boolean(projectId),
    placeholderData: keepPreviousData,
  });
}

/** Marks every timeline of the project stale (each filter's), so an open History loads it again. */
export function invalidateTimeline(client: QueryClient | null | undefined, projectId: string): void {
  if (!client || !projectId) return;
  void client.invalidateQueries({ queryKey: timelineKey(projectId) });
}

/** The WebSocket frames that change the history: a new revision (live or caught up), a deploy, a reconnect. */
const TIMELINE_FRAMES = new Set(["revision", "catchup", "deploy", "connected"]);

/**
 * The project WebSocket's frame handler calls this with each frame's type (useLiveProjectSync): a frame that changes
 * the history invalidates the timeline and the audit log. Kept apart from the handler's branches, so it is one line
 * there.
 */
export function invalidateTimelineOnFrame(client: QueryClient | null | undefined, projectId: string, frameType: unknown): void {
  if (!client || !projectId || typeof frameType !== "string" || !TIMELINE_FRAMES.has(frameType)) return;
  invalidateTimeline(client, projectId);
  void client.invalidateQueries({ queryKey: ["p", projectId, "audit"] });
}
