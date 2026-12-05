import { changeCount } from "../../copy/changes.ts";
import type { ProposalRecord } from "../../types.ts";
import type { ListRowItem } from "../../ui/list-row.tsx";

// Story 8.1: the Inbox's page logic, kept pure so it is unit tested. Which items a filter shows and in what order
// (newest first), and what a row says: the title, the agent, the change count and the age. Story 8.4: the Risky tag
// and the risky filter, both read from the risk the server put on the item (AD-9; the UI never works risk out).

export type InboxShow = "pending" | "done";
export type InboxFilter = "all" | "risky";

/** True when the server marked the item risky. */
export function isRisky(proposal: ProposalRecord): boolean {
  return proposal.risk?.level === "risky";
}

/** The risk as a tag: Risky (danger) or Normal; null when the server gave none. */
export function riskTag(proposal: ProposalRecord): { status: "danger" | "neutral"; word: string } | null {
  const level = proposal.risk?.level;
  if (level === "risky") return { status: "danger", word: "Risky" };
  if (level === "normal") return { status: "neutral", word: "Normal" };
  return null;
}

export function isPending(proposal: ProposalRecord): boolean {
  return proposal.status === "pending";
}

/**
 * The items a filter shows, newest first: pending ones, or (`show=done`) the accepted and rejected ones; with
 * `filter=risky`, only those the server marked risky.
 */
export function inboxItems(proposals: readonly ProposalRecord[], show: InboxShow, filter: InboxFilter = "all"): ProposalRecord[] {
  return proposals
    .filter((p) => (show === "done" ? !isPending(p) : isPending(p)))
    .filter((p) => filter === "all" || isRisky(p))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** The title: the summary's first line (the full summary shows in the detail). */
export function proposalTitle(proposal: ProposalRecord): string {
  const first = (proposal.summary ?? "").split(/\r?\n/)[0]?.trim() ?? "";
  return first.length > 0 ? first : "Suggested change";
}

/** Who suggested it: the agent's name, "You" for the signed-in person, or the person's id. */
export function proposerName(proposal: ProposalRecord, userId: string | null): string {
  const actor = proposal.actor;
  if (actor.type === "agent") return (actor.client ?? actor.id).replace(/^agent:/, "") || "Coding agent";
  return userId !== null && actor.id === userId ? "You" : actor.id;
}

/** What happened to a done item, as its status word. */
export function outcome(proposal: ProposalRecord): { status: "ok" | "neutral"; word: string } | null {
  switch (proposal.status) {
    case "accepted":
      return { status: "ok", word: "Accepted" };
    case "partially_accepted":
      return { status: "ok", word: "Partly accepted" };
    case "rejected":
      return { status: "neutral", word: "Rejected" };
    default:
      return null;
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Just now", "5 min ago", "3 h ago", "2 d ago" (the list's age); the absolute time goes in a tooltip. */
export function relativeAge(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) return "Just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`;
  return `${Math.floor(elapsed / DAY)} d ago`;
}

/**
 * A list row: the title, then the agent; tags for the risk (only when risky) and the change count; the age at the end.
 * Done items lead with what happened.
 */
export function inboxRow(proposal: ProposalRecord, userId: string | null, now: number): ListRowItem {
  const done = outcome(proposal);
  const risk = riskTag(proposal);
  return {
    id: proposal.proposalId,
    title: proposalTitle(proposal),
    secondary: proposerName(proposal, userId),
    meta: relativeAge(proposal.createdAt, now),
    tags: [...(risk && isRisky(proposal) ? [risk] : []), { status: "neutral" as const, word: changeCount(proposal.ops.length) }],
    ...(done ? { status: done } : {}),
  };
}
