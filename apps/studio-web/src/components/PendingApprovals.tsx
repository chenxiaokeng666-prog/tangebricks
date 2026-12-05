import { errorCopy, errorText } from "../copy/errors.ts";
import { useApprovals, useDecideApproval } from "../data/approvals.ts";
import type { ApprovalDecisionResult } from "../data/approvals.ts";
import { useCan } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import type { ApprovalRequestRecord } from "../api.ts";
import { describeRestoreWindow } from "./RollbackModal.tsx";

// AD-V8: destructive actions an MCP agent asked for (deploy, promote, rollback, revert, sandbox deploy, promote to your
// account) wait here until an editor approves or rejects them. Approving does not run the action: the agent retries with
// the approval id, so the run stays attributed to the agent and the audit log shows who approved it.
//
// Story 8.3 (AD-7, AD-8): the list is the approvals react-query hook, refreshed by the project socket's `inbox` frames
// and on reconnect. Nothing polls.

const ACTION_LABELS: Record<ApprovalRequestRecord["action"], string> = {
  deploy: "Deploy",
  promote: "Promote",
  rollback: "Roll back",
  revert: "Revert blueprint",
  sandbox_deploy: "Deploy sandbox",
  promote_to_byoc: "Promote to your Cloudflare account",
  import: "Import (replace blueprint)",
};

interface DiffSection {
  added?: string[];
  removed?: string[];
  updated?: string[];
}

/** A names-only semantic diff (as the server records it) as one line per changed area. */
function diffLines(diff: unknown): string[] {
  if (!diff || typeof diff !== "object") return [];
  const d = diff as Record<string, unknown>;
  if (d.isEmpty === true) return ["no blueprint change"];
  const lines: string[] = [];
  for (const area of ["bricks", "entities", "workflows", "secretRefs"]) {
    const sec = d[area] as DiffSection | undefined;
    if (!sec) continue;
    const parts: string[] = [];
    if (sec.added?.length) parts.push(`+${sec.added.join(", +")}`);
    if (sec.removed?.length) parts.push(`-${sec.removed.join(", -")}`);
    if (sec.updated?.length) parts.push(`~${sec.updated.join(", ~")}`);
    if (parts.length) lines.push(`${area}: ${parts.join(" ")}`);
  }
  const identity = d.identity as { from?: string; to?: string } | null | undefined;
  if (identity) lines.push(`identity: ${identity.from} → ${identity.to}`);
  // Story 3.1: public page files, by path with size and hash; any change asks for a code review.
  const assets = d.assets as
    | {
        added?: Array<{ path: string; size: number; sha256: string }>;
        removed?: Array<{ path: string; size: number; sha256: string }>;
        changed?: Array<{ path: string; size: number; before: string; after: string }>;
        requiresHumanApproval?: boolean;
      }
    | undefined;
  if (assets?.requiresHumanApproval) lines.push("Public page files change — review the code");
  for (const f of assets?.added ?? []) lines.push(`public file +${f.path} (${f.size} B, ${short(f.sha256)})`);
  for (const f of assets?.removed ?? []) lines.push(`public file -${f.path} (${short(f.sha256)})`);
  for (const f of assets?.changed ?? []) lines.push(`public file ~${f.path} (${f.size} B, ${short(f.before)} → ${short(f.after)})`);
  return lines;
}

const short = (hash: unknown) => (typeof hash === "string" ? hash.slice(0, 12) : "?");

function age(createdAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(createdAt)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

/** What the reviewer is approving, from the plan or request recorded when the agent asked. */
function summaryLines(approval: ApprovalRequestRecord): string[] {
  const s = approval.summary;
  const lines: string[] = [];
  if (typeof s.planAction === "string") lines.push(`plan: ${s.planAction}`);
  if (typeof s.revision === "number")
    lines.push(`blueprint r${s.revision}${typeof s.deployedRev === "number" ? ` (live: r${s.deployedRev})` : " (nothing live yet)"}`);
  if (Array.isArray(s.migrations) && s.migrations.length > 0) {
    for (const m of s.migrations as Array<{ name: string; sha256: string; bytes: number; destructive: boolean }>) {
      lines.push(`migration ${m.name}: ${m.bytes} B sql ${short(m.sha256)}${m.destructive ? " DESTRUCTIVE" : ""}`);
    }
  } else if (Array.isArray(s.pendingMigrations) && s.pendingMigrations.length > 0) {
    lines.push(`migrations: ${(s.pendingMigrations as string[]).join(", ")}`);
  }
  if (s.confirmDestructive === true) lines.push("destructive migrations confirmed by the agent");
  if (typeof s.destructiveWarnings === "number" && s.destructiveWarnings > 0) lines.push(`${s.destructiveWarnings} destructive migration warning(s)`);
  if (typeof s.targetRevision === "number") lines.push(`back to r${s.targetRevision} (from r${approval.blueprintRev})`);
  // Story 6.4: a rollback says what it does to the data: code only (data kept), or the data restore and its loss window.
  const rollbackKind = (s.rollback as { kind?: unknown } | undefined)?.kind;
  if (rollbackKind === "code") lines.push("code only: the data is kept");
  else if (rollbackKind === "code_and_data") lines.push("code and data: the data is restored to a snapshot (see above)");
  if (typeof s.mode === "string" && approval.action === "import") lines.push(`import (${s.mode}) over r${approval.blueprintRev}`);
  lines.push(...diffLines(s.diff));
  if (s.from && typeof s.from === "object") {
    const f = s.from as { deploymentId?: string; codeHash?: string; buildHash?: string };
    lines.push(`from ${f.deploymentId} (code ${short(f.codeHash)}, build ${short(f.buildHash)})`);
  }
  if (s.to && typeof s.to === "object") {
    const t = s.to as { deploymentId?: string; codeHash?: string; buildHash?: string };
    lines.push(`to ${t.deploymentId} (code ${short(t.codeHash)}, build ${short(t.buildHash)})`);
  } else if (typeof s.targetDeploymentId === "string") {
    lines.push(`to deployment ${s.targetDeploymentId}`);
  }
  if (typeof s.accountId === "string") {
    lines.push(`account ${typeof s.accountName === "string" ? `${s.accountName} ` : ""}(${s.accountId}) via ${String(s.token ?? "?")}`);
  }
  if (s.deployProduction === true) lines.push("also deploys production");
  if (typeof s.buildHash === "string") lines.push(`build ${short(s.buildHash)}`);
  if (lines.length === 0) lines.push(`blueprint r${approval.blueprintRev}`);
  return lines;
}

/**
 * Story 6.2: the major brick upgrades the agent's request acknowledges, as the server recorded them in the approval (and
 * bound into its fingerprint): `<brick>: <from> → <to> (major)`. With details recorded but no move matching an
 * acknowledgement, it is not needed by this plan; an older approval recorded only the list, so each entry is shown as it
 * is. Each line once (the lines are also the list's keys).
 */
function acknowledgedMajorLines(approval: ApprovalRequestRecord): string[] {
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
 * Story 6.4: an agent's rollback with the data restore: the loss window, worked out now from the bookmark's time (the
 * request may have waited), and the retention warning the server recorded. Null for a code-only rollback.
 */
function dataRestoreOf(approval: ApprovalRequestRecord, now: number): { sentence: string; retentionWarning: string | null } | null {
  const s = approval.summary;
  const rollback = s.rollback as { kind?: unknown } | undefined;
  const restore = s.dataRestore as { takenAt?: unknown; lossWindow?: unknown; retentionWarning?: unknown } | undefined;
  if (rollback?.kind !== "code_and_data" || !restore) return null;
  const sentence =
    typeof restore.takenAt === "string"
      ? describeRestoreWindow(restore.takenAt, now).sentence
      : typeof restore.lossWindow === "string"
        ? restore.lossWindow
        : null;
  if (!sentence) return null;
  return { sentence, retentionWarning: typeof restore.retentionWarning === "string" ? restore.retentionWarning : null };
}

/** What the decision says to assistive technology: the copy's sentence for a refusal, then the server's own message. */
function decisionAnnouncement(decision: "approve" | "reject", result: ApprovalDecisionResult): string {
  if (!result.ok) return result.message ? `${errorCopy(result.code, { withDetails: false }).sentence} ${result.message}` : errorText(result.code);
  return `${decision === "approve" ? "Approved" : "Rejected"} the agent's ${result.approval.action.replace(/_/g, " ")} request`;
}

export function PendingApprovals() {
  const activeProjectId = useStudioStore((s) => s.activeProjectId);
  const setLiveAnnouncement = useStudioStore((s) => s.setLiveAnnouncement);
  const approvals = useApprovals(activeProjectId).data ?? [];
  const decide = useDecideApproval(activeProjectId, (decision, result) => setLiveAnnouncement(decisionAnnouncement(decision, result)));
  const decideApproval = (approvalId: string, decision: "approve" | "reject") => decide.mutate({ approvalId, decision });
  // AD-13: approving and rejecting agent requests follows the role helper.
  const decideGate = useCan("approve_requests");

  const pending = approvals.filter((a) => a.status === "pending");
  if (pending.length === 0) return null;
  const canDecide = decideGate.allowed;
  const now = Date.now();

  return (
    <section
      role="region"
      aria-label="Pending approvals"
      data-testid="pending-approvals"
      className="px-4 py-2.5 bg-rose-950/70 border-b border-rose-400/50 text-xs space-y-2"
    >
      <div className="font-bold text-rose-100">
        {pending.length} agent request{pending.length === 1 ? "" : "s"} waiting for approval
      </div>
      <ul className="space-y-2">
        {pending.map((approval) => (
          <li
            key={approval.approvalId}
            data-testid={`approval-${approval.approvalId}`}
            className="flex flex-wrap items-center justify-between gap-3 rounded border border-rose-400/30 bg-slate-950/60 px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span data-testid="approval-action" className="font-bold text-text-primary">
                {ACTION_LABELS[approval.action] ?? approval.action}
                {approval.env ? ` → ${approval.env}` : ""}
              </span>
              <span
                data-testid="approval-requested-by"
                className="px-2 py-0.5 rounded bg-violet-500/20 border border-violet-400/50 text-violet-200 font-mono text-[11px]"
              >
                agent: {approval.requestedBy.clientName ?? approval.requestedBy.tokenId}
              </span>
              <span className="font-mono text-[11px] text-text-muted">{age(approval.createdAt, now)}</span>
              {acknowledgedMajorLines(approval).length > 0 && (
                <div
                  data-testid="approval-acknowledged-majors"
                  className="w-full rounded border-2 border-amber-400 bg-amber-950/80 px-2.5 py-1.5 text-amber-50 space-y-1"
                >
                  <div className="font-bold">Approving also acknowledges these major brick upgrades:</div>
                  <ul className="font-mono text-[11px] list-disc list-inside">
                    {acknowledgedMajorLines(approval).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
              {(() => {
                const restore = dataRestoreOf(approval, now);
                if (!restore) return null;
                const headingId = `approval-data-restore-heading-${approval.approvalId}`;
                return (
                  <div
                    role="group"
                    aria-labelledby={headingId}
                    data-testid="approval-data-restore"
                    className="w-full rounded border-2 border-amber-400 bg-amber-950/80 px-2.5 py-1.5 text-amber-50 space-y-1"
                  >
                    <h3 id={headingId} className="font-bold">
                      Approving also restores the data to a snapshot
                    </h3>
                    <p>{restore.sentence}</p>
                    {restore.retentionWarning && <p data-testid="approval-data-retention-warning">{restore.retentionWarning}</p>}
                  </div>
                );
              })()}
              <ul data-testid="approval-summary" className="font-mono text-[11px] text-text-secondary w-full">
                {summaryLines(approval).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
            {canDecide ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="approval-approve"
                  onClick={() => decideApproval(approval.approvalId, "approve")}
                  className="px-3 py-1 rounded bg-emerald-400 text-slate-950 font-bold hover:bg-emerald-300 transition"
                >
                  Approve
                </button>
                <button
                  type="button"
                  data-testid="approval-reject"
                  onClick={() => decideApproval(approval.approvalId, "reject")}
                  className="px-3 py-1 rounded bg-surface-base border border-rose-400/60 text-rose-200 font-bold hover:bg-rose-900/60 transition"
                >
                  Reject
                </button>
              </div>
            ) : (
              <span data-testid="approval-denied" className="text-text-muted">
                {decideGate.reason}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
