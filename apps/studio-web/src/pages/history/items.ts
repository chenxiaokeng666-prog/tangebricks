import type { PlainSummary } from "@tangebricks/blueprint";
import { changeCount, describeChange } from "../../copy/changes.ts";
import type { StudioAuditLogEntry } from "../../api.ts";
import type { TimelineActor, TimelineChange, TimelineDeploy, TimelineEntry } from "../../data/timeline.ts";
import type { ListRowItem } from "../../ui/list-row.tsx";
import type { Status } from "../../ui/tag.tsx";

// Story 8.7: History's page logic, kept pure so it is unit tested. What a timeline row says (a plain title, the type,
// who and when), the words for a deploy and its outcome, who an author is ("You", an agent's name), and what the audit
// log's actions mean in plain words. UI copy uses the plain names (EXPERIENCE.md Voice and Tone); revision numbers and
// raw ids stay as the server sent them.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Just now", "5 min ago", "3 h ago", "2 d ago"; the absolute time goes in a tooltip. */
export function relativeAge(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "Just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

/** The absolute time, for a tooltip; nothing for a time that does not parse. */
export function absoluteTime(iso: string): string | undefined {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? undefined : at.toLocaleString();
}

/** Who did it: "You" for the signed-in person, an agent by its name, anyone else by their id. */
export function authorName(actor: TimelineActor, userId: string | null): string {
  if (actor.type === "agent") return (actor.client ?? actor.id).replace(/^agent:/, "") || "Coding agent";
  const id = actor.id.replace(/^user:/, "");
  return userId !== null && id === userId ? "You" : id;
}

/** Who an author key (`agent:<name>`, `user:<id>`) names, for an author in the URL the loaded timeline doesn't list. */
export function authorKeyName(key: string, userId: string | null): string {
  if (key.startsWith("agent:")) return authorName({ type: "agent", id: key }, userId);
  return authorName({ type: "human", id: key }, userId);
}

const REVERT = /^Revert to (?:revision |r)(\d+)\b/;

/** A change's plain title: what it does, from its ops ("Add the invoices data table and 1 more change"). */
export function changeTitle(change: Pick<TimelineChange, "summary" | "ops">): string {
  const revert = REVERT.exec(change.summary);
  if (revert) return `Went back to revision ${revert[1]}`;
  const [first] = change.ops;
  if (!first) return change.summary.trim() || "Changed nothing";
  const rest = change.ops.length - 1;
  return rest === 0 ? describeChange(first) : `${describeChange(first)} and ${rest} more ${rest === 1 ? "change" : "changes"}`;
}

/** An environment in a sentence: "production", "preview", "the sandbox". */
export function envWords(env: string): string {
  if (env === "sandbox") return "the sandbox";
  return env || "an environment";
}

const FAILED = new Set(["failed", "error", "errored", "refused", "rejected"]);
const RUNNING = new Set(["running", "pending", "queued", "started", "in_progress"]);

/** How a deploy ended, as a status tag: failed or still running; a deploy that succeeded needs no tag. */
export function deployOutcome(deploy: Pick<TimelineDeploy, "status">): { status: Status; word: string } | null {
  const status = deploy.status.toLowerCase();
  if (FAILED.has(status)) return { status: "danger", word: "Failed" };
  if (RUNNING.has(status)) return { status: "info", word: "In progress" };
  return null;
}

function isRollback(deploy: Pick<TimelineDeploy, "action">): boolean {
  return deploy.action.includes("rollback");
}

/** A deploy's plain title ("Deployed revision 4 to production", "Rolled back preview to revision 3"). */
export function deployTitle(deploy: Pick<TimelineDeploy, "revision" | "env" | "status" | "action">): string {
  const rev = deploy.revision !== null ? `revision ${deploy.revision}` : "the project";
  const env = envWords(deploy.env);
  const failed = deployOutcome(deploy)?.status === "danger";
  if (isRollback(deploy)) return failed ? `Rolling back ${env} to ${rev} failed` : `Rolled back ${env} to ${rev}`;
  return failed ? `Deploying ${rev} to ${env} failed` : `Deployed ${rev} to ${env}`;
}

function entryTitle(entry: TimelineEntry): string {
  return entry.kind === "change" ? changeTitle(entry) : deployTitle(entry);
}

/** A timeline row: the plain title; the type, the author and the revision; the age at the end. */
export function timelineRow(entry: TimelineEntry, userId: string | null, now: number): ListRowItem {
  const who = authorName(entry.actor, userId);
  const outcome = entry.kind === "deploy" ? deployOutcome(entry) : null;
  return {
    id: entry.id,
    title: entryTitle(entry),
    secondary: entry.kind === "change" ? `Change · ${who} · revision ${entry.revision}` : `Deploy · ${who}`,
    meta: relativeAge(entry.at, now),
    ...(outcome ? { status: outcome } : {}),
  };
}

/** The list row id of a selection: a revision (the path) or a deploy (`?deploy=`). */
export function selectedRowId(revision: string | null, deploy: string | undefined): string | null {
  if (revision !== null) return `rev:${revision}`;
  return deploy ? `deploy:${deploy}` : null;
}

/** The newest revision in the timeline: the only one Undo is offered on. */
export function latestRevision(entries: readonly TimelineEntry[]): number | null {
  let latest: number | null = null;
  for (const e of entries) if (e.kind === "change" && (latest === null || e.revision > latest)) latest = e.revision;
  return latest;
}

/** A plain summary as one sentence ("Adds the table Invoices"), lower-cased to follow "This ...". */
function lowerFirst(sentence: string): string {
  return sentence.length === 0 ? sentence : sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

/** What a revert to `target` does, for its confirm: the plain summary of the change from the latest revision to it. */
export function revertConsequence(target: number, latest: number, summary: PlainSummary | null): string {
  const after = latest - target;
  const kept = `The ${changeCount(after)} made after revision ${target} ${after === 1 ? "stays" : "stay"} in History.`;
  if (!summary || summary.sentence === "Changes nothing") return `Studio makes a new revision that puts your app back as it was at revision ${target}. ${kept}`;
  return `Studio makes a new revision that ${lowerFirst(summary.sentence)}. ${kept}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The audit log.

const AUDIT_ACTIONS: ReadonlyArray<[prefix: string, words: string]> = [
  ["project.ops", "Changed the project"],
  ["project.revert", "Went back to an earlier revision"],
  ["project.retention_settings", "Changed the data retention settings"],
  // Story 8.14: studio-api writes suggested changes and approval requests as project.proposal.* and project.approval.*.
  ["project.proposal.create", "Suggested a change"],
  ["project.proposal.accept", "Accepted a suggested change"],
  ["project.proposal.partially_accept", "Accepted part of a suggested change"],
  ["project.proposal.reject", "Rejected a suggested change"],
  ["project.approval.request", "Asked for approval"],
  ["project.approval.approve", "Approved a request"],
  ["project.approval.reject", "Rejected a request"],
  ["project.approval.consume", "Used an approval"],
  ["project.approval.release", "Released an approval"],
  ["mcp.apply_ops", "Sent changes from a coding agent"],
  ["mcp.deploy_apply", "Asked to deploy from a coding agent"],
  ["project.build", "Built the project"],
  ["proposal.", "Reviewed a suggested change"],
  ["approval.", "Decided an approval request"],
  ["environment.deploy", "Deployed"],
  ["environment.promote", "Promoted to production"],
  ["environment.rollback", "Rolled back a deploy"],
  ["deploy.", "Deployed"],
  ["cloudflare_token.use", "Used the Cloudflare connection"],
  ["cloudflare_token.", "Changed the Cloudflare connection"],
  ["connection.", "Changed a connection"],
  ["secret.", "Changed a secret"],
  ["org.mcp_token.", "Changed an agent's access"],
  ["data_browser.", "Changed records"],
  ["workflow.run", "Ran a workflow"],
];

/** What an audit entry's action means, in plain words; an action we have no words for is read out from its name. */
export function auditActionWords(action: string): string {
  const known = AUDIT_ACTIONS.find(([prefix]) => action.startsWith(prefix));
  if (known) return known[1];
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Recorded an action";
}

/** Who an audit entry names: "You", an agent by its name, anyone else as the log has them. */
export function auditActorName(entry: Pick<StudioAuditLogEntry, "actor" | "actorId" | "actorType">, userId: string | null): string {
  const raw = entry.actor || entry.actorId || "";
  if (entry.actorType === "agent" || raw.startsWith("agent:")) return raw.replace(/^agent:/, "") || "Coding agent";
  const id = raw.replace(/^user:/, "");
  return userId !== null && (id === userId || entry.actorId === userId) ? "You" : id || "Someone";
}
