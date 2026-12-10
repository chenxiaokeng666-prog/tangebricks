import type { D1Like } from "@tangebricks/sdk";
import { effectiveRateLimit, hitRateLimit, rateLimitStorageKey } from "@tangebricks/sdk";
import type { InboxFrame } from "../inbox-events.ts";
import { encryptPushMessage } from "./encrypt.ts";
import type { PushBytes } from "./encrypt.ts";
import { buildPushPayload } from "./payload.ts";
import { canonicalPushEndpoint, prunePushSubscriptions } from "./subscriptions.ts";
import { vapidConfig } from "./vapid-config.ts";
import type { VapidEnv } from "./vapid-config.ts";
import { vapidAuthorization } from "./vapid-jwt.ts";

// Story 12.7 (architecture AD-8; epic R9, R10): a new Inbox item reaches the subscribed devices of the people who can
// act on it.
//
// The project's Blueprint DO hands every inbox frame it delivers to an InboxPusher (both the DO's own emits and the
// worker's, through /inbox-broadcast), so emitInboxEvent's call sites don't change. Only `created` events push. The
// send runs in the DO's waitUntil and every error is caught: it never slows or fails the write that emitted the event.
//
// Each send, in order:
//   1. the org's expired, stale and removed-member subscriptions are deleted (12.2's rule);
//   2. recipients are read now: owners, admins and builders of the project's org (viewers get none), at most
//      PUSH_DEVICES_PER_EVENT devices, most recently seen first;
//   3. a row made with another VAPID key (12.3 rotation) or whose endpoint is no longer on the push-host list is skipped;
//   4. the per-project hourly cap, counted only when there is a device to push to (the shared rate limiter; when it
//      can't count, nothing is sent);
//   5. coalescing: at most one push per device per project per PUSH_COALESCE_MS (the notification's tag, one per
//      project, already shows the earlier one);
//   6. the payload ({ title, url }, payload.ts) is encrypted (encrypt.ts) and posted with the VAPID header;
//   7. 2xx resets the device's failures; 404 or 410 deletes it; anything else counts a failure, and 5 in a row delete it.
// Logs carry counts and push hosts only: never an endpoint (a capability URL), a key, the JWT or the payload.

/** A device gets at most one push per project in this window; later events in it are coalesced. */
const PUSH_COALESCE_MS = 60_000;
/** Created events that push, per project per hour (`PX_RATE_LIMITS` overrides by bucket). */
const PUSH_PROJECT_HOURLY = { bucket: "push-project", limit: 30, windowSeconds: 3600 } as const;
/** At most this many devices per event (each is one subrequest). */
const PUSH_DEVICES_PER_EVENT = 40;
/** This many failures in a row delete a device. */
export const PUSH_MAX_FAILURES = 5;
/** How long the push service keeps a message for an offline device (seconds). */
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const PUSH_TIMEOUT_MS = 10_000;

const SENDS_DDL =
  "CREATE TABLE IF NOT EXISTS studio_push_sends (subscription_id TEXT NOT NULL, project_id TEXT NOT NULL, sent_at TEXT NOT NULL, PRIMARY KEY (subscription_id, project_id))";

export type PushFetch = (url: string, init: { method: string; headers: Record<string, string>; body: PushBytes; signal?: AbortSignal }) => Promise<Response>;

export interface InboxPushDeps {
  db: D1Like;
  env: VapidEnv & { PX_RATE_LIMITS?: unknown };
  fetch: PushFetch;
  /** The agent's name of a proposal (the DO's own table), or null. */
  proposalAgent?: (proposalId: string) => string | null;
  now?: () => number;
}

export interface InboxPushReport {
  sent: number;
  coalesced: number;
  skipped: number;
  removed: number;
  failed: number;
  capped: boolean;
}

interface RecipientRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  vapid_key_id: string;
}

const emptyReport = (): InboxPushReport => ({ sent: 0, coalesced: 0, skipped: 0, removed: 0, failed: 0, capped: false });

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "";
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A Topic per project (RFC 8030: at most 32 base64url characters), so the push service also replaces a queued one. */
async function topicOf(project: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`studio-project:${project}`)));
  return base64Url(digest).slice(0, 32);
}

async function projectOf(db: D1Like, project: string): Promise<{ orgId: string; name: string | null } | null> {
  try {
    const row = await db
      .prepare("SELECT org_id, display_name FROM projects WHERE project_id = ? LIMIT 1")
      .bind(project)
      .first<{ org_id: string; display_name: string | null }>();
    return row ? { orgId: row.org_id, name: row.display_name } : null;
  } catch {
    // A database without the display_name column yet: the slug stands in.
    const row = await db.prepare("SELECT org_id FROM projects WHERE project_id = ? LIMIT 1").bind(project).first<{ org_id: string }>();
    return row ? { orgId: row.org_id, name: null } : null;
  }
}

/** An approval request's action and its agent's name (the MCP token that asked). */
async function approvalOf(db: D1Like, project: string, id: string): Promise<{ action: string | null; agent: string | null }> {
  try {
    const row = await db
      .prepare(
        `SELECT a.action AS action, t.client_name AS agent FROM studio_approval_requests a
         LEFT JOIN studio_mcp_tokens t ON t.id = a.requested_by_token
         WHERE a.id = ? AND a.project_id = ? LIMIT 1`,
      )
      .bind(id, project)
      .first<{ action: string | null; agent: string | null }>();
    return { action: row?.action ?? null, agent: row?.agent ?? null };
  } catch {
    return { action: null, agent: null };
  }
}

/** The per-project hourly cap. True when this event may push; false when capped or the limiter can't count. */
async function underProjectCap(deps: InboxPushDeps, project: string, nowMs: number): Promise<boolean> {
  try {
    const { limit, windowSeconds } = effectiveRateLimit(PUSH_PROJECT_HOURLY, deps.env.PX_RATE_LIMITS);
    const result = await hitRateLimit(deps.db, await rateLimitStorageKey(PUSH_PROJECT_HOURLY.bucket, `project:${project}`), limit, windowSeconds, nowMs);
    return result.allowed;
  } catch (error) {
    console.error("push not sent: the rate limiter is unavailable:", error instanceof Error ? error.message : "error");
    return false;
  }
}

/** Claims this device's slot for the project: true when no push went to it in the last PUSH_COALESCE_MS. */
async function claimSlot(db: D1Like, subscriptionId: string, project: string, nowMs: number): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO studio_push_sends (subscription_id, project_id, sent_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(subscription_id, project_id) DO UPDATE SET sent_at = excluded.sent_at WHERE studio_push_sends.sent_at <= ?4
       RETURNING sent_at`,
    )
    .bind(subscriptionId, project, new Date(nowMs).toISOString(), new Date(nowMs - PUSH_COALESCE_MS).toISOString())
    .first<{ sent_at: string }>();
  return row !== null && row !== undefined;
}

type Outcome = "sent" | "removed" | "failed";

async function recordOutcome(db: D1Like, id: string, status: number | null, nowMs: number): Promise<Outcome> {
  if (status !== null && status >= 200 && status < 300) {
    await db.prepare("UPDATE studio_push_subscriptions SET failure_count = 0, last_success_at = ? WHERE id = ?").bind(new Date(nowMs).toISOString(), id).run();
    return "sent";
  }
  if (status === 404 || status === 410) {
    await db.batch([
      db.prepare("DELETE FROM studio_push_subscriptions WHERE id = ?").bind(id),
      db.prepare("DELETE FROM studio_push_sends WHERE subscription_id = ?").bind(id),
    ]);
    return "removed";
  }
  const [, deleted] = await db.batch([
    db.prepare("UPDATE studio_push_subscriptions SET failure_count = failure_count + 1 WHERE id = ?").bind(id),
    db.prepare("DELETE FROM studio_push_subscriptions WHERE id = ? AND failure_count >= ?").bind(id, PUSH_MAX_FAILURES),
  ]);
  return (deleted?.meta?.changes ?? 0) > 0 ? "removed" : "failed";
}

/** Sends one new Inbox item's push to every device that may have it. Null when the event doesn't push. */
export async function sendInboxPush(deps: InboxPushDeps, frame: InboxFrame): Promise<InboxPushReport | null> {
  if (frame.event !== "created") return null;
  const config = await vapidConfig(deps.env);
  if (!config) return null;
  const db = deps.db;
  const nowMs = (deps.now ?? Date.now)();
  const project = await projectOf(db, frame.project);
  if (!project) return null;

  let agentName: string | null = null;
  let action: string | null = null;
  if (frame.kind === "approval") {
    ({ agent: agentName, action } = await approvalOf(db, frame.project, frame.id));
  } else {
    agentName = deps.proposalAgent?.(frame.id) ?? null;
  }
  const payload = buildPushPayload({
    project: frame.project,
    itemId: frame.id,
    kind: frame.kind,
    risky: frame.risk === "risky",
    projectName: project.name,
    agentName,
    action,
  });
  if (!payload) return null;

  const report = emptyReport();
  await db.batch([
    prunePushSubscriptions(db, project.orgId, nowMs),
    db.prepare(SENDS_DDL),
    // Slots past the window are never needed again.
    db.prepare("DELETE FROM studio_push_sends WHERE project_id = ? AND sent_at < ?").bind(frame.project, new Date(nowMs - PUSH_COALESCE_MS).toISOString()),
  ]);
  const rows = await db
    .prepare(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth, s.vapid_key_id
       FROM projects p
       JOIN studio_org_members m ON m.org_id = p.org_id AND m.role IN ('owner', 'admin', 'builder')
       JOIN studio_push_subscriptions s ON s.org_id = p.org_id AND s.user_id = m.user_id
       WHERE p.project_id = ?
       ORDER BY s.last_seen_at DESC, s.created_at DESC
       LIMIT ?`,
    )
    .bind(frame.project, PUSH_DEVICES_PER_EVENT)
    .all<RecipientRow>();

  const devices: Array<RecipientRow & { endpoint: string }> = [];
  for (const row of rows.results ?? []) {
    const endpoint = canonicalPushEndpoint(row.endpoint);
    if (row.vapid_key_id !== config.keyId || endpoint === null) report.skipped += 1;
    else devices.push({ ...row, endpoint });
  }
  // Nobody to push to: the hourly cap isn't counted.
  if (devices.length === 0) return report;
  if (!(await underProjectCap(deps, frame.project, nowMs))) {
    report.capped = true;
    return report;
  }

  const body = new TextEncoder().encode(JSON.stringify(payload));
  const topic = await topicOf(frame.project);
  const hosts = new Set<string>();
  await Promise.all(
    devices.map(async (row) => {
      const endpoint = row.endpoint;
      if (!(await claimSlot(db, row.id, frame.project, nowMs))) {
        report.coalesced += 1;
        return;
      }
      let status: number | null = null;
      try {
        const encrypted = await encryptPushMessage({ p256dh: row.p256dh, auth: row.auth }, body);
        const res = await deps.fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: await vapidAuthorization(config, endpoint, nowMs),
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(PUSH_TTL_SECONDS),
            urgency: frame.kind === "approval" ? "high" : "normal",
            topic,
          },
          body: encrypted,
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        });
        status = res.status;
        await res.body?.cancel().catch(() => {});
      } catch {
        // A network error, a timeout or a malformed stored key: counted as a failure. The error itself isn't logged (it
        // can name the endpoint).
        status = null;
      }
      const outcome = await recordOutcome(db, row.id, status, nowMs);
      report[outcome] += 1;
      if (outcome !== "sent") hosts.add(hostOf(endpoint));
    }),
  );
  if (report.failed > 0 || report.removed > 0) {
    console.warn("push: some devices did not take the message", { failed: report.failed, removed: report.removed, hosts: [...hosts].sort() });
  }
  return report;
}

/**
 * The Blueprint DO's side: takes each delivered inbox frame, and runs the send for a `created` one in the background.
 * `deps` is read per send (tests replace it on the DO's instance); `settled()` lets a test wait for sends in flight.
 */
export class InboxPusher {
  private readonly inFlight = new Set<Promise<void>>();
  public deps: () => InboxPushDeps;
  private readonly waitUntil: (promise: Promise<unknown>) => void;

  constructor(deps: () => InboxPushDeps, waitUntil: (promise: Promise<unknown>) => void) {
    this.deps = deps;
    this.waitUntil = waitUntil;
  }

  frameSent(frame: InboxFrame): void {
    if (frame.event !== "created") return;
    let sending: Promise<void>;
    try {
      sending = sendInboxPush(this.deps(), frame).then(
        () => undefined,
        (error: unknown) => console.error("push not sent:", error instanceof Error ? error.message : "error"),
      );
    } catch (error) {
      console.error("push not sent:", error instanceof Error ? error.message : "error");
      return;
    }
    this.inFlight.add(sending);
    void sending.finally(() => this.inFlight.delete(sending));
    try {
      this.waitUntil(sending);
    } catch {
      // No execution context to extend: the promise still runs.
    }
  }

  async settled(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
  }
}
