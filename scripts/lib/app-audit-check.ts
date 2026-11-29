// Story 3.9: benchmark line 11 ("audit CLI"), shared by scripts/agent-bench.ts and the live reference app proof
// (scripts/live-studio-deploy.ts --blueprint reference-ai-saas), so the two judge the same thing.
//
// The command-line tool (`pnpm app:audit`, scripts/app-audit.ts) is run in-process, exactly as a person runs it: its
// arguments (`--json <app URL>`), the key in APP_API_KEY (never an argument), its exit code and its printed output. It
// runs once per key that made known MCP calls (line 12's second agent: the full key, and the read-only one), and the
// line passes when, for every key, the calls the CLI lists (tool and HTTP status) are exactly the calls that key made.
import { main as appAuditMain } from "../app-audit.ts";
import type { AppAuditResult } from "../app-audit.ts";
import type { KnownToolCall } from "./mcp-second-agent.ts";

export interface KeyWithKnownCalls {
  /** How the evidence names the key ("full key", "read-only key"); never the key. */
  label: string;
  key: string;
  calls: KnownToolCall[];
}

interface AuditCliKeyReport {
  label: string;
  exitCode: number;
  listed: string[];
  known: string[];
  match: boolean;
  /** The CLI's error line, with no key in it (the CLI never prints one). */
  error: string | null;
}

export interface AuditCliReport {
  outcome: "pass" | "fail";
  evidence: string;
  keys: AuditCliKeyReport[];
}

/** `tool status` for a call the agent made; `tool ?` when no status came back (it matches any listing of that tool). */
const knownLabel = (c: KnownToolCall) => `${c.tool} ${c.status ?? "?"}`;

const listedLabel = (c: Extract<AppAuditResult, { ok: true }>["calls"][number]) =>
  `${c.tool} ${c.result === "answered" && c.status !== null ? c.status : c.result === "refused" ? "refused" : "no-outcome"}`;

const sorted = (list: string[]) => [...list].sort();
/**
 * Whether the listed calls are exactly the known ones: each known call with a status takes the same listed label; each
 * one without (`tool ?`) then takes any remaining listing of its tool (a status, `refused` or `no-outcome`).
 */
function sameCalls(listed: string[], known: string[]): boolean {
  if (listed.length !== known.length) return false;
  const left = [...listed];
  const take = (match: (label: string) => boolean) => {
    const i = left.findIndex(match);
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  };
  for (const k of known.filter((l) => !l.endsWith(" ?"))) if (!take((l) => l === k)) return false;
  for (const k of known.filter((l) => l.endsWith(" ?"))) if (!take((l) => l.startsWith(k.slice(0, -1)))) return false;
  return left.length === 0;
}

/**
 * Runs `pnpm app:audit --json <origin>` for each key (APP_API_KEY; APP_ACCESS_KEY when the preview keeps every path behind
 * its access key) and compares what it lists with the calls the key made. Pass when every key's list matches and at least
 * one call was made; otherwise fail, naming the key and what differs.
 */
export async function auditCliCheck(options: {
  origin: string;
  fetch: (request: Request) => Promise<Response>;
  /** The preview's access key, for a stub-identity preview (sent by the CLI from APP_ACCESS_KEY). */
  accessKey?: string;
  keys: KeyWithKnownCalls[];
}): Promise<AuditCliReport> {
  const reports: AuditCliKeyReport[] = [];
  for (const k of options.keys) {
    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await appAuditMain(
      ["--json", options.origin],
      { APP_API_KEY: k.key, ...(options.accessKey ? { APP_ACCESS_KEY: options.accessKey } : {}) },
      { out: (t) => out.push(t), err: (t) => err.push(t), fetch: options.fetch },
    );
    let listed: string[] = [];
    if (exitCode === 0) {
      try {
        const result = JSON.parse(out.join("\n")) as Extract<AppAuditResult, { ok: true }>;
        listed = result.calls.map(listedLabel);
      } catch {
        err.push("the CLI's --json output did not parse");
      }
    }
    const known = k.calls.map(knownLabel);
    reports.push({
      label: k.label,
      exitCode,
      listed: sorted(listed),
      known: sorted(known),
      match: exitCode === 0 && err.length === 0 && sameCalls(listed, known),
      error: err.length > 0 ? err.join(" ").slice(0, 300) : null,
    });
  }
  const totalKnown = reports.reduce((n, r) => n + r.known.length, 0);
  const pass = reports.length > 0 && totalKnown > 0 && reports.every((r) => r.match);
  const describe = (r: AuditCliKeyReport) =>
    r.exitCode !== 0 || r.error
      ? `${r.label}: exit ${r.exitCode}${r.error ? ` (${r.error})` : ""}`
      : `${r.label}: ${r.listed.length} call(s) listed (${r.listed.join(", ") || "none"})${r.match ? ", the calls it made" : `, but it made ${r.known.length} (${r.known.join(", ") || "none"})`}`;
  return {
    outcome: pass ? "pass" : "fail",
    evidence: `pnpm app:audit --json <app> with APP_API_KEY (GET /api/audit/events?actor=self): ${reports.map(describe).join("; ") || "no key to audit"}${
      totalKnown === 0 && reports.length > 0 ? "; no known call to compare" : ""
    }`,
    keys: reports,
  };
}
