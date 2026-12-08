import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react";
import { isValidSecretRefHandle } from "@tangebricks/blueprint";
import { useEffect, useMemo, useState } from "react";
import { useCan } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import { formatEntityDdl, formatMaturityBadge, hasSchedulingOrQueueTriggers, validateBrickSettingValue, brickSecretNames } from "../types.ts";
import { SameObjectConflictCard } from "./HistoryAndLedgerView.tsx";
import { plainMaturityReason } from "./tier-blockers.ts";

function BrickInspectorDetail({ brickId }: { brickId: string }) {
  const catalog = useStudioStore((s) => s.catalog);
  const projectState = useStudioStore((s) => s.projectState);
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const secrets = useStudioStore((s) => s.secrets);
  const isMutating = useStudioStore((s) => s.isMutating);
  const highlightedInspectorField = useStudioStore((s) => s.highlightedInspectorField);
  const setDirtyTarget = useStudioStore((s) => s.setDirtyTarget);
  const commitOps = useStudioStore((s) => s.commitOps);
  const upsertSecret = useStudioStore((s) => s.upsertSecret);

  // AD-13: changing a brick follows the role helper.
  const editGate = useCan("edit_blueprint");
  const isViewer = !editGate.allowed;

  const manifest = catalog[brickId];
  const enabledEntry = projectState?.bricks.find((b) => b.id === brickId);
  const configJson = JSON.stringify(enabledEntry?.config ?? {});
  const secretRefsJson = JSON.stringify((projectState?.secretRefs ?? []).filter((r) => r.targetKind === "brick" && r.targetId === brickId));

  const [draftSettings, setDraftSettings] = useState<Record<string, unknown>>({});
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [inlineSecretOpen, setInlineSecretOpen] = useState<Record<string, boolean>>({});
  const [inlineSecretHandles, setInlineSecretHandles] = useState<Record<string, string>>({});
  const [inlineSecretValues, setInlineSecretValues] = useState<Record<string, string>>({});
  const [saveSuccess, setSaveSuccess] = useState(false);

  useEffect(() => {
    if (!manifest) return;
    const nextSettings: Record<string, unknown> = {};
    for (const [key, def] of Object.entries(manifest.settings ?? {})) {
      nextSettings[key] = enabledEntry?.config?.[key] ?? def.default;
    }
    setDraftSettings(nextSettings);
    setSaveSuccess(false);
  }, [brickId, configJson, manifest]);

  useEffect(() => {
    if (!manifest) return;
    const nextSecrets: Record<string, string> = {};
    for (const secretName of brickSecretNames(manifest)) {
      const bound = projectState?.secretRefs.find((r) => r.targetKind === "brick" && r.targetId === brickId && r.secretName === secretName);
      nextSecrets[secretName] = bound?.ref ?? "";
    }
    setSecretInputs(nextSecrets);
  }, [brickId, secretRefsJson, manifest, projectState?.secretRefs]);

  if (!manifest) {
    return (
      <div className="text-xs text-text-muted">
        Unknown brick <span className="font-mono">{brickId}</span>
      </div>
    );
  }

  const maturity = formatMaturityBadge(manifest.ui?.maturity ?? "production");
  const needsScheduling = hasSchedulingOrQueueTriggers(manifest, enabledEntry?.config ?? {});
  const settingsEntries = Object.entries(manifest.settings ?? {});
  const secretsList = brickSecretNames(manifest);

  const validationResults = useMemo(() => {
    const map: Record<string, { ok: boolean; value?: unknown; error?: string }> = {};
    for (const [key, def] of settingsEntries) {
      const rawVal = key in draftSettings ? draftSettings[key] : (enabledEntry?.config?.[key] ?? def.default);
      map[key] = validateBrickSettingValue(key, rawVal, def);
    }
    return map;
  }, [settingsEntries, draftSettings, enabledEntry?.config]);

  const hasValidationErrors = Object.values(validationResults).some((r) => !r.ok);

  const handleSaveSettings = async () => {
    if (!enabledEntry || isViewer || isMutating || hasValidationErrors) return;
    const validatedConfig: Record<string, unknown> = {};
    for (const [key, def] of settingsEntries) {
      const res = validationResults[key];
      if (!res || !res.ok) return;
      // An empty string for a setting whose default is empty means "not set": leave it out, as MCP does, so the
      // blueprint (and its semantic hash) is the same whichever surface configured the brick.
      if (res.value === "" && (def.default ?? "") === "") continue;
      validatedConfig[key] = res.value;
    }
    const result = await commitOps(
      [
        {
          opId: `cfg-${brickId}-${Date.now()}`,
          type: "configure_brick",
          brickId,
          config: validatedConfig,
        },
      ],
      `Configure ${brickId} settings`,
    );
    if (result.ok) {
      setSaveSuccess(true);
    }
  };

  const handleBindSecretRef = async (secretName: string, explicitRef?: string) => {
    if (!enabledEntry || isViewer || isMutating) return;
    const ref = (explicitRef ?? secretInputs[secretName] ?? "").trim();
    if (!isValidSecretRefHandle(ref).ok) return;
    await commitOps(
      [
        {
          opId: `sec-${brickId}-${secretName}-${Date.now()}`,
          type: "bind_secret_ref",
          targetKind: "brick",
          targetId: brickId,
          secretName,
          ref,
        },
      ],
      `Bind secret ${secretName} on ${brickId}`,
    );
  };

  const handleInlineCreateSecret = async (secretName: string) => {
    if (!enabledEntry || isViewer || isMutating) return;
    const defaultHandle = `sec_${brickId.replace(/[^a-z0-9]+/g, "_")}_${secretName.toLowerCase()}`;
    const ref = (inlineSecretHandles[secretName] ?? defaultHandle).trim();
    const val = (inlineSecretValues[secretName] ?? "").trim();
    if (!ref.startsWith("sec_") || !isValidSecretRefHandle(ref).ok || !val) return;

    setInlineSecretValues((prev) => ({ ...prev, [secretName]: "" }));
    setInlineSecretOpen((prev) => ({ ...prev, [secretName]: false }));

    const res = await upsertSecret({
      ref,
      kind: "brick_secret",
      label: `${brickId} ${secretName}`,
      appOrBrick: brickId,
      value: val,
      bindTarget: {
        targetKind: "brick",
        targetId: brickId,
        secretName,
      },
    });
    if (res.ok) {
      setSecretInputs((prev) => ({ ...prev, [secretName]: ref }));
    }
  };

  return (
    <div data-testid="inspector-brick-detail" className="space-y-4 text-xs">
      {highlightedInspectorField && (
        <div
          data-testid="inspector-highlighted-field"
          data-field-key={highlightedInspectorField}
          className="p-2 rounded bg-amber-500/15 border border-amber-500/50 text-[11px] text-amber-200 flex items-center justify-between"
        >
          <span>
            ⚑ Focused offending field: <span className="font-mono font-bold text-accent">{highlightedInspectorField}</span>
          </span>
        </div>
      )}
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-text-primary">{manifest.ui?.displayName ?? manifest.id}</h3>
          <span data-testid="inspector-brick-maturity" className="px-2 py-0.5 rounded bg-surface-control border border-border-strong text-[11px] font-semibold">
            {maturity.textWithIcon}
          </span>
        </div>
        <div className="font-mono text-[11px] text-text-muted mt-0.5">{manifest.id}</div>
        {manifest.ui?.summary && <p className="text-text-secondary mt-1.5">{manifest.ui.summary}</p>}
        {manifest.ui?.maturityReason && (
          <div data-testid="inspector-brick-maturity-reason" className="mt-2 p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px]">
            ⚠ {plainMaturityReason(manifest.ui.maturityReason)}
          </div>
        )}
        {needsScheduling && (
          <div data-testid="inspector-brick-scheduling-marker" className="mt-2 p-2 rounded bg-sky-400/10 border border-sky-400/30 text-sky-300 text-[11px]">
            ⏱ Needs scheduling / queues
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Capabilities & Wiring</div>
        <div>
          <span className="text-text-muted">Provides: </span>
          {manifest.provides.length === 0 ? (
            <span className="text-text-muted">None</span>
          ) : (
            <span data-testid="inspector-brick-provides" className="font-mono text-emerald-400">
              {manifest.provides.join(", ")}
            </span>
          )}
        </div>
        <div>
          <span className="text-text-muted">Requires: </span>
          {manifest.requires.length === 0 ? (
            <span className="text-text-muted">None</span>
          ) : (
            <span data-testid="inspector-brick-requires" className="font-mono text-amber-400">
              {manifest.requires.join(", ")}
            </span>
          )}
        </div>
        <div>
          <span className="text-text-muted">Route Prefixes: </span>
          {manifest.routePrefixes.length === 0 ? (
            <span className="text-text-muted">None</span>
          ) : (
            <span data-testid="inspector-brick-routes" className="font-mono text-sky-400">
              {manifest.routePrefixes.map((p) => `/api/${p}`).join(", ")}
            </span>
          )}
        </div>
        <div>
          <span className="text-text-muted">Migrations: </span>
          {manifest.migrations.length === 0 ? (
            <span className="text-text-muted">None</span>
          ) : (
            <span data-testid="inspector-brick-migrations" className="font-mono text-text-secondary">
              {manifest.migrations.join(", ")}
            </span>
          )}
        </div>
        <div>
          <span className="text-text-muted">Required Secrets: </span>
          {secretsList.length === 0 ? (
            <span className="text-text-muted">None</span>
          ) : (
            <span data-testid="inspector-brick-secrets" className="font-mono text-amber-300">
              {secretsList.join(", ")}
            </span>
          )}
        </div>
      </div>

      {/* Secret Reference Bindings (for bricks declaring secrets) */}
      {secretsList.length > 0 && (
        <div data-testid="inspector-brick-secret-refs" className="space-y-2 border-t border-border pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Secret Reference Handles (sec_*)</div>
          {secretsList.map((secretName) => {
            const val = secretInputs[secretName] ?? "";
            const trimmed = val.trim();
            const isInvalid = trimmed.length > 0 && !isValidSecretRefHandle(trimmed).ok;
            const defaultInlineHandle = `sec_${brickId.replace(/[^a-z0-9]+/g, "_")}_${secretName.toLowerCase()}`;
            const inlineHandle = inlineSecretHandles[secretName] ?? defaultInlineHandle;
            const inlineVal = inlineSecretValues[secretName] ?? "";
            const isInlineOpen = Boolean(inlineSecretOpen[secretName]);

            return (
              <div key={secretName} data-testid={`inspector-secret-row-${secretName}`} className="p-2 rounded bg-surface-base border border-border space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-[11px] font-semibold text-amber-300">{secretName}</div>
                  <button
                    type="button"
                    data-testid={`inline-add-secret-button-${secretName}`}
                    disabled={!enabledEntry || isViewer || isMutating}
                    onClick={() =>
                      setInlineSecretOpen((prev) => ({
                        ...prev,
                        [secretName]: !prev[secretName],
                      }))
                    }
                    className="px-2 py-0.5 rounded bg-accent/15 hover:bg-accent/25 border border-accent/40 text-[10px] font-semibold text-accent disabled:opacity-40"
                  >
                    + Add secret inline
                  </button>
                </div>

                {/* Select Existing Secret Dropdown */}
                <div className="space-y-1">
                  <select
                    aria-label={`Select existing secret for ${secretName}`}
                    data-testid={`select-existing-secret-${secretName}`}
                    disabled={!enabledEntry || isViewer || isMutating}
                    value={secrets.some((s) => s.ref === trimmed) ? trimmed : ""}
                    onChange={(e) => {
                      const chosen = e.target.value;
                      if (!chosen) return;
                      setSecretInputs((prev) => ({
                        ...prev,
                        [secretName]: chosen,
                      }));
                      void handleBindSecretRef(secretName, chosen);
                    }}
                    className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-[11px] text-text-primary disabled:opacity-50"
                  >
                    <option value="">Select existing secret from vault…</option>
                    {secrets.map((sec) => (
                      <option key={sec.ref} value={sec.ref}>
                        {sec.ref} ({sec.keyHint}) — {sec.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    placeholder="sec_..."
                    aria-label={`Secret handle for ${secretName}`}
                    data-testid={`secret-ref-input-${secretName}`}
                    disabled={!enabledEntry || isViewer || isMutating}
                    value={val}
                    onChange={(e) =>
                      setSecretInputs((prev) => ({
                        ...prev,
                        [secretName]: e.target.value,
                      }))
                    }
                    className="flex-1 px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-[11px] text-text-primary disabled:opacity-50"
                  />
                  <button
                    type="button"
                    data-testid={`secret-ref-bind-${secretName}`}
                    disabled={!enabledEntry || isViewer || isMutating || trimmed.length === 0 || isInvalid}
                    onClick={() => void handleBindSecretRef(secretName)}
                    className="px-2 py-1 rounded bg-surface-control border border-border-strong text-[11px] font-semibold text-accent hover:bg-accent/20 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Bind
                  </button>
                </div>

                {/* Inline Add Secret Form */}
                {isInlineOpen && (
                  <div data-testid={`inline-add-secret-form-${secretName}`} className="p-2 rounded bg-surface-raised border border-accent/40 space-y-1.5">
                    <div className="text-[10px] font-bold text-accent">Create &amp; Seal Secret Inline (AES-GCM)</div>
                    <input
                      type="text"
                      aria-label={`Inline secret handle for ${secretName}`}
                      data-testid={`inline-secret-handle-${secretName}`}
                      value={inlineHandle}
                      onChange={(e) =>
                        setInlineSecretHandles((prev) => ({
                          ...prev,
                          [secretName]: e.target.value,
                        }))
                      }
                      className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-[11px] text-amber-300"
                    />
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder="Plaintext value (sealed immediately)"
                      aria-label={`Inline secret plaintext value for ${secretName}`}
                      data-testid={`inline-secret-value-${secretName}`}
                      value={inlineVal}
                      onChange={(e) =>
                        setInlineSecretValues((prev) => ({
                          ...prev,
                          [secretName]: e.target.value,
                        }))
                      }
                      className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-[11px] text-text-primary"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setInlineSecretOpen((prev) => ({
                            ...prev,
                            [secretName]: false,
                          }))
                        }
                        className="px-2 py-0.5 rounded bg-surface-control border border-border text-[10px] text-text-secondary"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        data-testid={`inline-secret-submit-${secretName}`}
                        disabled={isMutating || !inlineVal.trim() || !inlineHandle.trim().startsWith("sec_") || !isValidSecretRefHandle(inlineHandle.trim()).ok}
                        onClick={() => void handleInlineCreateSecret(secretName)}
                        className="px-2.5 py-0.5 rounded bg-accent text-slate-950 font-bold text-[10px] disabled:opacity-40"
                      >
                        Seal &amp; Bind
                      </button>
                    </div>
                  </div>
                )}

                {isInvalid && (
                  <div role="alert" data-testid={`secret-ref-error-${secretName}`} className="text-[10px] text-rose-400 font-semibold">
                    Secret reference must be an opaque handle matching sec_* — never raw plaintext.
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Auto-generated Manifest Settings Form */}
      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
            {enabledEntry ? "Settings (Configurable)" : "Settings (Catalog Defaults)"}
          </span>
          <span className="text-[10px] text-text-muted">{enabledEntry ? "Enabled in project" : "Turn on brick to edit"}</span>
        </div>
        {settingsEntries.length === 0 ? (
          <div className="text-text-muted text-[11px]">This brick declares no configurable settings.</div>
        ) : (
          <div data-testid="inspector-brick-settings" className="space-y-2.5">
            {settingsEntries.map(([key, def]) => {
              const currentVal = key in draftSettings ? draftSettings[key] : (enabledEntry?.config?.[key] ?? def.default);
              const uiMeta = manifest.ui?.settings?.[key];
              const label = uiMeta?.label ?? key;
              const helpText = uiMeta?.helpText ?? uiMeta?.help;
              const validation = validationResults[key];

              const constraintText =
                def.type === "integer"
                  ? `integer (${def.min}..${def.max}, default ${def.default})`
                  : def.type === "enum"
                    ? `enum [${def.values.join(" | ")}] (default ${def.default})`
                    : def.type === "boolean"
                      ? `boolean (default ${String(def.default)})`
                      : def.type === "number"
                        ? `number (default ${String(def.default ?? 0)})`
                        : `string (default ${String(def.default ?? "")})`;

              return (
                <div key={key} data-testid={`inspector-setting-${key}`} className="p-2.5 rounded bg-surface-base border border-border space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-mono font-semibold text-text-primary">{key}</div>
                      {uiMeta?.label && uiMeta.label !== key && <div className="text-[10px] text-text-secondary">{uiMeta.label}</div>}
                    </div>
                    <span data-testid={`inspector-setting-value-${key}`} className="font-mono px-1.5 py-0.5 rounded bg-surface-control text-accent font-bold">
                      {String(currentVal)}
                    </span>
                  </div>

                  {helpText && <div className="text-[10px] text-text-secondary">{helpText}</div>}

                  {/* Auto-generated widget per setting type */}
                  {def.type === "integer" && (
                    <div className="space-y-1.5">
                      <input
                        type="number"
                        aria-label={label}
                        data-testid={`setting-input-${key}`}
                        min={def.min}
                        max={def.max}
                        step={1}
                        disabled={!enabledEntry || isViewer || isMutating}
                        value={currentVal === "" ? "" : String(currentVal)}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const nextVal = raw === "" ? "" : Number(raw);
                          setDraftSettings((prev) => {
                            const next = { ...prev, [key]: nextVal };
                            setDirtyTarget({
                              kind: "brick",
                              id: brickId,
                              draftData: next,
                              baseRevision: currentRevision,
                            });
                            return next;
                          });
                          setSaveSuccess(false);
                        }}
                        className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-xs text-text-primary disabled:opacity-50"
                      />
                      <input
                        type="range"
                        aria-label={`${label} slider`}
                        data-testid={`setting-slider-${key}`}
                        min={def.min}
                        max={Math.min(def.max, 100000)}
                        step={1}
                        disabled={!enabledEntry || isViewer || isMutating}
                        value={
                          typeof currentVal === "number" && !Number.isNaN(currentVal)
                            ? Math.min(Math.max(currentVal, def.min), Math.min(def.max, 100000))
                            : def.default
                        }
                        onChange={(e) => {
                          setDraftSettings((prev) => ({
                            ...prev,
                            [key]: Number(e.target.value),
                          }));
                          setSaveSuccess(false);
                        }}
                        className="w-full accent-sky-400 disabled:opacity-50"
                      />
                    </div>
                  )}

                  {def.type === "enum" && (
                    <select
                      aria-label={label}
                      data-testid={`setting-select-${key}`}
                      disabled={!enabledEntry || isViewer || isMutating}
                      value={String(currentVal)}
                      onChange={(e) => {
                        setDraftSettings((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }));
                        setSaveSuccess(false);
                      }}
                      className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-xs text-text-primary disabled:opacity-50"
                    >
                      {def.values.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  )}

                  {def.type === "boolean" && (
                    <div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(currentVal)}
                        aria-label={label}
                        data-testid={`setting-toggle-${key}`}
                        disabled={!enabledEntry || isViewer || isMutating}
                        onClick={() => {
                          setDraftSettings((prev) => ({
                            ...prev,
                            [key]: !currentVal,
                          }));
                          setSaveSuccess(false);
                        }}
                        className={`px-2.5 py-1 rounded font-mono text-[11px] font-semibold border transition disabled:opacity-50 ${
                          currentVal ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300" : "bg-surface-control border-border-strong text-text-muted"
                        }`}
                      >
                        {currentVal ? "Enabled (true)" : "Disabled (false)"}
                      </button>
                    </div>
                  )}

                  {(def.type === "string" || def.type === "number") && (
                    <input
                      type={def.type === "number" ? "number" : "text"}
                      aria-label={label}
                      data-testid={`setting-input-${key}`}
                      disabled={!enabledEntry || isViewer || isMutating}
                      value={currentVal === undefined ? "" : String(currentVal)}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDraftSettings((prev) => ({
                          ...prev,
                          [key]: def.type === "number" ? (raw === "" ? "" : Number(raw)) : raw,
                        }));
                        setSaveSuccess(false);
                      }}
                      className="w-full px-2 py-1 rounded bg-surface-control border border-border-strong font-mono text-xs text-text-primary disabled:opacity-50"
                    />
                  )}

                  <div className="text-[10px] text-text-muted">{constraintText}</div>

                  {validation && !validation.ok && (
                    <div role="alert" data-testid={`setting-error-${key}`} className="text-[11px] text-rose-400 font-semibold">
                      {validation.error}
                    </div>
                  )}
                </div>
              );
            })}

            {enabledEntry && (
              <div className="flex items-center justify-between gap-2 pt-1">
                {saveSuccess ? (
                  <span data-testid="brick-settings-saved-badge" className="text-[11px] text-emerald-400 font-semibold">
                    ✓ Settings saved
                  </span>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  data-testid="brick-settings-save"
                  disabled={!enabledEntry || isViewer || isMutating || hasValidationErrors}
                  onClick={() => void handleSaveSettings()}
                  className="px-3 py-1.5 rounded bg-accent text-slate-950 font-bold text-xs hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {isMutating ? "Saving…" : "Save Settings"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function RightDock() {
  const open = useStudioStore((s) => s.rightDockOpen);
  const selection = useStudioStore((s) => s.selection);
  const projectState = useStudioStore((s) => s.projectState);
  const revisions = useStudioStore((s) => s.revisions);
  const toggleRightDock = useStudioStore((s) => s.toggleRightDock);

  if (!open) {
    return (
      <aside
        aria-label="Right Dock (Collapsed)"
        data-testid="right-dock-collapsed"
        className="w-10 shrink-0 bg-surface-raised border-l border-border flex flex-col items-center py-3 gap-3"
      >
        <button
          type="button"
          onClick={toggleRightDock}
          aria-label="Expand right dock"
          data-testid="right-dock-toggle"
          title="Expand Right Dock"
          className="p-1.5 rounded bg-surface-control text-text-secondary hover:text-text-primary text-xs"
        >
          {/* Story 8.1: a Phosphor caret, not the "◀" glyph the tells check counts as an emoji on every page */}
          <CaretLeftIcon size={14} aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const renderEntityInspector = (entityName: string) => {
    const entity = projectState?.entities.find((e) => e.name === entityName);
    if (!entity) {
      return (
        <div className="text-xs text-text-muted">
          Entity <span className="font-mono">{entityName}</span> not found in blueprint.
        </div>
      );
    }

    const ddl = formatEntityDdl(entity);
    const baseRoute = `/api/entities/${entity.name}`;

    return (
      <div data-testid="inspector-entity-detail" className="space-y-4 text-xs">
        <div>
          <h3 className="text-sm font-bold text-text-primary">Entity: {entity.name}</h3>
          <div className="font-mono text-[11px] text-text-muted mt-0.5">
            Table: ent_{entity.name} · {entity.fields.length} fields · workspace_id isolated
          </div>
        </div>

        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Generated REST CRUD Routes</div>
          <ul data-testid="inspector-entity-routes" className="space-y-1 font-mono text-[11px] text-sky-400">
            <li>GET {baseRoute}</li>
            <li>POST {baseRoute}</li>
            <li>GET {baseRoute}/:id</li>
            <li>PATCH {baseRoute}/:id</li>
            <li>DELETE {baseRoute}/:id</li>
          </ul>
        </div>

        <div className="space-y-1.5 border-t border-border pt-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Deterministic SQLite DDL Preview</div>
          <pre
            data-testid="inspector-entity-ddl"
            className="p-2.5 rounded bg-surface-base border border-border font-mono text-[11px] text-emerald-300 overflow-x-auto whitespace-pre-wrap"
          >
            {ddl}
          </pre>
        </div>
      </div>
    );
  };

  const renderWorkflowOrNodeInspector = () => {
    if (!selection) return null;
    if (selection.kind === "workflow") {
      const wf = projectState?.workflows.find((w) => w.id === selection.id);
      if (!wf) return <div className="text-xs text-text-muted">Workflow not found.</div>;
      return (
        <div data-testid="inspector-workflow-detail" className="space-y-3 text-xs">
          <h3 className="text-sm font-bold text-text-primary">{wf.name}</h3>
          <div className="font-mono text-[11px] text-text-muted">ID: {wf.id}</div>
          <div className="text-text-secondary">
            Nodes: {wf.nodes.length} · Edges: {wf.edges.length}
          </div>
        </div>
      );
    }

    // Story 9.3: a step's inspector is the Workflows page's own (src/pages/workflows/inspector.tsx); the shell does not
    // mount this dock there.

    if (selection.kind === "revision") {
      const rev = revisions.find((r) => String(r.revision) === selection.id);
      if (!rev) return <div className="text-xs text-text-muted">Revision not found.</div>;
      const authorText = rev.author.type === "agent" ? `agent:${rev.author.client ?? rev.author.id}` : `human:${rev.author.id}`;
      return (
        <div data-testid="inspector-revision-detail" className="space-y-3 text-xs">
          <h3 className="text-sm font-bold text-text-primary">Revision #{rev.revision}</h3>
          <div className="font-mono text-[11px] text-text-muted">Author: {authorText}</div>
          <div className="text-text-secondary">{rev.summary ?? "Blueprint revision"}</div>
          <div className="font-mono text-[10px] text-text-muted break-all">Hash: {rev.semanticHash}</div>
        </div>
      );
    }

    return null;
  };

  return (
    <aside aria-label="Right Dock" data-testid="right-dock" className="w-80 shrink-0 bg-surface-raised border-l border-border flex flex-col">
      <div className="h-10 px-3 border-b border-border flex items-center justify-between gap-2">
        {/* Story 8.5: the Inspector is the dock's only panel; the change ledger tab left for Inbox and History */}
        <span className="type-label text-text-primary">Inspector</span>

        <button
          type="button"
          onClick={toggleRightDock}
          aria-label="Collapse right dock"
          data-testid="right-dock-toggle"
          title="Collapse Right Dock"
          className="p-1 rounded bg-surface-control text-text-secondary hover:text-text-primary text-xs"
        >
          <CaretRightIcon size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        <div data-testid="right-dock-inspector-panel" className="space-y-3">
          <SameObjectConflictCard />
          {!selection ? (
            <div data-testid="inspector-empty" className="p-4 rounded bg-surface-base border border-border text-text-muted text-xs text-center">
              Select a brick, entity, workflow, node, or revision to inspect its read-only configuration and schema.
            </div>
          ) : selection.kind === "brick" ? (
            <BrickInspectorDetail brickId={selection.id} />
          ) : selection.kind === "entity" ? (
            renderEntityInspector(selection.id)
          ) : (
            renderWorkflowOrNodeInspector()
          )}
        </div>
      </div>
    </aside>
  );
}
