import { useEffect, useId, useState } from "react";
import type { FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createConnectedProject,
  deleteConnectedProject,
  fetchConnectedProjectOverview,
  fetchConnectedProjects,
  fetchOrgCloudflareTokens,
  saveAnalyticsToken,
  updateConnectedProjectSecrets,
} from "../api.ts";
import type {
  ConnectedProjectGroupTraffic,
  ConnectedProjectOverview,
  ConnectedProjectShadowEntry,
  ConnectedProjectStatus,
  ConnectedProjectSummary,
  ConnectedProjectTimelineEntry,
  ConnectedProjectWindow,
} from "../api.ts";
import { useCan } from "../data/permissions.ts";
import { getActiveOrg, useStudioStore } from "../store.ts";
import { MigrationStateBadge } from "./Badges.tsx";

// Story 2.14: Connected projects. An existing app that runs bricks, shown as a migration timeline: one row per route
// group with where it answers from and since when, its traffic share, and brick versus app error rates. Everything is
// read through Studio's server; the browser never calls the app and never sees the status key or the Cloudflare token.

const WINDOWS: ConnectedProjectWindow[] = ["24h", "7d", "30d"];
/** No auto-polling faster than this; the owner refreshes by hand. */
const OVERVIEW_REFETCH_MS = 60_000;

const STATUS_ERROR_TEXT: Record<string, string> = {
  STATUS_UNAVAILABLE: "The app's status endpoint did not answer. Check the base URL, the status key, and that the app mounts the endpoint.",
  STATUS_REFUSED: "Refused: the status URL, or a redirect from it, points at a private or local address.",
  STATUS_INVALID: "The status endpoint answered with something that is not the documented status shape.",
  STATUS_TOO_LARGE: "The status endpoint's answer is larger than 64 KB.",
  STATUS_KEY_UNREADABLE: "Studio could not read the stored status key. Enter it again with Replace key or token; the project and its flip dates stay.",
};

const TRAFFIC_ERROR_TEXT: Record<string, string> = {
  ANALYTICS_FORBIDDEN: "The Cloudflare token cannot read Analytics Engine. Give it the Account Analytics: Read permission.",
  ANALYTICS_UNAVAILABLE: "Cloudflare's Analytics Engine did not answer. Try refreshing in a minute.",
  TOKEN_UNAVAILABLE:
    "The Cloudflare token for this project was revoked or removed. Choose an active token with Replace key or token; the project and its flip dates stay.",
  ANALYTICS_TOO_LARGE: "Analytics Engine answered with more than 1 MB. The dataset has too many distinct route groups to show.",
  INVALID_DATASET: "The stored dataset name is not valid.",
  GUARD_REFUSED: "Studio refused to send the query.",
};

function formatHour(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 13)}:00 UTC`;
}

function percent(part: number, whole: number): string {
  if (whole <= 0) return "—";
  const p = (part / whole) * 100;
  return `${p >= 10 || p === 0 ? Math.round(p) : p.toFixed(1)}%`;
}

function isStatusOk(status: ConnectedProjectOverview["status"]): status is ConnectedProjectStatus {
  return !("error" in status);
}

function shadowText(shadow: ConnectedProjectShadowEntry | undefined): string | null {
  if (!shadow) return null;
  if ("error" in shadow) return "comparison failed to run";
  if (shadow.exact) return `exact over ${shadow.compared} compared${shadow.exactSince ? ` since ${formatHour(shadow.exactSince)}` : ""}`;
  return `${shadow.differing} of ${shadow.compared} differ`;
}

function stateText(entry: ConnectedProjectTimelineEntry): string {
  switch (entry.state) {
    case "brick":
      return entry.since ? `On bricks since ${formatHour(entry.since)}` : "On bricks (first brick traffic not seen yet)";
    case "shadow":
      return entry.since ? `Shadow since ${formatHour(entry.since)}` : "Shadow";
    case "app":
      return "Answered by the app";
    default:
      return "Unknown: the status endpoint could not be read";
  }
}

function TimelineRow({ entry, traffic }: { entry: ConnectedProjectTimelineEntry; traffic: ConnectedProjectGroupTraffic | undefined }) {
  const h = traffic?.handlers;
  const total = h ? h.app.total + h.brick.total + h.shadow.total : 0;
  const shadow = shadowText(entry.shadow);
  return (
    <tr data-testid={`connected-timeline-row-${entry.group}`} className="border-t border-border align-top">
      <th scope="row" className="py-2 pr-3 text-left font-mono text-xs text-text-primary">
        {entry.group}
      </th>
      <td className="py-2 pr-3 text-xs text-text-secondary">
        <div className="flex flex-wrap items-center gap-2">
          <MigrationStateBadge testId={`connected-state-${entry.group}`} state={entry.state} />
          <span data-testid={`connected-since-${entry.group}`}>{stateText(entry)}</span>
        </div>
        {shadow ? (
          <div data-testid={`connected-shadow-${entry.group}`} className="mt-1 text-[11px] text-text-muted">
            Shadow comparison: {shadow}
          </div>
        ) : null}
      </td>
      <td data-testid={`connected-share-${entry.group}`} className="py-2 pr-3 text-xs text-text-secondary">
        {h ? (
          <>
            brick {percent(h.brick.total, total)} · shadow {percent(h.shadow.total, total)} · app {percent(h.app.total, total)}
            <div className="text-[11px] text-text-muted">{total.toLocaleString("en-US")} requests</div>
          </>
        ) : (
          "—"
        )}
      </td>
      <td className="py-2 text-xs text-text-secondary">
        {h ? (
          <>
            <div data-testid={`connected-errors-brick-${entry.group}`}>brick {percent(h.brick.errors, h.brick.total)}</div>
            <div data-testid={`connected-errors-app-${entry.group}`}>app {percent(h.app.errors + h.shadow.errors, h.app.total + h.shadow.total)}</div>
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

function ProjectOverview({
  orgId,
  project,
  canConnect,
  deniedReason,
}: {
  orgId: string;
  project: ConnectedProjectSummary;
  canConnect: boolean;
  deniedReason: string | null;
}) {
  const [trafficWindow, setTrafficWindow] = useState<ConnectedProjectWindow>("7d");
  const catalog = useStudioStore((s) => s.catalog);
  const selectItem = useStudioStore((s) => s.selectItem);
  const headingId = useId();
  const query = useQuery({
    queryKey: ["connected-project-overview", orgId, project.id, trafficWindow],
    queryFn: () => fetchConnectedProjectOverview(orgId, project.id, trafficWindow),
    enabled: canConnect,
    refetchInterval: OVERVIEW_REFETCH_MS,
    refetchIntervalInBackground: false,
  });

  if (!canConnect) {
    return (
      <p data-testid="connected-overview-forbidden" className="text-xs text-text-muted">
        {deniedReason}
      </p>
    );
  }

  const data = query.data;
  const trafficGroups = data && !("error" in data.traffic) ? data.traffic.groups : [];
  return (
    <section aria-labelledby={headingId} data-testid="connected-overview" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id={headingId} className="text-sm font-bold text-text-primary">
          Migration timeline: {project.name}
        </h3>
        <div className="flex items-center gap-2">
          <div role="group" aria-label="Traffic window" className="flex rounded border border-border overflow-hidden">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                data-testid={`connected-window-${w}`}
                aria-pressed={trafficWindow === w}
                onClick={() => setTrafficWindow(w)}
                className={`px-2.5 py-1 text-xs ${trafficWindow === w ? "bg-surface-control text-accent font-bold" : "text-text-secondary hover:bg-surface-control/60"}`}
              >
                {w}
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="connected-refresh"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="px-2.5 py-1 rounded border border-border-strong text-xs text-text-primary hover:bg-surface-control disabled:opacity-60"
          >
            {query.isFetching ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {query.isError ? (
        <div role="alert" data-testid="connected-overview-error" className="p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
          {query.error instanceof Error ? query.error.message : "Failed to load the overview"}
        </div>
      ) : null}
      {query.isPending ? (
        <div aria-busy="true" data-testid="connected-overview-loading" className="text-xs text-text-muted">
          Loading the overview…
        </div>
      ) : null}

      {data ? (
        <>
          {isStatusOk(data.status) ? (
            <div data-testid="connected-bricks" className="text-xs text-text-secondary">
              <span className="font-semibold text-text-primary">Bricks in use: </span>
              {data.status.bricks.length === 0 ? (
                "none reported"
              ) : (
                <ul className="inline-flex flex-wrap gap-2 align-middle">
                  {data.status.bricks.map((b) => (
                    <li key={b.id}>
                      {catalog[b.id] ? (
                        <button
                          type="button"
                          data-testid={`connected-brick-link-${b.id}`}
                          onClick={() => selectItem({ kind: "brick", id: b.id }, "bricks")}
                          className="font-mono text-accent hover:underline"
                        >
                          {b.id}@{b.version}
                        </button>
                      ) : (
                        <span data-testid={`connected-brick-${b.id}`} className="font-mono">
                          {b.id}@{b.version}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div role="alert" data-testid="connected-status-error" className="p-3 rounded border border-amber-500/40 bg-amber-950/30 text-xs text-amber-200">
              {STATUS_ERROR_TEXT[data.status.error] ?? `The status endpoint could not be read (${data.status.error}).`}
            </div>
          )}
          {"error" in data.traffic ? (
            <div role="alert" data-testid="connected-traffic-error" className="p-3 rounded border border-amber-500/40 bg-amber-950/30 text-xs text-amber-200">
              {TRAFFIC_ERROR_TEXT[data.traffic.error] ?? `Traffic could not be read (${data.traffic.error}).`}
            </div>
          ) : null}

          {data.timeline.length === 0 ? (
            <p data-testid="connected-timeline-empty" className="text-xs text-text-muted">
              No route groups yet: the switch names none and no traffic was counted in this window.
            </p>
          ) : (
            <table data-testid="connected-timeline" className="w-full border-collapse">
              <caption className="sr-only">
                Route groups of {project.name}, over the last {data.window}
              </caption>
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-text-muted">
                  <th scope="col" className="pb-1 pr-3 font-semibold">
                    Group
                  </th>
                  <th scope="col" className="pb-1 pr-3 font-semibold">
                    State
                  </th>
                  <th scope="col" className="pb-1 pr-3 font-semibold">
                    Traffic share
                  </th>
                  <th scope="col" className="pb-1 font-semibold">
                    Error rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.timeline.map((entry) => (
                  <TimelineRow key={entry.group} entry={entry} traffic={trafficGroups.find((g) => g.group === entry.group)} />
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : null}
    </section>
  );
}

/**
 * Saves a least-privilege analytics token (Account Analytics: Read) in the org's vault with the plain token route. It does
 * not verify deploy permissions and does not connect any project's deploy environments.
 */
function AnalyticsTokenForm({ orgId, onSaved }: { orgId: string; onSaved: (tokenRef: string) => void }) {
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState("");
  const [accountName, setAccountName] = useState("");
  const [token, setToken] = useState("");
  const ids = { accountId: useId(), accountName: useId(), token: useId() };
  const mutation = useMutation({
    mutationFn: () => saveAnalyticsToken(orgId, { accountId: accountId.trim(), accountName: accountName.trim() || undefined, token: token.trim() }),
    onSuccess: async (saved) => {
      setToken("");
      await queryClient.invalidateQueries({ queryKey: ["org-cloudflare-tokens", orgId] });
      onSaved(saved.tokenRef);
    },
  });
  const inputClass = "w-full px-3 py-2 rounded bg-surface-control border border-border-strong text-xs text-text-primary";
  return (
    <form
      data-testid="connected-token-form"
      aria-label="Save an analytics token"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
      className="grid grid-cols-2 gap-3 p-3 rounded border border-border bg-surface-base"
    >
      <p className="col-span-2 text-[11px] text-text-muted">
        Make a Cloudflare API token with only <span className="font-semibold">Account Analytics: Read</span> on the account that holds the app's dataset. It is
        stored encrypted in this organization's vault and is not used for deploys from this screen.
      </p>
      <div>
        <label htmlFor={ids.accountId} className="block text-xs font-semibold text-text-secondary mb-1">
          Cloudflare account ID
        </label>
        <input
          id={ids.accountId}
          data-testid="connected-token-account-id"
          required
          pattern="[a-fA-F0-9]{32}"
          title="The 32-character account ID"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          className={`${inputClass} font-mono`}
        />
      </div>
      <div>
        <label htmlFor={ids.accountName} className="block text-xs font-semibold text-text-secondary mb-1">
          Account name (optional)
        </label>
        <input
          id={ids.accountName}
          data-testid="connected-token-account-name"
          maxLength={120}
          value={accountName}
          onChange={(e) => setAccountName(e.target.value)}
          className={inputClass}
        />
      </div>
      <div className="col-span-2">
        <label htmlFor={ids.token} className="block text-xs font-semibold text-text-secondary mb-1">
          Analytics token
        </label>
        <input
          id={ids.token}
          data-testid="connected-token-value"
          type="password"
          autoComplete="off"
          required
          minLength={8}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className={`${inputClass} font-mono`}
        />
      </div>
      {mutation.isError ? (
        <div role="alert" data-testid="connected-token-error" className="col-span-2 p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
          {mutation.error instanceof Error ? mutation.error.message : "Failed to save the token"}
        </div>
      ) : null}
      <div className="col-span-2">
        <button
          type="submit"
          data-testid="connected-token-submit"
          disabled={mutation.isPending}
          className="px-3 py-1.5 rounded bg-surface-control border border-border-strong text-xs text-text-primary disabled:opacity-60"
        >
          {mutation.isPending ? "Saving…" : "Save analytics token"}
        </button>
      </div>
    </form>
  );
}

function AddConnectedProjectForm({ orgId, onAdded }: { orgId: string; onAdded: (project: ConnectedProjectSummary) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [statusKey, setStatusKey] = useState("");
  const [tokenRef, setTokenRef] = useState("");
  const [dataset, setDataset] = useState("");
  const [tokenFormOpen, setTokenFormOpen] = useState(false);
  const ids = { name: useId(), baseUrl: useId(), statusKey: useId(), token: useId(), dataset: useId(), heading: useId() };

  const tokensQuery = useQuery({ queryKey: ["org-cloudflare-tokens", orgId], queryFn: () => fetchOrgCloudflareTokens(orgId) });
  const activeTokens = (tokensQuery.data ?? []).filter((t) => t.status === "active");

  const firstTokenRef = activeTokens[0]?.tokenRef ?? "";
  useEffect(() => {
    if (!tokenRef && firstTokenRef) setTokenRef(firstTokenRef);
  }, [firstTokenRef, tokenRef]);

  const mutation = useMutation({
    mutationFn: () => createConnectedProject(orgId, { name: name.trim(), baseUrl: baseUrl.trim(), statusKey, tokenRef, dataset: dataset.trim() }),
    onSuccess: async (project) => {
      setName("");
      setBaseUrl("");
      setStatusKey("");
      setDataset("");
      await queryClient.invalidateQueries({ queryKey: ["connected-projects", orgId] });
      onAdded(project);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };

  const inputClass = "w-full px-3 py-2 rounded bg-surface-control border border-border-strong text-xs text-text-primary";
  return (
    <section aria-labelledby={ids.heading} data-testid="connected-add" className="p-4 rounded-lg bg-surface-raised border border-border space-y-3">
      <h3 id={ids.heading} className="text-sm font-bold text-text-primary">
        Connect an existing app
      </h3>
      <p className="text-[11px] text-text-muted">
        Studio reads the app's status endpoint with its status key and its route-handler traffic from Analytics Engine with a Cloudflare token from this
        organization's vault. Neither the key nor the token is ever sent to your browser.
      </p>
      {tokensQuery.isSuccess && activeTokens.length === 0 ? (
        <div data-testid="connected-no-tokens" className="p-3 rounded border border-amber-500/40 bg-amber-950/30 text-xs text-amber-200">
          Save an analytics token first. It needs only Account Analytics: Read on the account that holds the app's dataset.
        </div>
      ) : null}
      <button
        type="button"
        data-testid="connected-token-toggle"
        aria-expanded={tokenFormOpen || (tokensQuery.isSuccess && activeTokens.length === 0)}
        onClick={() => setTokenFormOpen((v) => !v)}
        className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-primary hover:bg-surface-control"
      >
        Add an analytics token
      </button>
      {tokenFormOpen || (tokensQuery.isSuccess && activeTokens.length === 0) ? (
        <AnalyticsTokenForm
          orgId={orgId}
          onSaved={(saved) => {
            setTokenRef(saved);
            setTokenFormOpen(false);
          }}
        />
      ) : null}
      <form onSubmit={onSubmit} className="grid grid-cols-2 gap-3" data-testid="connected-add-form">
        <div>
          <label htmlFor={ids.name} className="block text-xs font-semibold text-text-secondary mb-1">
            Name
          </label>
          <input
            id={ids.name}
            data-testid="connected-input-name"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={ids.baseUrl} className="block text-xs font-semibold text-text-secondary mb-1">
            Base URL (https)
          </label>
          <input
            id={ids.baseUrl}
            data-testid="connected-input-base-url"
            type="url"
            required
            placeholder="https://app.example"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={ids.statusKey} className="block text-xs font-semibold text-text-secondary mb-1">
            Status key
          </label>
          <input
            id={ids.statusKey}
            data-testid="connected-input-status-key"
            type="password"
            autoComplete="new-password"
            data-1p-ignore="true"
            data-lpignore="true"
            required
            value={statusKey}
            onChange={(e) => setStatusKey(e.target.value)}
            className={`${inputClass} font-mono`}
          />
        </div>
        <div>
          <label htmlFor={ids.dataset} className="block text-xs font-semibold text-text-secondary mb-1">
            Analytics Engine dataset
          </label>
          <input
            id={ids.dataset}
            data-testid="connected-input-dataset"
            required
            pattern="[a-z][a-z0-9_]{0,63}"
            title="Lower-case letters, digits and underscores, starting with a letter"
            value={dataset}
            onChange={(e) => setDataset(e.target.value)}
            className={`${inputClass} font-mono`}
          />
        </div>
        <div className="col-span-2">
          <label htmlFor={ids.token} className="block text-xs font-semibold text-text-secondary mb-1">
            Cloudflare token (from the vault)
          </label>
          <select
            id={ids.token}
            data-testid="connected-input-token"
            required
            value={tokenRef}
            onChange={(e) => setTokenRef(e.target.value)}
            className={inputClass}
          >
            {activeTokens.length === 0 ? <option value="">No active token</option> : null}
            {activeTokens.map((t) => (
              <option key={t.tokenRef} value={t.tokenRef}>
                {t.accountName} (…{t.tokenLast4})
              </option>
            ))}
          </select>
        </div>
        {mutation.isError ? (
          <div role="alert" data-testid="connected-add-error" className="col-span-2 p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
            {mutation.error instanceof Error ? mutation.error.message : "Failed to connect the project"}
          </div>
        ) : null}
        <div className="col-span-2">
          <button
            type="submit"
            data-testid="connected-add-submit"
            disabled={mutation.isPending || !tokenRef}
            className="px-4 py-2 rounded bg-accent text-surface-base text-xs font-bold disabled:opacity-60"
          >
            {mutation.isPending ? "Connecting…" : "Connect app"}
          </button>
        </div>
      </form>
    </section>
  );
}

/** A token saved with only Analytics scopes (the Connected screen's least-privilege token); it is never a deploy target. */
function isAnalyticsOnlyToken(token: { scopes: string[] }): boolean {
  return token.scopes.includes("analytics:read") && token.scopes.every((scope) => scope.startsWith("analytics:"));
}

/**
 * Story 3.10: replaces a connected project's status key and/or its analytics token in place, so the project keeps its
 * saved flip dates. Both fields are write-only: the key on file is never shown, only its hint after a save. Leaving a
 * field empty keeps what is on file.
 */
function ReplaceSecretsForm({ orgId, project, onClose }: { orgId: string; project: ConnectedProjectSummary; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [statusKey, setStatusKey] = useState("");
  const [tokenRef, setTokenRef] = useState("");
  const [emptyError, setEmptyError] = useState(false);
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const ids = { statusKey: useId(), token: useId(), keyHelp: useId() };

  const tokensQuery = useQuery({ queryKey: ["org-cloudflare-tokens", orgId], queryFn: () => fetchOrgCloudflareTokens(orgId) });
  // Analytics-only tokens (saved from this screen) first: they are the least-privilege choice for reading traffic.
  const activeTokens = (tokensQuery.data ?? [])
    .filter((t) => t.status === "active")
    .sort((a, b) => Number(isAnalyticsOnlyToken(b)) - Number(isAnalyticsOnlyToken(a)));

  const mutation = useMutation({
    mutationFn: (body: { statusKey?: string; tokenRef?: string }) => updateConnectedProjectSecrets(orgId, project.id, body),
    onSuccess: async (updated) => {
      setStatusKey("");
      setTokenRef("");
      setSavedHint(updated.statusKeyHint);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["connected-projects", orgId] }),
        queryClient.invalidateQueries({ queryKey: ["connected-project-overview", orgId, project.id] }),
      ]);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSavedHint(null);
    const body = { ...(statusKey ? { statusKey } : {}), ...(tokenRef ? { tokenRef } : {}) };
    if (!body.statusKey && !body.tokenRef) {
      setEmptyError(true);
      return;
    }
    setEmptyError(false);
    mutation.mutate(body);
  };

  const inputClass = "w-full px-3 py-2 rounded bg-surface-control border border-border-strong text-xs text-text-primary";
  return (
    <form
      data-testid={`connected-replace-form-${project.id}`}
      aria-label={`Replace key or token for ${project.name}`}
      onSubmit={onSubmit}
      className="w-full grid grid-cols-2 gap-3 p-3 rounded border border-border bg-surface-base"
    >
      <p className="col-span-2 text-[11px] text-text-muted">
        Replace the status key, the analytics token, or both. A field left empty keeps what is on file. The project and its flip dates stay.
      </p>
      <div>
        <label htmlFor={ids.statusKey} className="block text-xs font-semibold text-text-secondary mb-1">
          New status key
        </label>
        <input
          id={ids.statusKey}
          data-testid={`connected-replace-status-key-${project.id}`}
          type="password"
          autoComplete="new-password"
          data-1p-ignore="true"
          data-lpignore="true"
          aria-describedby={ids.keyHelp}
          value={statusKey}
          onChange={(e) => {
            setStatusKey(e.target.value);
            setEmptyError(false);
          }}
          className={`${inputClass} font-mono`}
        />
        <p id={ids.keyHelp} className="mt-1 text-[11px] text-text-muted">
          Key on file: {project.statusKeyHint}. Leave empty to keep it.
        </p>
      </div>
      <div>
        <label htmlFor={ids.token} className="block text-xs font-semibold text-text-secondary mb-1">
          Analytics token (from the vault)
        </label>
        <select
          id={ids.token}
          data-testid={`connected-replace-token-${project.id}`}
          value={tokenRef}
          onChange={(e) => {
            setTokenRef(e.target.value);
            setEmptyError(false);
          }}
          className={inputClass}
        >
          <option value="">Keep the current token</option>
          {activeTokens.map((t) => (
            <option key={t.tokenRef} value={t.tokenRef}>
              {t.accountName} (…{t.tokenLast4}){isAnalyticsOnlyToken(t) ? " · analytics only" : ""}
              {t.tokenRef === project.tokenRef ? " (current)" : ""}
            </option>
          ))}
        </select>
        {tokensQuery.isError ? (
          <div role="alert" data-testid={`connected-replace-tokens-error-${project.id}`} className="mt-1 text-[11px] text-rose-200">
            {tokensQuery.error instanceof Error ? tokensQuery.error.message : "Failed to load Cloudflare tokens"}
          </div>
        ) : null}
      </div>
      {emptyError ? (
        <div
          role="alert"
          data-testid={`connected-replace-empty-${project.id}`}
          className="col-span-2 p-3 rounded border border-amber-500/40 bg-amber-950/30 text-xs text-amber-200"
        >
          Enter a new status key, choose another token, or both.
        </div>
      ) : null}
      {mutation.isError ? (
        <div
          role="alert"
          data-testid={`connected-replace-error-${project.id}`}
          className="col-span-2 p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200"
        >
          {mutation.error instanceof Error ? mutation.error.message : "Failed to replace the key or token"}
        </div>
      ) : null}
      <div role="status" data-testid={`connected-replace-saved-${project.id}`} className="col-span-2 text-xs text-text-secondary">
        {savedHint ? `Replaced. Key on file: ${savedHint}.` : ""}
      </div>
      <div className="col-span-2 flex items-center gap-2">
        <button
          type="submit"
          data-testid={`connected-replace-submit-${project.id}`}
          disabled={mutation.isPending}
          className="px-3 py-1.5 rounded bg-accent text-surface-base text-xs font-bold disabled:opacity-60"
        >
          {mutation.isPending ? "Replacing…" : "Replace"}
        </button>
        <button type="button" onClick={onClose} className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-secondary">
          Close
        </button>
      </div>
    </form>
  );
}

export function ConnectedProjectsView() {
  const orgs = useStudioStore((s) => s.orgs);
  const activeOrgId = useStudioStore((s) => s.activeOrgId);
  const org = getActiveOrg({ orgs, activeOrgId });
  // AD-13: connecting, replacing and removing outside apps, and their overview, follow the role helper.
  const connectGate = useCan("manage_connections");
  const canConnect = connectGate.allowed;
  const orgId = org?.id ?? "";
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [replaceId, setReplaceId] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: ["connected-projects", orgId],
    queryFn: () => fetchConnectedProjects(orgId),
    enabled: Boolean(orgId),
  });
  const projects = listQuery.data ?? [];
  const selected = projects.find((p) => p.id === selectedId) ?? null;

  const removeMutation = useMutation({
    mutationFn: (id: string) => deleteConnectedProject(orgId, id),
    onSuccess: async (_data, id) => {
      setConfirmRemoveId(null);
      if (selectedId === id) setSelectedId(null);
      await queryClient.invalidateQueries({ queryKey: ["connected-projects", orgId] });
    },
  });

  if (!orgId) {
    return (
      <div data-testid="view-connected" className="text-sm text-text-muted">
        Select an organization to see its connected projects.
      </div>
    );
  }

  return (
    <div data-testid="view-connected" className="space-y-6">
      <header>
        <h2 className="text-lg font-bold text-text-primary">Connected projects</h2>
        <p className="text-xs text-text-muted">Existing apps moving onto bricks one route group at a time, with each group's state, traffic and errors.</p>
      </header>

      <section aria-label="Connected projects list" data-testid="connected-list" className="space-y-2">
        {listQuery.isError ? (
          <div role="alert" data-testid="connected-list-error" className="p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
            {listQuery.error instanceof Error ? listQuery.error.message : "Failed to load connected projects"}
          </div>
        ) : null}
        {listQuery.isSuccess && projects.length === 0 ? (
          <p data-testid="connected-list-empty" className="text-xs text-text-muted">
            No connected projects yet.
          </p>
        ) : null}
        <ul className="space-y-2">
          {projects.map((p) => (
            <li
              key={p.id}
              data-testid={`connected-project-${p.id}`}
              className={`p-3 rounded-lg bg-surface-raised border flex flex-wrap items-center justify-between gap-3 ${
                p.id === selectedId ? "border-accent ring-2 ring-accent/40" : "border-border"
              }`}
            >
              <div>
                <div className="text-sm font-semibold text-text-primary">{p.name}</div>
                <div className="text-[11px] text-text-muted font-mono">
                  {p.baseUrl} · dataset {p.dataset} · key {p.statusKeyHint}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid={`connected-open-${p.id}`}
                  aria-pressed={p.id === selectedId}
                  onClick={() => setSelectedId(p.id === selectedId ? null : p.id)}
                  className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-primary hover:bg-surface-control"
                >
                  {p.id === selectedId ? "Hide timeline" : "Show timeline"}
                  <span className="sr-only"> for {p.name}</span>
                </button>
                {canConnect ? (
                  <button
                    type="button"
                    data-testid={`connected-replace-${p.id}`}
                    aria-expanded={replaceId === p.id}
                    onClick={() => setReplaceId(replaceId === p.id ? null : p.id)}
                    className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-primary hover:bg-surface-control"
                  >
                    Replace key or token<span className="sr-only"> for {p.name}</span>
                  </button>
                ) : null}
                {canConnect ? (
                  confirmRemoveId === p.id ? (
                    <>
                      <button
                        type="button"
                        data-testid={`connected-remove-confirm-${p.id}`}
                        onClick={() => removeMutation.mutate(p.id)}
                        disabled={removeMutation.isPending}
                        className="px-3 py-1.5 rounded border border-rose-500/60 text-xs text-rose-200 hover:bg-rose-950/40"
                      >
                        Confirm remove<span className="sr-only"> {p.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(null)}
                        className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-secondary"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid={`connected-remove-${p.id}`}
                      onClick={() => setConfirmRemoveId(p.id)}
                      className="px-3 py-1.5 rounded border border-border-strong text-xs text-text-secondary hover:bg-surface-control"
                    >
                      Remove<span className="sr-only"> {p.name}</span>
                    </button>
                  )
                ) : null}
              </div>
              {canConnect && replaceId === p.id ? <ReplaceSecretsForm orgId={orgId} project={p} onClose={() => setReplaceId(null)} /> : null}
            </li>
          ))}
        </ul>
        {removeMutation.isError ? (
          <div role="alert" data-testid="connected-remove-error" className="p-3 rounded border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200">
            {removeMutation.error instanceof Error ? removeMutation.error.message : "Failed to remove the project"}
          </div>
        ) : null}
      </section>

      {selected ? (
        <div className="p-4 rounded-lg bg-surface-raised border border-border">
          <ProjectOverview orgId={orgId} project={selected} canConnect={canConnect} deniedReason={connectGate.reason} />
        </div>
      ) : null}

      {canConnect ? (
        <AddConnectedProjectForm orgId={orgId} onAdded={(p) => setSelectedId(p.id)} />
      ) : (
        <p data-testid="connected-readonly-reason" className="text-xs text-text-muted">
          {connectGate.reason}
        </p>
      )}
    </div>
  );
}
