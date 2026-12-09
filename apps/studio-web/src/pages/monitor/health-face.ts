import type { EnvironmentHealthPayload } from "../../api.ts";
import { MONITOR_COPY } from "../../copy/monitor.ts";
import type { Status } from "../../ui/tag.tsx";

// Story 11.6: what the Monitor page's six health cards show, from an environment's health summary (page logic, no React):
// requests, server errors, response time, workflow failures, queues and the database, each a value, a line of detail and,
// where the measure has one, a status word. Also whether Cloudflare's analytics are missing from the numbers.

export type HealthCardId = "requests" | "errors" | "latency" | "failures" | "queues" | "database";

/** The cards, in reading order. */
export const HEALTH_CARD_IDS: readonly HealthCardId[] = ["requests", "errors", "latency", "failures", "queues", "database"];

export interface HealthCardFace {
  id: HealthCardId;
  title: string;
  term?: string;
  value: string;
  unit?: string;
  detail: string;
  status?: { status: Status; word: string };
  /** Nothing to measure in this window. */
  quiet: boolean;
}

/** Server errors at or above this share of requests, or failed runs above this share of runs, read as failing (as Deploys). */
const FAILING_PERCENT = 5;
const FAILING_RUNS_PERCENT = 10;

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** A count, with thousands separators. */
export function formatCount(n: number | undefined): string {
  return integer.format(Number.isFinite(n) ? (n as number) : 0);
}

/** A rate or a duration: one decimal under 100, whole numbers above. */
export function formatAmount(n: number | undefined): string {
  const value = Number.isFinite(n) ? (n as number) : 0;
  return Math.abs(value) < 100 ? decimal.format(value) : integer.format(value);
}

/** The share of `part` in `whole`, in percent; 0 when there is no whole. */
function percent(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

function rated(count: number, share: number, failingAt: number, words: { ok: string; some: string; failing: string }, inclusive: boolean) {
  if (count === 0) return { status: "ok" as const, word: words.ok };
  const failing = inclusive ? share >= failingAt : share > failingAt;
  return failing ? { status: "danger" as const, word: words.failing } : { status: "warn" as const, word: words.some };
}

/** The six cards of a summary. */
export function healthCards(summary: EnvironmentHealthPayload): HealthCardFace[] {
  const copy = MONITOR_COPY.cards;
  const requests = summary.requestCount ?? 0;
  const errors = summary.error5xxCount ?? 0;
  const runs = summary.workflows?.totalRuns ?? 0;
  const failed = summary.workflows?.failedRuns ?? 0;
  const queues = summary.queues ?? [];
  const waiting = queues.reduce((sum, q) => sum + (Number.isFinite(q.depth) ? q.depth : 0), 0);
  const deadLetters = queues.reduce((sum, q) => sum + (Number.isFinite(q.dlqCount) ? q.dlqCount : 0), 0);
  const d1 = summary.d1 ?? { queryCount: 0, p50Ms: 0, p95Ms: 0, errorCount: 0 };
  const perMinute = summary.requestsPerMinute ?? 0;
  const errorPercent = summary.errorRatePercent ?? percent(errors, requests);
  // The state is judged on the raw share, as the Deploys cards judge it, not on the server's rounded rate.
  const rawErrorPercent = percent(errors, requests);
  const perMinuteText = formatAmount(perMinute);

  return [
    {
      id: "requests",
      title: copy.requests.title,
      value: formatCount(requests),
      detail: requests === 0 ? copy.requests.none : perMinuteText === "0" ? copy.requests.rare : copy.requests.detail(perMinuteText),
      quiet: requests === 0,
    },
    {
      id: "errors",
      title: copy.errors.title,
      term: copy.errors.term,
      value: formatCount(errors),
      detail:
        requests === 0
          ? copy.errors.none
          : errors > 0 && formatAmount(errorPercent) === "0"
            ? copy.errors.rare
            : copy.errors.detail(formatAmount(errorPercent)),
      ...(requests > 0 ? { status: rated(errors, rawErrorPercent, FAILING_PERCENT, copy.errors, true) } : {}),
      quiet: requests === 0,
    },
    {
      id: "latency",
      title: copy.latency.title,
      term: copy.latency.term,
      value: requests > 0 ? formatAmount(summary.latencyP95Ms) : copy.latency.empty,
      ...(requests > 0 ? { unit: copy.latency.unit } : {}),
      detail: requests > 0 ? copy.latency.detail(formatAmount(summary.latencyP50Ms), formatAmount(summary.latencyP99Ms)) : copy.latency.none,
      quiet: requests === 0,
    },
    {
      id: "failures",
      title: copy.failures.title,
      value: formatCount(failed),
      detail: runs > 0 ? copy.failures.detail(formatCount(runs)) : copy.failures.none,
      ...(runs > 0 ? { status: rated(failed, percent(failed, runs), FAILING_RUNS_PERCENT, copy.failures, false) } : {}),
      quiet: runs === 0,
    },
    {
      id: "queues",
      title: copy.queues.title,
      value: formatCount(waiting),
      unit: copy.queues.unit,
      detail: queues.length > 0 ? copy.queues.detail(queues.length, formatCount(deadLetters)) : copy.queues.none,
      ...(deadLetters > 0 ? { status: { status: "warn" as const, word: copy.queues.failed } } : {}),
      quiet: queues.length === 0,
    },
    {
      id: "database",
      title: copy.database.title,
      term: copy.database.term,
      value: formatCount(d1.queryCount),
      unit: copy.database.unit(d1.queryCount),
      detail: d1.queryCount > 0 ? copy.database.detail(formatAmount(d1.p95Ms), formatCount(d1.errorCount)) : copy.database.none,
      ...(d1.errorCount > 0 ? { status: { status: "warn" as const, word: copy.database.errors } } : {}),
      quiet: d1.queryCount === 0,
    },
  ];
}

/**
 * True when Cloudflare's analytics are not in the summary: the API reconciles the app's own records with them only when
 * they are there (`cloudflare-graphql+d1`); anything else means the numbers are the app's own records alone.
 */
export function analyticsMissing(summary: EnvironmentHealthPayload): boolean {
  return summary.analyticsReconciliation?.source !== "cloudflare-graphql+d1";
}
