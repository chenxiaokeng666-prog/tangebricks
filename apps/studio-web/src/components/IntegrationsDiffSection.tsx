import type { IntegrationDiffSummary, IntegrationsDiff } from "@tangebricks/blueprint";
import { codeAsWords } from "../copy/errors.ts";

// Story 6.13: the APIs a change imports into (or removes from) this project. An import lets the app call a new host, so a
// reviewer sees where it calls, how it authenticates (the scheme type only; no credential is stored), every operation it
// adds as a workflow node, where the spec came from, and the losses the approver acknowledges.

const shortHash = (hash: string) => hash.replace(/^sha256:/, "").slice(0, 12);

function sourceLabel(source: IntegrationDiffSummary["source"]): string {
  return source.kind === "url" ? source.url : `uploaded file${source.filename ? ` ${source.filename}` : ""}`;
}

function IntegrationCard({ entry, kind }: { entry: IntegrationDiffSummary; kind: "added" | "removed" }) {
  const added = kind === "added";
  return (
    <div
      data-testid={`integration-${kind}-${entry.app}`}
      className={`p-2 rounded text-[11px] space-y-1 border ${added ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" : "bg-red-500/10 border-red-500/30 text-red-300"}`}
    >
      <div className="font-mono font-bold">
        {added ? "+" : "-"} {entry.displayName} ({entry.app})
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-text-secondary">
        <dt className="text-text-muted">Base URL</dt>
        <dd className="font-mono break-all">{entry.baseUrl}</dd>
        <dt className="text-text-muted">Allowed hosts</dt>
        <dd className="font-mono">{entry.allowedHosts.join(", ")}</dd>
        <dt className="text-text-muted">Auth</dt>
        <dd>{entry.authType}</dd>
        <dt className="text-text-muted">Source</dt>
        <dd className="font-mono break-all">{sourceLabel(entry.source)}</dd>
        <dt className="text-text-muted">Spec</dt>
        <dd className="font-mono">sha256 {shortHash(entry.specHash)}</dd>
        <dt className="text-text-muted">Fidelity</dt>
        <dd>{entry.fidelityLevel}</dd>
      </dl>
      <ul aria-label={`Operations of ${entry.app}`} className="space-y-0.5">
        {entry.operations.map((op) => (
          <li key={op.nodeType} data-testid={`integration-op-${op.nodeType}`} className="font-mono text-text-secondary">
            {op.method} {op.path} → {op.nodeType}
          </li>
        ))}
      </ul>
      {added && entry.acknowledged.length > 0 && (
        <div data-testid={`integration-acknowledged-${entry.app}`} className="text-amber-200">
          <div className="font-semibold">Acknowledged losses ({entry.acknowledged.length})</div>
          <ul className="space-y-0.5">
            {entry.acknowledged.map((a, i) => (
              <li key={`${a.code}-${a.pointer}-${i}`} className="font-mono">
                {a.status} {a.op ?? "<document>"}: {codeAsWords(a.code)} ({a.code}) {a.pointer}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function IntegrationsDiffSection({ integrations }: { integrations: IntegrationsDiff | undefined }) {
  if (!integrations || integrations.added.length + integrations.removed.length === 0) return null;
  return (
    <div data-testid="diff-section-integrations" className="space-y-2">
      <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Imported APIs</div>
      {integrations.requiresHumanApproval && (
        <div
          role="alert"
          data-testid="integrations-review-banner"
          className="p-2 rounded bg-amber-500/15 border border-amber-400/60 text-amber-200 text-[11px] font-semibold"
        >
          Imported API changes require human approval: the app may call the hosts listed below. Only a Studio session can accept this.
        </div>
      )}
      {integrations.added.map((entry) => (
        <IntegrationCard key={`add-${entry.app}`} entry={entry} kind="added" />
      ))}
      {integrations.removed.map((entry) => (
        <IntegrationCard key={`rem-${entry.app}`} entry={entry} kind="removed" />
      ))}
    </div>
  );
}
