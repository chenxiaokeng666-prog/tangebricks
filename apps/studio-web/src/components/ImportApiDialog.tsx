import { useMemo, useState } from "react";
import { IntegrationImportApiError, acceptProjectProposal, previewIntegrationImport, proposeIntegrationImport } from "../api.ts";
import type { ImportReportStatus, IntegrationImportPreview, IntegrationImportRequest, IntegrationImportSource } from "../api.ts";
import { useStudioStore } from "../store.ts";

// Story 6.13: import your own API. The builder gives a spec by https URL or as a file (OpenAPI 3.x, Swagger 2.0 or Google
// Discovery) and an app id, sees the import report (what was mapped, normalized, curated, approximated or unsupported, with
// blocking entries flagged), chooses up to 30 operations, acknowledges every loss, and approves. Approving creates the
// same pending proposal the MCP import_api tool creates and accepts it as this human session.

const STATUSES: ImportReportStatus[] = ["mapped", "normalized", "curated", "approximated", "unsupported"];
const SLUG = /^[a-z][a-z0-9-]{1,39}$/;

const ERROR_TEXT: Record<string, string> = {
  IMPORT_URL_INVALID: "That is not a valid URL.",
  IMPORT_URL_NOT_HTTPS: "The spec URL must use https://.",
  IMPORT_URL_CREDENTIALS: "The spec URL must not carry a username, password, key or token.",
  IMPORT_URL_FORBIDDEN: "That address is not a public https address (private, loopback and metadata hosts are refused).",
  IMPORT_SPEC_UNAVAILABLE: "The spec URL could not be fetched.",
  IMPORT_SPEC_TIMEOUT: "The spec URL did not answer in time.",
  IMPORT_SPEC_TOO_LARGE: "The spec is larger than 2 MiB.",
  IMPORT_SPEC_INVALID: "The file is not an OpenAPI 3.x, Swagger 2.0 or Google Discovery document.",
  IMPORT_APP_INVALID: "The app id must be a lowercase slug of 2-40 characters.",
  INTEGRATION_APP_EXISTS: "That app id is already used by a catalog integration, a brick or an import in this project.",
  IMPORT_NO_HTTPS_SERVER: "The spec names no https server; give a base URL.",
  IMPORT_BASEURL_INVALID: "The base URL must be an https:// URL without credentials or query.",
  IMPORT_NO_OPERATIONS: "Select at least one operation.",
  IMPORT_TOO_MANY_OPERATIONS: "Select at most 30 operations.",
  IMPORT_BLOCKING_OPERATION: "A selected operation cannot run faithfully; deselect it.",
  IMPORT_SPEC_CHANGED: "The spec changed since the preview; preview it again.",
};

function describeImportError(error: unknown): string {
  if (error instanceof IntegrationImportApiError) return `${error.code}: ${ERROR_TEXT[error.code] ?? error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function ImportApiDialog({ project, onClose }: { project: string; onClose: () => void }) {
  const [mode, setMode] = useState<"url" | "upload">("url");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [app, setApp] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [preview, setPreview] = useState<IntegrationImportPreview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // What the shown preview was made from: a change to the URL, the file, the app id or the base URL makes it stale, and
  // Approve waits for a new preview (the approved baseUrl and allowedHosts must be the previewed ones).
  const [previewedInputs, setPreviewedInputs] = useState<string | null>(null);
  const inputs = JSON.stringify([mode, url.trim(), file?.name ?? null, file?.text ?? null, app.trim(), baseUrl.trim()]);
  const inputsChanged = preview !== null && previewedInputs !== inputs;

  const source = (): IntegrationImportSource | null =>
    mode === "url" ? (url.trim() ? { kind: "url", url: url.trim() } : null) : file ? { kind: "upload", text: file.text, filename: file.name } : null;
  const request = (extra: Partial<IntegrationImportRequest> = {}): IntegrationImportRequest | null => {
    const src = source();
    if (!src) return null;
    return { app: app.trim(), source: src, ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}), ...extra };
  };

  const blockingSelected = useMemo(
    () => (preview ? preview.operations.filter((o) => o.blocking && selected.includes(o.operationId)).map((o) => o.operationId) : []),
    [preview, selected],
  );
  const selectionChanged = preview !== null && (selected.length !== preview.selection.length || selected.some((id) => !preview.selection.includes(id)));
  const needsAck = (preview?.acknowledgements.length ?? 0) > 0;
  const canApprove =
    preview !== null &&
    !busy &&
    selected.length > 0 &&
    selected.length <= (preview?.cap.max ?? 30) &&
    blockingSelected.length === 0 &&
    !selectionChanged &&
    !inputsChanged &&
    (!needsAck || acknowledged);

  const runPreview = async (operations?: string[]) => {
    const body = request(operations ? { operations } : {});
    if (!body) return setError("Give a spec URL or choose a file.");
    if (!SLUG.test(body.app)) return setError(`IMPORT_APP_INVALID: ${ERROR_TEXT.IMPORT_APP_INVALID}`);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const res = await previewIntegrationImport(project, body);
      setPreview(res.preview);
      setPreviewedInputs(inputs);
      setSelected(res.preview.selection);
      setAcknowledged(false);
    } catch (err) {
      setError(describeImportError(err));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!preview || !canApprove) return;
    const body = request({ operations: selected, expectedSpecHash: preview.specHash });
    if (!body) return;
    setBusy(true);
    setError(null);
    try {
      const proposed = await proposeIntegrationImport(project, body);
      const accepted = await acceptProjectProposal(project, proposed.proposalId);
      if (!accepted.ok) {
        setError(accepted.message);
        return;
      }
      useStudioStore.setState({ projectState: accepted.state, readiness: accepted.readiness, currentRevision: accepted.revision });
      setDone(`Imported ${body.app}: ${selected.length} operation(s) are now workflow nodes int:${body.app}.*`);
    } catch (err) {
      setError(describeImportError(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-api-title"
      data-testid="import-api-dialog"
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-auto rounded-lg bg-surface-raised border border-border-strong p-5 space-y-4 text-xs shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="import-api-title" className="text-sm font-bold text-text-primary">
              Import your own API
            </h3>
            <p className="text-text-secondary mt-0.5">
              OpenAPI 3.x, Swagger 2.0 or Google Discovery. Credentials are never stored; connect them under Connections.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="import-api-close"
            className="px-2 py-1 rounded-sm bg-surface-control border border-border text-text-secondary"
          >
            Close
          </button>
        </div>

        <fieldset className="space-y-2">
          <legend className="font-semibold text-text-primary">Spec</legend>
          <div className="flex gap-4">
            <label className="flex items-center gap-1 text-text-secondary">
              <input type="radio" name="import-api-mode" checked={mode === "url"} onChange={() => setMode("url")} data-testid="import-api-mode-url" />
              From URL
            </label>
            <label className="flex items-center gap-1 text-text-secondary">
              <input type="radio" name="import-api-mode" checked={mode === "upload"} onChange={() => setMode("upload")} data-testid="import-api-mode-upload" />
              Upload a file
            </label>
          </div>
          {mode === "url" ? (
            <label className="block text-text-secondary">
              Spec URL (https)
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                data-testid="import-api-url"
                placeholder="https://api.example.com/openapi.json"
                className="mt-1 w-full px-2 py-1.5 rounded-sm bg-surface-base border border-border text-text-primary font-mono"
              />
            </label>
          ) : (
            <label className="block text-text-secondary">
              Spec file (JSON or YAML, at most 2 MiB)
              <input
                type="file"
                accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
                data-testid="import-api-file"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  setFile(f ? { name: f.name, text: await f.text() } : null);
                }}
                className="mt-1 block w-full text-text-primary"
              />
            </label>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-text-secondary">
              App id (node types become int:&lt;app&gt;.&lt;operation&gt;)
              <input
                value={app}
                onChange={(e) => setApp(e.target.value)}
                data-testid="import-api-app"
                placeholder="my-api"
                className="mt-1 w-full px-2 py-1.5 rounded-sm bg-surface-base border border-border text-text-primary font-mono"
              />
            </label>
            <label className="block text-text-secondary">
              Base URL override (optional)
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                data-testid="import-api-base-url"
                placeholder="https://api.example.com/v1"
                className="mt-1 w-full px-2 py-1.5 rounded-sm bg-surface-base border border-border text-text-primary font-mono"
              />
            </label>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runPreview(preview ? selected : undefined)}
            data-testid="import-api-preview"
            className="px-3 py-1.5 rounded-sm bg-sky-700 hover:bg-sky-600 text-white font-semibold disabled:opacity-50"
          >
            {preview ? "Preview again" : "Preview"}
          </button>
        </fieldset>

        {error && (
          <div role="alert" data-testid="import-api-error" className="p-2 rounded-sm bg-red-500/10 border border-red-500/40 text-red-300">
            {error}
          </div>
        )}
        {done && (
          <div role="status" data-testid="import-api-done" className="p-2 rounded-sm bg-emerald-500/10 border border-emerald-500/40 text-emerald-300">
            {done}
          </div>
        )}

        {preview && (
          <section aria-label="Import report" data-testid="import-api-report" className="space-y-3">
            <div className="text-text-secondary">
              <span className="font-mono">{preview.format}</span> · base URL <span className="font-mono">{preview.baseUrl}</span> · auth {preview.authType} ·
              spec <span className="font-mono">{preview.specHash.slice(7, 19)}</span>
            </div>
            <ul className="flex flex-wrap gap-2" aria-label="Report summary">
              {STATUSES.map((status) => (
                <li key={status} data-testid={`import-api-summary-${status}`} className="px-2 py-0.5 rounded-sm bg-surface-control text-text-secondary">
                  {status}: {preview.report.summary[status] ?? 0}
                </li>
              ))}
            </ul>

            {preview.cap.reason && (
              <div data-testid="import-api-cap" className="p-2 rounded-sm bg-surface-base border border-border text-amber-200">
                {preview.cap.reason}
              </div>
            )}

            <fieldset className="space-y-1">
              <legend className="font-semibold text-text-primary">
                Operations ({selected.length}/{preview.cap.max} selected of {preview.cap.total})
              </legend>
              <ul className="max-h-56 overflow-auto space-y-0.5">
                {preview.operations.map((op) => {
                  const checked = selected.includes(op.operationId);
                  const atCap = !checked && selected.length >= preview.cap.max;
                  return (
                    <li key={op.operationId}>
                      <label className={`flex items-center gap-2 ${op.blocking ? "text-red-300" : "text-text-secondary"}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={atCap}
                          onChange={() => toggle(op.operationId)}
                          data-testid={`import-api-op-${op.operationId}`}
                        />
                        <span className="font-mono">
                          {op.method} {op.path}
                        </span>
                        <span>{op.operationId}</span>
                        {op.blocking && (
                          <span data-testid={`import-api-blocking-${op.operationId}`} className="px-1 rounded-sm bg-red-500/20 font-semibold">
                            blocking: cannot run faithfully
                          </span>
                        )}
                        {op.losses > 0 && <span className="text-amber-200">{op.losses} loss(es)</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </fieldset>

            <details>
              <summary className="cursor-pointer text-text-secondary">Report entries ({preview.report.entries.length})</summary>
              <ul data-testid="import-api-entries" className="mt-1 max-h-56 overflow-auto font-mono text-[11px] space-y-0.5">
                {preview.report.entries.map((e, i) => (
                  <li key={`${e.code}-${e.pointer}-${i}`} className={e.blocking ? "text-red-300" : "text-text-secondary"}>
                    {e.blocking ? "[blocking] " : ""}
                    {e.status} {e.code} {e.op ?? "<document>"} {e.pointer}
                  </li>
                ))}
              </ul>
            </details>

            {needsAck && (
              <div className="p-2 rounded-sm bg-amber-500/10 border border-amber-400/40 space-y-1">
                <div className="font-semibold text-amber-200">Approximated or unsupported ({preview.acknowledgements.length})</div>
                <ul data-testid="import-api-acknowledgements" className="font-mono text-[11px] text-amber-100 space-y-0.5 max-h-40 overflow-auto">
                  {preview.acknowledgements.map((a, i) => (
                    <li key={`${a.code}-${a.pointer}-${i}`}>
                      {a.status} {a.code} {a.op ?? "<document>"} {a.pointer}
                    </li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 text-amber-100">
                  <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} data-testid="import-api-acknowledge" />I
                  acknowledge these approximations and unsupported features
                </label>
              </div>
            )}

            {blockingSelected.length > 0 && (
              <div role="alert" data-testid="import-api-blocking-selected" className="p-2 rounded-sm bg-red-500/10 border border-red-500/40 text-red-300">
                Deselect {blockingSelected.join(", ")}: these operations cannot run faithfully, so the import cannot be approved.
              </div>
            )}
            {selectionChanged && blockingSelected.length === 0 && (
              <div data-testid="import-api-selection-changed" className="text-text-secondary">
                The selection changed: preview again to see its report before approving.
              </div>
            )}
            {inputsChanged && (
              <div data-testid="import-api-inputs-changed" className="text-text-secondary">
                The spec, app id or base URL changed since this preview: preview again before approving.
              </div>
            )}

            <button
              type="button"
              disabled={!canApprove}
              onClick={() => void approve()}
              data-testid="import-api-approve"
              className="px-3 py-1.5 rounded-sm bg-emerald-700 hover:bg-emerald-600 text-white font-semibold disabled:opacity-50"
            >
              Approve import
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
