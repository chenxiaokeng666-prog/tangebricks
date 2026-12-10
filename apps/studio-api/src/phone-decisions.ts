// Story 12.5 (AD-9, AD-12, AD-13; epic 12 Notes, 2026-12-10): a risky Inbox item is reject-only on the phone. The phone
// marks its accepts and approves with one request header, and studio-api refuses a marked accept of a risky suggested
// change, or a marked approve of a risky approval request, with 403 RISKY_NEEDS_DESKTOP, audited. Reject is never
// checked. The risk is the server's own (the one the Inbox shows), never the client's.
//
// This is defence in depth against a phone bug, not a security boundary: the same person may accept or approve the same
// item on a computer, where the request is not marked. The handlers call this after their own sign-in, reviewer and
// role checks, so an MCP token or a viewer is refused there first, marked or not.

import type { InboxRisk } from "@tangebricks/blueprint";
import type { D1Like } from "@tangebricks/sdk";
import { readApprovalRequest } from "./approvals.ts";
import { recordStudioAuditLog } from "./auth.ts";
import type { AuthorAttribution } from "./blueprint-do.ts";

/** The header the phone sets on its accepts and approves (studio-web api.ts). */
const STUDIO_CLIENT_HEADER = "x-studio-client";
/** The header's value from the phone. */
const PHONE_CLIENT = "phone";

const RISKY_NEEDS_DESKTOP = "RISKY_NEEDS_DESKTOP";

export interface PhoneRefusalBody {
  error: { code: typeof RISKY_NEEDS_DESKTOP; message: string; remediation: string; reasons: string[] };
}

/** Whether a request says it comes from the phone. */
function isPhoneMarked(request: Request): boolean {
  return request.headers.get(STUDIO_CLIENT_HEADER)?.trim().toLowerCase() === PHONE_CLIENT;
}

interface PhoneCheck {
  db: D1Like;
  request: Request;
  orgId: string;
  project: string;
  actor: AuthorAttribution;
}

function refusal(kind: "suggested change" | "approval request", risk: InboxRisk): PhoneRefusalBody {
  return {
    error: {
      code: RISKY_NEEDS_DESKTOP,
      message: `This ${kind} is risky, so it can only be rejected on the phone.`,
      remediation: "Open the item on a computer to review it in full, or reject it here.",
      reasons: [...risk.reasons],
    },
  };
}

async function audit(check: PhoneCheck, action: string, details: Record<string, unknown>): Promise<void> {
  await recordStudioAuditLog(check.db, {
    orgId: check.orgId,
    projectId: check.project,
    actorType: check.actor.type,
    actorId: check.actor.id,
    action,
    status: "forbidden",
    details: { code: RISKY_NEEDS_DESKTOP, client: PHONE_CLIENT, ...details },
  });
}

/** A Durable Object stub of the project's blueprint (only its fetch is used). */
interface BlueprintReader {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

/**
 * The refusal of a phone-marked accept of a risky suggested change (audited), or null: the request is not marked, the
 * suggestion is not risky, or it cannot be read (the accept itself then answers, as it would from a computer).
 */
export async function phoneAcceptRefusal(check: PhoneCheck & { blueprint: BlueprintReader; proposalId: string }): Promise<PhoneRefusalBody | null> {
  if (!isPhoneMarked(check.request)) return null;
  const url = new URL("http://blueprint-do/proposals");
  url.searchParams.set("project", check.project);
  url.searchParams.set("proposalId", check.proposalId);
  const res = await check.blueprint.fetch(url.toString(), { method: "GET" });
  if (!res.ok) return null;
  const risk = ((await res.json()) as { proposal?: { risk?: InboxRisk } }).proposal?.risk;
  if (risk?.level !== "risky") return null;
  await audit(check, "project.proposal.accept", { proposalId: check.proposalId });
  return refusal("suggested change", risk);
}

/** The refusal of a phone-marked approve of a risky approval request (audited), or null (see phoneAcceptRefusal). */
export async function phoneApproveRefusal(check: PhoneCheck & { approvalId: string }): Promise<PhoneRefusalBody | null> {
  if (!isPhoneMarked(check.request)) return null;
  const approval = await readApprovalRequest(check.db, check.orgId, check.project, check.approvalId);
  if (approval?.risk.level !== "risky") return null;
  await audit(check, "project.approval.approve", { approvalId: check.approvalId });
  return refusal("approval request", approval.risk);
}
