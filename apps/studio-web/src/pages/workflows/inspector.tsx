import { TrashIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { LegacyStepTestPanel } from "../../components/RightDock.tsx";
import { INSPECTOR_COPY } from "../../copy/inspector.ts";
import { readinessCopy, subjectOfIssue, subjectOfNeed } from "../../copy/readiness.ts";
import { triggerTagText } from "../../copy/workflows.ts";
import { useCan } from "../../data/permissions.ts";
import { useStudioStore } from "../../store.ts";
import {
  DEFAULT_CATALOG,
  computeStudioValidationIssues,
  formatAuthorBadge,
  getCatalogNodeDefinition,
  getEffectiveNodePorts,
  getPaletteCatalogItems,
  getUpstreamAncestorNodes,
  isTriggerNodeType,
} from "../../types.ts";
import type { AuthorAttribution, CatalogSettingDefinition, StudioSelection, WorkflowDefinition, WorkflowNode } from "../../types.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { CodeBlock } from "../../ui/code-block.tsx";
import { ConflictCard } from "../../ui/conflict-card.tsx";
import { ConfirmDialog } from "../../ui/dialog.tsx";
import { DiffList } from "../../ui/diff-row.tsx";
import { ExpressionField } from "../../ui/expression-field.tsx";
import { Field } from "../../ui/field.tsx";
import { Inspector } from "../../ui/inspector.tsx";
import type { InspectorHandle } from "../../ui/inspector.tsx";
import { Input } from "../../ui/input.tsx";
import { SecretField } from "../../ui/secret-field.tsx";
import type { SecretValue } from "../../ui/secret-field.tsx";
import { Select } from "../../ui/select.tsx";
import { Switch } from "../../ui/switch.tsx";
import { Tag } from "../../ui/tag.tsx";
import { paletteIndex, stepFace, workflowTriggerKind } from "./step-face.ts";
import {
  ancestorFieldMap,
  asText,
  changedKeys,
  conflictRows,
  currentSettingValue,
  displayValue,
  draftName,
  emptyDraft,
  mergedData,
  saveOps,
  settingError,
  stepSecretHandle,
  stepSecretName,
  stepSettingFields,
  stepTakesSecret,
  upstreamSteps,
  validNewSettingKey,
} from "./step-settings.ts";
import type { SettingField, StepDraft } from "./step-settings.ts";

// Story 9.3 (EXPERIENCE.md Workflows, Inspector, State Patterns; component-specs 3, 11; the epic's decision that the
// src/ui Inspector and ExpressionField replace RightDock on the canvas): the Workflows page's inspector. A selected step
// opens Settings | Test; with the workflow selected (no step), its details show.
//
// Settings: plain labels, data from earlier steps as pills (with the raw toggle), the table, the step's secret, a new
// setting, the outputs, what needs a fix and, while comparing, what changed. Edits stay pending (the footer counts them,
// with Discard and Save) until Save sends one revision with the base revision the edits started on. A save that
// collides with someone else's change to the step (the server's 409, or their revision arriving first) shows the
// conflict card: Keep mine, or Use latest. Closing, or selecting something else, with pending edits asks "Discard
// changes?". Test holds the legacy test, pin and replay panel until story 9.7.
//
// Read-only: a viewer (AD-13), a replayed run and a comparison disable every field with the reason.

const NONE = "__none__";
const NAME_KEY = "__label__";

/** The step card the inspector returns focus to when it closes (the canvas draws it). */
function stepCardRef(nodeId: string): RefObject<HTMLElement | null> {
  return {
    get current() {
      return document.querySelector<HTMLElement>(`[data-testid="canvas-node-${CSS.escape(nodeId)}"]`);
    },
  } as RefObject<HTMLElement | null>;
}

function authorWord(author: AuthorAttribution, me: string | undefined): string {
  if (author.type === "agent") return formatAuthorBadge(author).displayName.replace(/^agent:/, "");
  return author.id === me ? INSPECTOR_COPY.conflict.you : INSPECTOR_COPY.conflict.someone;
}

function Section({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section data-testid={testId} aria-label={title} className="flex min-w-0 flex-col gap-3 border-t border-border-1 pt-4 first:border-t-0 first:pt-0">
      <h3 className="type-caption text-text-muted">{title}</h3>
      {children}
    </section>
  );
}

interface StepInspectorProps {
  workflow: WorkflowDefinition;
  node: WorkflowNode;
  draft: StepDraft | null;
  onDraftChange: (update: (draft: StepDraft) => StepDraft) => void;
  onDiscard: () => void;
  onClose: () => void;
  readOnlyReason: string | null;
  handleRef: RefObject<InspectorHandle | null>;
  /** Settings or Test: kept as the selection moves between steps. */
  tab: string;
  onTabChange: (tab: string) => void;
}

function StepInspector({ workflow, node, draft, onDraftChange, onDiscard, onClose, readOnlyReason, handleRef, tab, onTabChange: setTab }: StepInspectorProps) {
  const projectState = useStudioStore((s) => s.projectState);
  const catalog = useStudioStore((s) => s.catalog);
  const readiness = useStudioStore((s) => s.readiness);
  const secrets = useStudioStore((s) => s.secrets);
  const user = useStudioStore((s) => s.user);
  const commitOps = useStudioStore((s) => s.commitOps);
  const upsertSecret = useStudioStore((s) => s.upsertSecret);
  const selectItem = useStudioStore((s) => s.selectItem);
  const pendingConflict = useStudioStore((s) => s.pendingConflict);
  const resolvePendingConflict = useStudioStore((s) => s.resolvePendingConflict);
  const highlighted = useStudioStore((s) => s.highlightedInspectorField);
  const canvasVisualDiff = useStudioStore((s) => s.canvasVisualDiff);
  const secretGate = useCan("manage_secrets");
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [newKey, setNewKey] = useState("");

  const entities = projectState?.entities ?? [];
  const integrations = projectState?.integrations;
  const def = useMemo(() => getCatalogNodeDefinition(node.type, catalog, integrations), [node.type, catalog, integrations]);
  const enabledBricks = useMemo(() => (projectState?.bricks ?? []).map((b) => b.id), [projectState?.bricks]);
  const palette = useMemo(
    () => paletteIndex(getPaletteCatalogItems(catalog ?? DEFAULT_CATALOG, enabledBricks, integrations)),
    [catalog, enabledBricks, integrations],
  );
  const ancestors = useMemo(
    () => getUpstreamAncestorNodes(workflow, node.id, catalog, entities, integrations),
    [workflow, node.id, catalog, entities, integrations],
  );
  const upstream = useMemo(
    () =>
      upstreamSteps(ancestors, (n) => {
        const role = getCatalogNodeDefinition(n.type, catalog, integrations).role;
        return stepFace(n, role, { inputs: [], outputs: [] }, palette.get(n.type)).icon;
      }),
    [ancestors, catalog, integrations, palette],
  );
  const ancestorFields = useMemo(() => ancestorFieldMap(ancestors), [ancestors]);

  // The data as it would be after Save: new settings and the table show at once.
  const preview = useMemo(() => ({ ...node, data: draft ? mergedData(draft, node, {}) : node.data }), [node, draft]);
  const fields = useMemo(() => stepSettingFields(node.type, def.config, preview.data), [node.type, def.config, preview.data]);
  const defs = useMemo(() => Object.fromEntries(fields.map((f) => [f.key, f.def])) as Record<string, CatalogSettingDefinition>, [fields]);
  const ports = useMemo(() => getEffectiveNodePorts(preview, catalog, entities, integrations), [preview, catalog, entities, integrations]);
  const face = stepFace(node, def.role, ports, palette.get(node.type));

  const boundSecret =
    projectState?.secretRefs.find((sr) => (sr.targetKind === "connection" || (sr.targetKind as string) === "node") && sr.targetId === node.id)?.ref ?? "";
  const changed = draft ? changedKeys(draft, node, defs, boundSecret) : [];
  const value = (field: SettingField) => (draft && field.key in draft.data ? draft.data[field.key] : currentSettingValue(field, node.data));
  const errors = fields
    .map((f) => ({ key: f.key, error: settingError(f.def, value(f), ancestorFields) }))
    .filter((e): e is { key: string; error: string } => Boolean(e.error));
  const conflict = pendingConflict && pendingConflict.targetKind === "node" && pendingConflict.targetId === node.id ? pendingConflict : null;
  const name = draftName(draft, node);
  const editable = !readOnlyReason;

  const setData = (key: string, next: unknown) => onDraftChange((d) => ({ ...d, data: { ...d.data, [key]: next } }));

  // A Fix-it jump (the issues drawer, a failed test) opens Settings and puts focus on the field it names.
  useEffect(() => {
    if (!highlighted) return;
    setTab("settings");
    const timer = setTimeout(() => {
      const wrapper = document.querySelector<HTMLElement>(`[data-testid="inspector-highlighted-field"]`);
      wrapper?.scrollIntoView?.({ block: "nearest" });
      wrapper?.querySelector<HTMLElement>("[data-slot=expression-editor], input, button")?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [highlighted, node.id]);

  const save = async () => {
    if (!draft || !editable || saving || conflict) return;
    setSaving(true);
    try {
      // A new secret is sealed first (the vault, not the blueprint); its binding rides in the same revision as the step.
      if (draft.secret?.kind === "new" && draft.secret.value.trim()) {
        const sealed = await upsertSecret({
          ref: stepSecretHandle(node.id),
          kind: node.type === "core.webhook" ? "webhook_secret" : "api_key",
          label: `${name} secret`,
          appOrBrick: node.type,
          value: draft.secret.value.trim(),
        });
        if (!sealed.ok) return;
        onDraftChange((d) => ({ ...d, secret: { kind: "saved", handle: stepSecretHandle(node.id) } }));
      }
      const ops = saveOps(draft, node, defs, boundSecret, Date.now());
      const res = await commitOps(ops, INSPECTOR_COPY.saveSummary(name), { baseRevision: draft.baseRevision });
      if (res.ok) {
        // The live update of this save can arrive before its response, while the edits are still pending; it is not a
        // conflict.
        const echo = useStudioStore.getState().pendingConflict;
        if (echo?.targetId === node.id && echo.conflictingRevision === res.revision) useStudioStore.setState({ pendingConflict: null });
        onDiscard();
      }
    } finally {
      setSaving(false);
    }
  };

  const resolve = async (choice: "mine" | "ai") => {
    setResolving(true);
    try {
      const res = await resolvePendingConflict(choice);
      if (res.ok) onDiscard();
    } finally {
      setResolving(false);
    }
  };

  const deleteStep = async () => {
    onDiscard();
    const res = await commitOps(
      [{ opId: `remove-node-${node.id}-${Date.now()}`, type: "remove_node", workflowId: workflow.id, nodeId: node.id }],
      `Remove step ${name}`,
    );
    if (res.ok) selectItem({ kind: "workflow", id: workflow.id });
  };

  // What needs a fix on this step: readiness needs and Studio's own checks, in plain copy.
  const issues = [
    ...readiness.needs
      .filter((n) => n.path === `workflows.${workflow.id}.nodes.${node.id}` || n.message.includes(node.id))
      .map((n) => ({ code: n.code, message: n.message, copy: readinessCopy(n.code, subjectOfNeed(n, projectState)) })),
    ...computeStudioValidationIssues(projectState, catalog, secrets, readiness)
      .filter((iss) => iss.nodeId === node.id)
      .map((iss) => ({ code: iss.code, message: iss.message, copy: readinessCopy(iss.code, subjectOfIssue(iss, projectState)) })),
  ];

  const compared = canvasVisualDiff?.diff.workflows.updated.find((u) => u.id === workflow.id)?.nodesUpdated.find((nu) => nu.id === node.id);
  const incoming = workflow.edges.filter((e) => e.target === node.id);
  const outgoing = workflow.edges.filter((e) => e.source === node.id);
  const stepName = (id: string) => {
    const other = workflow.nodes.find((n) => n.id === id);
    return other?.label?.trim() || id;
  };
  const columns = ports.outputs.filter((p) => p.id.startsWith("col-"));
  // Fields the step reads: a bound table's columns and a template's {{placeholders}}.
  const reads = ports.inputs.filter((p) => p.id.startsWith("col-") || p.id.startsWith("ph-"));
  const secretValue: SecretValue | undefined = draft?.secret ?? (boundSecret ? { kind: "saved", handle: boundSecret } : undefined);
  const secretReason = readOnlyReason ?? (secretGate.allowed ? undefined : (secretGate.reason ?? undefined));
  const saveReason = conflict ? INSPECTOR_COPY.saveWhileConflict : errors.length > 0 ? INSPECTOR_COPY.saveBlocked(errors.length) : undefined;
  const config = draft ? mergedData(draft, node, defs) : node.data;

  const settingControl = (field: SettingField) => {
    const current = value(field);
    const error = errors.find((e) => e.key === field.key)?.error;
    const isHighlighted = highlighted === field.key;
    const wrap = (control: ReactNode) => (
      <div
        key={field.key}
        data-setting={field.key}
        data-testid={isHighlighted ? "inspector-highlighted-field" : `step-setting-${field.key}`}
        data-field-key={isHighlighted ? field.key : undefined}
        data-highlighted={isHighlighted || undefined}
        className={isHighlighted ? "rounded ring-1 ring-border-3 ring-offset-4 ring-offset-surface-1" : undefined}
      >
        {control}
      </div>
    );
    if (field.kind === "toggle") {
      return wrap(
        <Switch
          label={field.label}
          description={field.helper}
          checked={current === true}
          onCheckedChange={(next) => setData(field.key, next)}
          {...(readOnlyReason ? { disabledReason: readOnlyReason } : {})}
        />,
      );
    }
    if (field.kind === "choice") {
      return wrap(
        <Field label={field.label} helper={field.helper} error={error} disabledReason={readOnlyReason ?? undefined}>
          <Select options={field.options ?? []} value={asText(current)} onValueChange={(next) => next !== null && setData(field.key, next)} />
        </Field>,
      );
    }
    return wrap(
      <Field label={field.label} helper={field.helper} error={error} disabledReason={readOnlyReason ?? undefined}>
        <ExpressionField upstream={upstream} value={asText(current)} onValueChange={(next) => setData(field.key, next)} />
      </Field>,
    );
  };

  return (
    <Inspector
      key={node.id}
      handleRef={handleRef}
      focusOnOpen={false}
      type={INSPECTOR_COPY.stepType(face.kind)}
      name={name}
      status={issues.length > 0 ? { status: "warn", word: INSPECTOR_COPY.sections.issues } : undefined}
      actions={editable ? [{ label: INSPECTOR_COPY.deleteStep, icon: TrashIcon, danger: true, onSelect: () => void deleteStep() }] : undefined}
      tabs={{
        items: [
          { value: "settings", label: INSPECTOR_COPY.tabs.settings },
          { value: "test", label: INSPECTOR_COPY.tabs.test },
        ],
        value: tab,
        onValueChange: setTab,
      }}
      unsavedCount={editable ? changed.length : 0}
      saving={saving}
      saveDisabledReason={saveReason}
      onSave={() => void save()}
      onDiscard={onDiscard}
      showDiscard
      onClose={onClose}
      returnFocusRef={stepCardRef(node.id)}
    >
      <div data-testid="step-inspector" data-step={node.id} className="flex min-w-0 flex-col gap-5">
        {conflict ? (
          <ConflictCard
            title={INSPECTOR_COPY.conflict.title(authorWord(conflict.conflictingAuthor, user?.id))}
            body={INSPECTOR_COPY.conflict.body}
            rows={conflictRows(node.type, { data: conflict.mineData, label: conflict.mineLabel }, { data: conflict.aiData, label: conflict.aiLabel })}
            labels={{
              setting: INSPECTOR_COPY.conflict.setting,
              mine: INSPECTOR_COPY.conflict.mine,
              latest: INSPECTOR_COPY.conflict.latest,
              empty: INSPECTOR_COPY.conflict.empty,
            }}
            keepMineLabel={INSPECTOR_COPY.conflict.keepMine}
            useLatestLabel={INSPECTOR_COPY.conflict.useLatest}
            onKeepMine={() => void resolve("mine")}
            onUseLatest={() => void resolve("ai")}
            busy={resolving}
            {...(readOnlyReason ? { disabledReason: readOnlyReason } : {})}
          />
        ) : null}
        {tab === "test" ? (
          <LegacyStepTestPanel
            nodeId={node.id}
            workflow={workflow}
            config={config}
            onFocusField={(key) => {
              useStudioStore.getState().setHighlightedInspectorField(key);
              setTab("settings");
            }}
          />
        ) : (
          <>
            <Section title={INSPECTOR_COPY.sections.step}>
              <div data-setting={NAME_KEY}>
                <Field label={INSPECTOR_COPY.name} disabledReason={readOnlyReason ?? undefined}>
                  <Input value={draft?.label ?? node.label ?? node.id} onChange={(event) => onDraftChange((d) => ({ ...d, label: event.target.value }))} />
                </Field>
              </div>
            </Section>

            <Section title={INSPECTOR_COPY.sections.settings} testId="step-settings">
              {fields.length === 0 ? <p className="type-body text-text-secondary">{INSPECTOR_COPY.noSettings}</p> : fields.map(settingControl)}
              {editable ? (
                <div className="flex min-w-0 items-end gap-2">
                  <Field label={INSPECTOR_COPY.addSetting} helper={INSPECTOR_COPY.addSettingHelper} className="min-w-0 flex-1">
                    <Input
                      mono
                      value={newKey}
                      onChange={(event) => setNewKey(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          validNewSettingKey(
                            newKey.trim(),
                            fields.map((f) => f.key),
                          )
                        ) {
                          event.preventDefault();
                          setData(newKey.trim(), "");
                          setNewKey("");
                        }
                      }}
                    />
                  </Field>
                  <Button
                    className="mb-6"
                    disabled={
                      !validNewSettingKey(
                        newKey.trim(),
                        fields.map((f) => f.key),
                      )
                    }
                    disabledReason={INSPECTOR_COPY.errors.settingName}
                    onClick={() => {
                      setData(newKey.trim(), "");
                      setNewKey("");
                    }}
                  >
                    {INSPECTOR_COPY.addSettingAction}
                  </Button>
                </div>
              ) : null}
            </Section>

            {entities.length > 0 || typeof node.data?.entity === "string" ? (
              <Section title={INSPECTOR_COPY.table}>
                <div data-setting="entity">
                  <Field label={INSPECTOR_COPY.table} helper={INSPECTOR_COPY.tableHelper} disabledReason={readOnlyReason ?? undefined}>
                    <Select
                      options={[{ value: NONE, label: INSPECTOR_COPY.tableNone }, ...entities.map((e) => ({ value: e.name, label: e.name }))]}
                      value={typeof preview.data?.entity === "string" && preview.data.entity ? preview.data.entity : NONE}
                      onValueChange={(next) => {
                        const table = next === null || next === NONE ? null : next;
                        onDraftChange((d) => {
                          const data: Record<string, unknown> = { ...d.data, entity: table };
                          // A brick event bound to a table listens for its new records (as the legacy inspector did).
                          if (table && node.type === "core.brick_event" && (!node.data?.event || node.data.event === "brick.updated"))
                            data.event = `${table}.record_created`;
                          return { ...d, data };
                        });
                      }}
                    />
                  </Field>
                </div>
              </Section>
            ) : null}

            {stepTakesSecret(node.type) ? (
              <Section title={INSPECTOR_COPY.sections.secret} testId="inspector-node-secret-binding">
                <SecretField
                  label={INSPECTOR_COPY.secret(stepSecretName(node.type))}
                  handles={secrets.map((s) => s.ref)}
                  value={secretValue}
                  onValueChange={(next) =>
                    onDraftChange((d) => ({
                      ...d,
                      secret: next.kind === "new" ? { kind: "new", value: next.value } : { kind: "saved", handle: next.handle ?? "" },
                    }))
                  }
                  helper={
                    boundSecret ? (
                      <>
                        {INSPECTOR_COPY.secretBound}
                        <span data-testid="inspector-node-bound-secret-ref" className="type-mono">
                          {boundSecret}
                        </span>
                      </>
                    ) : (
                      INSPECTOR_COPY.secretHelper
                    )
                  }
                  {...(secretReason ? { disabledReason: secretReason } : {})}
                />
              </Section>
            ) : null}

            <Section title={INSPECTOR_COPY.sections.outputs}>
              <p className="type-caption text-text-secondary">{INSPECTOR_COPY.outputsHelper}</p>
              <ul className="flex flex-wrap gap-1.5">
                {face.outputs.map((out) => (
                  <li key={out.id} data-testid={`step-output-${out.id}`}>
                    <Tag status="neutral">{out.label ?? out.id}</Tag>
                  </li>
                ))}
                {columns.map((p) => (
                  <li key={p.id} data-testid={`dynamic-port-out-${p.id}`}>
                    <Tag status="info">{p.id.replace(/^col-/, "")}</Tag>
                  </li>
                ))}
              </ul>
              {reads.length > 0 ? (
                <>
                  <p className="type-caption text-text-secondary">{INSPECTOR_COPY.readsHelper}</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {reads.map((p) => (
                      <li key={p.id} data-testid={`dynamic-port-in-${p.id}`}>
                        <Tag status="neutral">{p.id.replace(/^(col|ph)-/, "")}</Tag>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Section>

            {issues.length > 0 ? (
              <Section title={INSPECTOR_COPY.sections.issues} testId="inspector-node-issues">
                {issues.map((iss, i) => (
                  <Callout key={`${iss.code}:${i}`} variant="warn" title={iss.copy.sentence} details={`${iss.code}: ${iss.message}`}>
                    {iss.copy.fix}
                  </Callout>
                ))}
              </Section>
            ) : null}

            {compared && canvasVisualDiff ? (
              <Section title={INSPECTOR_COPY.sections.compare} testId="inspector-node-side-by-side-diff">
                <DiffList
                  label={INSPECTOR_COPY.sections.compare}
                  changes={[
                    ...(compared.before.label !== compared.after.label
                      ? [
                          {
                            id: NAME_KEY,
                            kind: "changed" as const,
                            object: { type: INSPECTOR_COPY.sections.step, name },
                            type: INSPECTOR_COPY.name,
                            name: INSPECTOR_COPY.name,
                            before: compared.before.label ?? "",
                            after: compared.after.label ?? "",
                          },
                        ]
                      : []),
                    ...[...new Set([...Object.keys(compared.before.data ?? {}), ...Object.keys(compared.after.data ?? {})])].map((key) => {
                      const before = displayValue((compared.before.data as Record<string, unknown> | undefined)?.[key]);
                      const after = displayValue((compared.after.data as Record<string, unknown> | undefined)?.[key]);
                      const kind = before === undefined ? ("added" as const) : after === undefined ? ("removed" as const) : ("changed" as const);
                      return {
                        id: key,
                        kind,
                        object: { type: INSPECTOR_COPY.sections.step, name },
                        type: INSPECTOR_COPY.sections.settings,
                        name: fields.find((f) => f.key === key)?.label ?? key,
                        ...(before !== undefined ? { before } : {}),
                        ...(after !== undefined ? { after } : {}),
                      };
                    }),
                  ]}
                />
              </Section>
            ) : null}

            <Section title={INSPECTOR_COPY.sections.about}>
              <dl className="grid grid-cols-3 gap-x-3 gap-y-2 type-body">
                <dt className="text-text-secondary">{INSPECTOR_COPY.id}</dt>
                <dd data-testid="inspector-node-id" className="col-span-2 min-w-0 truncate type-mono text-text-primary">
                  {node.id}
                </dd>
                <dt className="text-text-secondary">{INSPECTOR_COPY.type}</dt>
                <dd data-testid="inspector-node-type" className="col-span-2 min-w-0 truncate type-mono text-text-primary">
                  {node.type}
                </dd>
                <dt className="text-text-secondary">{INSPECTOR_COPY.connectedFrom}</dt>
                <dd data-testid="inspector-node-incoming" className="col-span-2 min-w-0 text-text-primary">
                  {incoming.length === 0 ? INSPECTOR_COPY.none : incoming.map((e) => stepName(e.source)).join(", ")}
                </dd>
                <dt className="text-text-secondary">{INSPECTOR_COPY.connectsTo}</dt>
                <dd data-testid="inspector-node-outgoing" className="col-span-2 min-w-0 text-text-primary">
                  {outgoing.length === 0 ? INSPECTOR_COPY.none : outgoing.map((e) => stepName(e.target)).join(", ")}
                </dd>
              </dl>
              <CodeBlock label={INSPECTOR_COPY.asJson} code={JSON.stringify(node.data ?? {}, null, 2)} />
            </Section>
          </>
        )}
      </div>
    </Inspector>
  );
}

function WorkflowDetails({ workflow, onClose }: { workflow: WorkflowDefinition; onClose: () => void }) {
  const catalog = useStudioStore((s) => s.catalog);
  const integrations = useStudioStore((s) => s.projectState?.integrations);
  const kind = workflowTriggerKind(workflow, (type) => isTriggerNodeType(type, catalog, integrations));
  const w = INSPECTOR_COPY.workflow;
  return (
    <Inspector type={INSPECTOR_COPY.workflowType} name={workflow.name} onClose={onClose} focusOnOpen={false}>
      <div data-testid="inspector-workflow-detail" className="flex min-w-0 flex-col gap-5">
        <dl className="grid grid-cols-3 gap-x-3 gap-y-2 type-body">
          <dt className="text-text-secondary">{w.trigger}</dt>
          <dd className="col-span-2 text-text-primary">{triggerTagText(kind)}</dd>
          <dt className="text-text-secondary">{w.steps}</dt>
          <dd className="col-span-2 text-text-primary tabular-nums">
            {workflow.nodes.length === 0 ? w.noSteps : w.count(workflow.nodes.length, "step", "steps")}
          </dd>
          <dt className="text-text-secondary">{w.connections}</dt>
          <dd className="col-span-2 text-text-primary tabular-nums">{w.count(workflow.edges.length, "connection", "connections")}</dd>
          <dt className="text-text-secondary">{INSPECTOR_COPY.id}</dt>
          <dd className="col-span-2 min-w-0 truncate type-mono text-text-primary">{workflow.id}</dd>
        </dl>
      </div>
    </Inspector>
  );
}

/**
 * The Workflows page's inspector for the workflow on the canvas: the panel (or nothing, when nothing of this workflow
 * is selected) and the "Discard changes?" question asked when the selection moves away from a step with pending edits.
 */
export function useWorkflowInspector(workflow: WorkflowDefinition | null): { inspector: ReactNode; guard: ReactNode } {
  const selection = useStudioStore((s) => s.selection);
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const dirtyTarget = useStudioStore((s) => s.dirtyTarget);
  const setDirtyTarget = useStudioStore((s) => s.setDirtyTarget);
  const selectItem = useStudioStore((s) => s.selectItem);
  const catalog = useStudioStore((s) => s.catalog);
  const integrations = useStudioStore((s) => s.projectState?.integrations);
  const secretRefs = useStudioStore((s) => s.projectState?.secretRefs);
  const replaying = useStudioStore((s) => Boolean(s.activeReplayRun));
  const comparing = useStudioStore((s) => Boolean(s.canvasVisualDiff));
  const edit = useCan("edit_blueprint");
  const [draft, setDraft] = useState<StepDraft | null>(null);
  const [leavingTo, setLeavingTo] = useState<StudioSelection | null>(null);
  const [tab, setTab] = useState(replaying ? "test" : "settings");
  // A replayed run opens on Test, where the run's step panel is.
  useEffect(() => {
    if (replaying) setTab("test");
  }, [replaying]);
  const handleRef = useRef<InspectorHandle | null>(null);

  const readOnlyReason = !edit.allowed ? (edit.reason ?? "") : replaying ? INSPECTOR_COPY.readOnly.replay : comparing ? INSPECTOR_COPY.readOnly.compare : null;
  const node = selection?.kind === "node" && workflow ? (workflow.nodes.find((n) => n.id === selection.id) ?? null) : null;
  const draftNode = draft && workflow ? (workflow.nodes.find((n) => n.id === draft.nodeId) ?? null) : null;

  const pending = useCallback(
    (d: StepDraft | null, n: WorkflowNode | null): number => {
      if (!d || !n) return 0;
      const def = getCatalogNodeDefinition(n.type, catalog, integrations);
      const defs = Object.fromEntries(stepSettingFields(n.type, def.config, mergedData(d, n, {})).map((f) => [f.key, f.def]));
      const bound = secretRefs?.find((sr) => (sr.targetKind === "connection" || (sr.targetKind as string) === "node") && sr.targetId === n.id)?.ref ?? "";
      return changedKeys(d, n, defs, bound).length;
    },
    [catalog, integrations, secretRefs],
  );
  const pendingCount = pending(draft, draftNode);

  // The store's dirty target mirrors the pending edits, so a revision that touches this step while they are pending
  // (or a 409 on Save) becomes the conflict card. No pending edits: no dirty target.
  useEffect(() => {
    if (draft && draftNode && pendingCount > 0) {
      const def = getCatalogNodeDefinition(draftNode.type, catalog, integrations);
      const defs = Object.fromEntries(stepSettingFields(draftNode.type, def.config, mergedData(draft, draftNode, {})).map((f) => [f.key, f.def]));
      setDirtyTarget({
        kind: "node",
        id: draftNode.id,
        workflowId: draft.workflowId,
        draftData: mergedData(draft, draftNode, defs),
        ...(draft.label !== undefined && draft.label.trim() !== (draftNode.label ?? draftNode.id) ? { draftLabel: draftName(draft, draftNode) } : {}),
        baseRevision: draft.baseRevision,
      });
    } else if (dirtyTarget?.kind === "node" && dirtyTarget.id === draft?.nodeId) {
      setDirtyTarget(null);
    }
    // dirtyTarget is written here, so it is not a dependency.
  }, [draft, draftNode, pendingCount, catalog, integrations, setDirtyTarget]);

  // Leaving a step with pending edits (a card click, the keyboard, a link) asks first: the selection goes back to the
  // step and "Discard changes?" opens; Discard changes goes on to where the user was heading.
  useEffect(() => {
    if (!draft) return;
    const stillOnIt = selection?.kind === "node" && selection.id === draft.nodeId;
    if (stillOnIt) return;
    if (pendingCount === 0 || !draftNode) {
      setDraft(null);
      return;
    }
    setLeavingTo(selection ?? { kind: "workflow", id: draft.workflowId });
    selectItem({ kind: "node", id: draft.nodeId, workflowId: draft.workflowId }, undefined, { replace: true });
    // Runs on a change of selection only.
  }, [selection]);

  const discard = useCallback(() => {
    setDraft(null);
    if (dirtyTarget?.kind === "node") setDirtyTarget(null);
  }, [dirtyTarget, setDirtyTarget]);

  const onDraftChange = useCallback(
    (update: (d: StepDraft) => StepDraft) => {
      if (!node || !workflow) return;
      setDraft((prev) => update(prev && prev.nodeId === node.id ? prev : emptyDraft(node, workflow.id, currentRevision)));
    },
    [node, workflow, currentRevision],
  );

  const close = useCallback(() => selectItem(null), [selectItem]);

  let inspector: ReactNode = null;
  if (workflow && node) {
    inspector = (
      <StepInspector
        key={node.id}
        workflow={workflow}
        node={node}
        draft={draft && draft.nodeId === node.id ? draft : null}
        onDraftChange={onDraftChange}
        onDiscard={discard}
        onClose={close}
        readOnlyReason={readOnlyReason}
        handleRef={handleRef}
        tab={tab}
        onTabChange={setTab}
      />
    );
  } else if (workflow && selection?.kind === "workflow" && selection.id === workflow.id) {
    inspector = <WorkflowDetails workflow={workflow} onClose={close} />;
  }

  const leaveName = draft && draftNode ? draftName(draft, draftNode) : "";
  const guard = (
    <ConfirmDialog
      open={leavingTo !== null}
      onOpenChange={(open) => {
        if (!open) setLeavingTo(null);
      }}
      title={INSPECTOR_COPY.leave.title}
      consequence={INSPECTOR_COPY.leave.consequence(pendingCount, leaveName)}
      confirmLabel={INSPECTOR_COPY.leave.confirm}
      cancelLabel={INSPECTOR_COPY.leave.cancel}
      tone="danger"
      objectName={leaveName}
      onConfirm={() => {
        const to = leavingTo;
        setLeavingTo(null);
        discard();
        if (to) selectItem(to);
      }}
    />
  );

  return { inspector, guard };
}
