import type { ApprovalRequestRecord, ApprovalRequestStatus } from "../../api.ts";
import { APPROVAL_OUTCOME, approvalTitle, envLabel, expiryLabel } from "../../copy/approvals.ts";
import { describeRestoreWindow } from "../../copy/restore.ts";
import type { BoundPlanItem, BoundPlanMigration, BoundPlanProps } from "../../ui/bound-plan.tsx";
import type { ListRowItem } from "../../ui/list-row.tsx";
import type { Status } from "../../ui/tag.tsx";

// Story 8.5 (EXPERIENCE.md Inbox, approval-request detail; AD-9): an approval request's page logic, kept pure so it is
// unit tested. What its row says (agent, kind, title, age, the server's Risky tag, the expiry countdown), its status as
// the reader sees it now (a pending request whose `expiresAt` has passed reads Expired before the server's frame says
// so), and the read-only plan it is bound to, built only from the summary the server stored with the request when the
// agent asked: nothing is planned again.

/** A request's status now: pending past its expiry reads expired (the server's `expired` frame then refetches). */
export function effectiveStatus(approval: ApprovalRequestRecord, now: number): ApprovalRequestStatus {
  if (approval.status === "pending" && Date.parse(approval.expiresAt) <= now) return "expired";
  return approval.status;
}

export function isApprovalPending(approval: ApprovalRequestRecord, now: number): boolean {
  return effectiveStatus(approval, now) === "pending";
}

/** Who asked: the agent's client name, else "Coding agent". */
export function requesterName(approval: ApprovalRequestRecord): string {
  const name = approval.requestedBy.clientName?.trim();
  return name ? name.replace(/^agent:/, "") : "Coding agent";
}

export function approvalRiskTag(approval: ApprovalRequestRecord): { status: "danger" | "neutral"; word: string } | null {
  const level = approval.risk?.level;
  if (level === "risky") return { status: "danger", word: "Risky" };
  if (level === "normal") return { status: "neutral", word: "Normal" };
  return null;
}

/** A done request's word: Approved, Rejected, Used or Expired; null while it waits. */
export function approvalOutcome(approval: ApprovalRequestRecord, now: number): { status: Status; word: string } | null {
  const status = effectiveStatus(approval, now);
  return status === "pending" ? null : APPROVAL_OUTCOME[status];
}

/** The revision the request is about: the one its summary records, else the one it is bound to. */
export function approvalRevision(approval: ApprovalRequestRecord): number | null {
  const rev = approval.summary.revision;
  if (typeof rev === "number") return rev;
  return Number.isFinite(approval.blueprintRev) ? approval.blueprintRev : null;
}

/**
 * A list row: the title, then the agent and the kind; tags for the risk (only when risky) and, while it waits, the
 * expiry; the age at the end. Done requests lead with what happened.
 */
export function approvalRow(approval: ApprovalRequestRecord, now: number, age: (iso: string, now: number) => string): ListRowItem {
  const done = approvalOutcome(approval, now);
  const risk = approvalRiskTag(approval);
  const tags: ListRowItem["tags"] = [];
  if (risk && risk.status === "danger") tags.push(risk);
  if (!done) tags.push({ status: "neutral", word: expiryLabel(approval.expiresAt, now) });
  return {
    id: approval.approvalId,
    title: approvalTitle(approval.action, approval.env, approval.target),
    secondary: `${requesterName(approval)} · Approval request`,
    meta: age(approval.createdAt, now),
    tags,
    ...(done ? { status: done } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The bound plan, from the stored summary.

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const short = (hash: unknown) => (typeof hash === "string" && hash.length > 0 ? hash.slice(0, 12) : "");

function bytes(n: unknown): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

/** The areas of a names-only semantic diff (as the server records it) and what each holds, in plain words. */
const DIFF_AREAS: ReadonlyArray<[area: string, kind: string]> = [
  ["bricks", "Brick"],
  ["entities", "Data table"],
  ["workflows", "Workflow"],
  ["secretRefs", "Secret"],
];

interface PlanParts {
  creates: BoundPlanItem[];
  changes: BoundPlanItem[];
  removes: BoundPlanItem[];
}

/** What a recorded semantic diff creates, changes and removes; null when the summary records no diff. */
function partsOfDiff(diff: unknown): PlanParts | null {
  if (!diff || typeof diff !== "object") return null;
  const d = asRecord(diff);
  const parts: PlanParts = { creates: [], changes: [], removes: [] };
  for (const [area, kind] of DIFF_AREAS) {
    const sec = asRecord(d[area]);
    for (const name of strings(sec.added)) parts.creates.push({ kind, name });
    for (const name of strings(sec.updated)) parts.changes.push({ kind, name });
    for (const name of strings(sec.removed)) parts.removes.push({ kind, name });
  }
  const identity = asRecord(d.identity);
  if (typeof identity.from === "string" || typeof identity.to === "string") {
    parts.changes.push({ kind: "Sign-in", name: String(identity.to ?? ""), detail: `was ${String(identity.from ?? "none")}` });
  }
  // Story 3.1: the public page files, by path with size and hash.
  const assets = asRecord(d.assets);
  for (const f of Array.isArray(assets.added) ? assets.added.map(asRecord) : []) {
    parts.creates.push({ kind: "Public file", name: String(f.path ?? ""), detail: [bytes(f.size), short(f.sha256)].filter(Boolean).join(" · ") });
  }
  for (const f of Array.isArray(assets.changed) ? assets.changed.map(asRecord) : []) {
    parts.changes.push({
      kind: "Public file",
      name: String(f.path ?? ""),
      detail: [bytes(f.size), `${short(f.before)} to ${short(f.after)}`].filter(Boolean).join(" · "),
    });
  }
  for (const f of Array.isArray(assets.removed) ? assets.removed.map(asRecord) : []) {
    parts.removes.push({ kind: "Public file", name: String(f.path ?? ""), detail: short(f.sha256) });
  }
  // Story 6.13: imported APIs, with the host each may call.
  const integrations = asRecord(d.integrations);
  for (const i of Array.isArray(integrations.added) ? integrations.added.map(asRecord) : []) {
    parts.creates.push({ kind: "Imported API", name: String(i.app ?? ""), ...(typeof i.baseUrl === "string" ? { detail: `calls ${i.baseUrl}` } : {}) });
  }
  for (const app of strings(integrations.removed)) parts.removes.push({ kind: "Imported API", name: app });
  return parts;
}

/** The migrations the plan runs, with the SQL text when the summary holds it; null when it records none at all. */
function migrationsOf(summary: Record<string, unknown>): BoundPlanMigration[] | null {
  if (Array.isArray(summary.migrations)) {
    return summary.migrations.map(asRecord).map((m) => ({
      name: String(m.name ?? ""),
      sql: typeof m.sql === "string" ? m.sql : null,
      meta: [bytes(m.bytes), short(m.sha256) ? `sha256 ${short(m.sha256)}` : ""].filter(Boolean).join(" · "),
      destructive: m.destructive === true,
    }));
  }
  if (Array.isArray(summary.pendingMigrations)) {
    return strings(summary.pendingMigrations).map((name) => ({ name, sql: null, destructive: false }));
  }
  return null;
}

/** Whether the plan records its migrations (deploys and promotions do); other actions run no SQL. */
const RUNS_SQL = new Set(["deploy", "promote"]);

/** What the plan is for, as facts: environment, revisions, plan action, build, and what the action points at. */
function planFacts(approval: ApprovalRequestRecord): Array<{ label: string; value: string }> {
  const s = approval.summary;
  const facts: Array<{ label: string; value: string }> = [];
  if (approval.env) facts.push({ label: "Environment", value: envLabel(approval.env) });
  const rev = approvalRevision(approval);
  if (rev !== null) facts.push({ label: "Revision", value: `Revision ${rev}` });
  if ("deployedRev" in s) facts.push({ label: "Live now", value: typeof s.deployedRev === "number" ? `Revision ${s.deployedRev}` : "Nothing live yet" });
  if (typeof s.targetRevision === "number") facts.push({ label: "Back to", value: `Revision ${s.targetRevision}` });
  if (typeof s.planAction === "string") facts.push({ label: "Plan", value: s.planAction });
  if (typeof s.promotedFromEnv === "string") facts.push({ label: "From", value: envLabel(s.promotedFromEnv) });
  if (typeof s.mode === "string" && approval.action === "import") facts.push({ label: "Import", value: s.mode });
  const rollbackKind = asRecord(s.rollback).kind;
  if (rollbackKind === "code") facts.push({ label: "Data", value: "Kept (code only)" });
  else if (rollbackKind === "code_and_data") facts.push({ label: "Data", value: "Restored to a snapshot" });
  const to = asRecord(s.to);
  if (typeof to.deploymentId === "string") facts.push({ label: "To deployment", value: to.deploymentId });
  else if (typeof s.targetDeploymentId === "string") facts.push({ label: "To deployment", value: s.targetDeploymentId });
  if (typeof s.accountId === "string")
    facts.push({ label: "Cloudflare account", value: typeof s.accountName === "string" ? `${s.accountName} (${s.accountId})` : s.accountId });
  if (s.deployProduction === true) facts.push({ label: "Production", value: "Also deploys production" });
  if (typeof s.destructiveWarnings === "number" && s.destructiveWarnings > 0) {
    facts.push({
      label: "Destructive migrations",
      value: s.confirmDestructive === true ? `${s.destructiveWarnings}, confirmed by the agent` : String(s.destructiveWarnings),
    });
  }
  if (typeof s.buildHash === "string") facts.push({ label: "Build", value: short(s.buildHash) });
  return facts;
}

/** The bound plan's props (without its label and copy), from what the request recorded. */
export function boundPlanOf(approval: ApprovalRequestRecord): Pick<BoundPlanProps, "facts" | "creates" | "changes" | "removes" | "sql"> {
  const s = approval.summary;
  const parts = partsOfDiff(s.diff);
  // Story 1.19: platform-made secrets a preview deploy generates (names only) are part of what is approved.
  const generated = strings(s.generateSecrets).map((name) => ({ kind: "Secret", name, detail: "generated by Studio" }));
  const creates = parts ? [...parts.creates, ...generated] : generated.length > 0 ? generated : null;
  const migrations = migrationsOf(s);
  return {
    facts: planFacts(approval),
    creates,
    changes: parts ? parts.changes : null,
    removes: parts ? parts.removes : null,
    sql: migrations ?? (RUNS_SQL.has(approval.action) ? null : []),
  };
}

/**
 * Story 6.2: the major brick upgrades the request acknowledges, as the server recorded them: `<brick>: <from> → <to>
 * (major)`. An entry with no matching move is not needed by this plan; an older request recorded only the list. Each
 * line once.
 */
export function acknowledgedMajorLines(approval: ApprovalRequestRecord): string[] {
  const s = approval.summary;
  const lines = Array.isArray(s.acknowledgedMajors)
    ? (s.acknowledgedMajors as Array<{ acknowledge?: unknown; brick?: unknown; from?: unknown; to?: unknown }>).map((m) =>
        typeof m.brick === "string" && typeof m.from === "string" && typeof m.to === "string"
          ? `${m.brick}: ${m.from} → ${m.to} (major)`
          : `${String(m.acknowledge)} (no major in this plan)`,
      )
    : Array.isArray(s.acknowledgeUpgrades)
      ? (s.acknowledgeUpgrades as unknown[]).map((acknowledge) => `${String(acknowledge)} (details not recorded)`)
      : [];
  return [...new Set(lines)];
}

/**
 * Story 6.4: a rollback that restores the data: the loss window, worked out now from the bookmark's time (the request
 * may have waited), and the retention warning the server recorded. Null for a code-only rollback.
 */
export function dataRestoreOf(approval: ApprovalRequestRecord, now: number): { sentence: string; retentionWarning: string | null } | null {
  const s = approval.summary;
  const rollback = asRecord(s.rollback);
  const restore = asRecord(s.dataRestore);
  if (rollback.kind !== "code_and_data" || !s.dataRestore) return null;
  const sentence =
    typeof restore.takenAt === "string"
      ? describeRestoreWindow(restore.takenAt, now).sentence
      : typeof restore.lossWindow === "string"
        ? restore.lossWindow
        : null;
  if (!sentence) return null;
  return { sentence, retentionWarning: typeof restore.retentionWarning === "string" ? restore.retentionWarning : null };
}

/** Public page files change: the reviewer should read the code (story 3.1). */
export function asksForCodeReview(approval: ApprovalRequestRecord): boolean {
  return asRecord(asRecord(approval.summary.diff).assets).requiresHumanApproval === true;
}

/** When the soonest pending request expires (ms), so the page can wake exactly then; null when none waits. */
export function nextExpiry(approvals: readonly ApprovalRequestRecord[], now: number): number | null {
  let soonest: number | null = null;
  for (const a of approvals) {
    if (a.status !== "pending") continue;
    const at = Date.parse(a.expiresAt);
    if (Number.isNaN(at) || at <= now) continue;
    if (soonest === null || at < soonest) soonest = at;
  }
  return soonest;
}
