// Story 6.18: which Cloudflare plan an account is on, read for a deploy plan's suggestions, never for a decision.
//
// A brick's manifest may carry `planHints` ({ setting, plan, suggest, message }): when the blueprint leaves that setting
// unset (and no earlier lock fixed it through the setting's upgradeDefault), a deploy plan reads the account's
// subscriptions (GET /accounts/{id}/subscriptions, which needs Billing Read) and, on that plan, shows the hint's message.
// Nothing here switches a setting, and nothing here blocks a deploy: a token without Billing Read, an answer in a shape
// this code does not know, or Cloudflare unreachable all give "plan unknown".
//
// The deploy code names no brick and no setting (R11): which setting, what to suggest and the words shown all come from
// the manifest.
import type { Catalog, ProjectLock } from "@tangebricks/assembler";
import { CloudflareApiError, CloudflareMalformedError } from "./provisioner/cloudflare.ts";

/** The plans a hint may name. */
export type AccountPlanName = "workers-paid";

/** One manifest hint still open for this deploy: its setting is unset in the blueprint and not already the suggestion. */
export interface PendingPlanHint {
  brick: string;
  setting: string;
  plan: AccountPlanName;
  suggest: string | number | boolean;
  message: string;
}

/** The blueprint's bricks, as a blueprint lists them: an id, or `{ id, config }` with the settings it sets explicitly. */
export type BlueprintBricks = ReadonlyArray<string | { id: string; config?: Record<string, unknown> | undefined }>;

/**
 * The manifest hints that apply to this deploy. A hint applies to an enabled brick (in `lock`) whose setting:
 *  - the blueprint leaves unset (when `blueprintBricks` is known; without it, the lock's value must be the setting's
 *    default, the best a caller that has only the lock can tell);
 *  - no earlier lock fixed: a setting with an `upgradeDefault` takes the previous lock's value (or the upgradeDefault) for
 *    an app that ran the brick before, so with `previousLock` listing the brick it is decided already;
 *  - is not already the suggested value.
 */
export function pendingPlanHints(input: {
  catalog: Catalog;
  lock: ProjectLock;
  previousLock?: ProjectLock | null | undefined;
  blueprintBricks?: BlueprintBricks | null | undefined;
}): PendingPlanHint[] {
  const pending: PendingPlanHint[] = [];
  const previous = new Set((input.previousLock?.bricks ?? []).map((b) => b.id));
  const explicit = input.blueprintBricks ? new Map(input.blueprintBricks.map((b) => (typeof b === "string" ? [b, {}] : [b.id, b.config ?? {}]))) : null;
  for (const brick of input.lock.bricks ?? []) {
    const manifest = input.catalog.bricks[brick.id]?.manifest;
    if (!manifest?.planHints) continue;
    for (const hint of manifest.planHints) {
      const definition = manifest.settings[hint.setting];
      if (!definition) continue;
      const value = (brick.settings ?? {})[hint.setting];
      if (explicit) {
        if (hint.setting in (explicit.get(brick.id) ?? {})) continue;
      } else if (JSON.stringify(value) !== JSON.stringify(definition.default)) continue;
      if (definition.upgradeDefault !== undefined && previous.has(brick.id)) continue;
      if (JSON.stringify(value) === JSON.stringify(hint.suggest)) continue;
      pending.push({ brick: brick.id, setting: hint.setting, plan: hint.plan, suggest: hint.suggest, message: hint.message });
    }
  }
  return pending;
}

/**
 * Story 6.18 (review): thrown by a `read` that could not get the deploy token (the vault refused, the token is gone): the
 * plan says "token unavailable", not that Cloudflare was unreachable.
 */
export class AccountPlanTokenUnavailable extends Error {
  constructor() {
    super("the deploy token could not be read");
    this.name = "AccountPlanTokenUnavailable";
  }
}

/** Why the plan is unknown. */
export type UnknownPlanReason = "no-billing-read" | "unexpected-answer" | "unreachable" | "token-unavailable";

/** What reading the account's subscriptions found. */
export type AccountPlanProbe = { plan: "workers-paid" } | { plan: "not-workers-paid" } | { plan: "unknown"; reason: UnknownPlanReason };

/** The subscriptions endpoint's answer, as a client reads it: `result`, and result_info.total_count when given. */
export interface SubscriptionsAnswer {
  result: unknown;
  totalCount?: number | undefined;
}

/** Cloudflare's rate plan id for Workers Paid (the API docs call rate plan ids samples, so the public name is accepted too). */
const WORKERS_PAID_ID = /^workers[_-]?paid$/i;
const WORKERS_PAID_NAME = /\bworkers paid\b/i;

/**
 * Classifies a subscriptions list: Workers Paid when a subscription's rate plan is Workers Paid and its state is "Paid";
 * not Workers Paid when the whole list was read and none is; unknown when the shape is not a list of subscription objects
 * or the list was only partly read (result_info counts more than were returned).
 */
export function classifySubscriptions(answer: SubscriptionsAnswer): AccountPlanProbe {
  const list = answer.result;
  if (!Array.isArray(list) || !list.every((s) => s !== null && typeof s === "object" && !Array.isArray(s))) {
    return { plan: "unknown", reason: "unexpected-answer" };
  }
  for (const s of list as Array<{ state?: unknown; rate_plan?: unknown }>) {
    const rate = s.rate_plan && typeof s.rate_plan === "object" ? (s.rate_plan as { id?: unknown; public_name?: unknown }) : null;
    const isWorkersPaid =
      (typeof rate?.id === "string" && WORKERS_PAID_ID.test(rate.id)) || (typeof rate?.public_name === "string" && WORKERS_PAID_NAME.test(rate.public_name));
    if (isWorkersPaid && s.state === "Paid") return { plan: "workers-paid" };
  }
  if (typeof answer.totalCount === "number" && answer.totalCount > list.length) return { plan: "unknown", reason: "unexpected-answer" };
  return { plan: "not-workers-paid" };
}

/**
 * Reads the account's plan with `read` (the deploy token's GET /accounts/{id}/subscriptions). Never throws: a refusal
 * (401/403: the token has no Billing Read) is "unknown: no-billing-read", any other refusal or a malformed answer is
 * "unknown: unexpected-answer", and a network failure is "unknown: unreachable".
 */
export async function probeAccountPlan(read: () => Promise<SubscriptionsAnswer>): Promise<AccountPlanProbe> {
  try {
    return classifySubscriptions(await read());
  } catch (error) {
    if (error instanceof AccountPlanTokenUnavailable) return { plan: "unknown", reason: "token-unavailable" };
    if (error instanceof CloudflareApiError) {
      return error.status === 401 || error.status === 403 ? { plan: "unknown", reason: "no-billing-read" } : { plan: "unknown", reason: "unexpected-answer" };
    }
    if (error instanceof CloudflareMalformedError) return { plan: "unknown", reason: "unexpected-answer" };
    return { plan: "unknown", reason: "unreachable" };
  }
}

/** What a deploy plan shows about the account's plan: a line for people, and the suggestions (shown, never applied). */
export interface AccountPlanCheck {
  plan: AccountPlanProbe["plan"];
  reason?: UnknownPlanReason;
  summary: string;
  suggestions: Array<{ brick: string; setting: string; suggest: string | number | boolean; message: string }>;
}

const UNKNOWN_SUMMARY: Record<UnknownPlanReason, string> = {
  "no-billing-read": "plan unknown: the deploy token has no Billing Read (nothing is blocked)",
  "unexpected-answer": "plan unknown: Cloudflare's subscriptions answer was not understood (nothing is blocked)",
  unreachable: "plan unknown: Cloudflare could not be reached (nothing is blocked)",
  "token-unavailable": "plan unknown: the deploy token could not be read (nothing is blocked)",
};

/** The plan check for these hints and this probe. */
export function accountPlanCheck(hints: readonly PendingPlanHint[], probe: AccountPlanProbe): AccountPlanCheck {
  if (probe.plan === "unknown") return { plan: "unknown", reason: probe.reason, summary: UNKNOWN_SUMMARY[probe.reason], suggestions: [] };
  if (probe.plan === "not-workers-paid") return { plan: "not-workers-paid", summary: "This account is not on Workers Paid.", suggestions: [] };
  return {
    plan: "workers-paid",
    summary: "This account is on Workers Paid.",
    suggestions: hints.filter((h) => h.plan === "workers-paid").map((h) => ({ brick: h.brick, setting: h.setting, suggest: h.suggest, message: h.message })),
  };
}

/**
 * Story 6.18 (review): a per-account memory of probes, so plan views within `ttlMs` (default 5 minutes) neither decrypt
 * the token nor call Cloudflare again. Only answers are kept ("unreachable" and "token unavailable" are tried again).
 */
export function createAccountPlanProbeCache(options: { ttlMs?: number; now?: () => number; maxEntries?: number } = {}) {
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const now = options.now ?? (() => Date.now());
  const maxEntries = options.maxEntries ?? 1_000;
  const entries = new Map<string, { probe: AccountPlanProbe; at: number }>();
  return {
    /** The probe kept for `key` (an account), or a fresh one through `probe`, kept when it is an answer. */
    async get(key: string, probe: () => Promise<AccountPlanProbe>): Promise<AccountPlanProbe> {
      const hit = entries.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.probe;
      const fresh = await probe();
      const keep = fresh.plan !== "unknown" || fresh.reason === "no-billing-read" || fresh.reason === "unexpected-answer";
      entries.delete(key);
      if (keep) {
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
        entries.set(key, { probe: fresh, at: now() });
      }
      return fresh;
    },
    clear(): void {
      entries.clear();
    },
  };
}
export type AccountPlanProbeCache = ReturnType<typeof createAccountPlanProbeCache>;

/**
 * The whole check: null (nothing read, nothing shown) when no hint applies; otherwise the account is read once with
 * `read` and the result is shown. Never throws, never blocks.
 */
export async function checkAccountPlan(
  hints: readonly PendingPlanHint[],
  read: () => Promise<SubscriptionsAnswer>,
  cache?: { key: string; store: AccountPlanProbeCache },
): Promise<AccountPlanCheck | null> {
  if (hints.length === 0) return null;
  const probe = cache ? await cache.store.get(cache.key, () => probeAccountPlan(read)) : await probeAccountPlan(read);
  return accountPlanCheck(hints, probe);
}

/** One printable line per suggestion (for the CLI plan). */
export function describeAccountPlanCheck(check: AccountPlanCheck | null | undefined): string[] {
  if (!check) return [];
  return [`account    ${check.summary}`, ...check.suggestions.map((s) => `suggest    ${s.brick}.${s.setting}: ${JSON.stringify(s.suggest)} (${s.message})`)];
}
