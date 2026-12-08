import { useEffect, useRef, useState } from "react";
import { IntegrationImportApiError, acceptProjectProposal, proposeIntegrationImport } from "../../api.ts";
import type { IntegrationImportPreview, IntegrationImportRequest, IntegrationImportSource } from "../../api.ts";
import { IMPORT_API_COPY } from "../../copy/bricks.ts";
import { errorCopy } from "../../copy/errors.ts";
import { nextImportPreviewRun, useImportPreview } from "../../data/import-api.ts";
import type { ImportPreviewRun } from "../../data/import-api.ts";
import { useCan } from "../../data/permissions.ts";
import { canvasLock, canvasLockReason, useStudioStore } from "../../store.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Sheet } from "../../ui/sheet.tsx";
import { toast } from "../../ui/toast.tsx";
import { ChooseStep, ReviewStep, SPEC_MAX_BYTES, SourceStep } from "./import-steps.tsx";
import type { ImportSourceInput } from "./import-steps.tsx";

// Story 10.6 (EXPERIENCE.md Bricks; component-specs 12; R6, R13; AD-7, AD-10, AD-13): the import sheet, replacing story
// 6.13's ImportApiDialog. Three steps: 1 the source (a spec URL or file, the app id and an optional base URL), 2 the
// operations (at most 30; the ones that can't run faithfully are flagged and block going on), 3 the review (what the
// spec maps to, the approximations, the acknowledgement) and Import. The preview is server state (src/data/import-api.ts);
// Import makes the same pending proposal the MCP import_api tool makes and accepts it as this session, exactly as the
// dialog did, so what an import produces is unchanged. Every refusal is the copy module's sentence and fix, with the code
// only under Details. It asks can('import_api') again where it opens and shows nothing to a person who may not import.

/** The app id the server accepts (the same pattern as its IMPORT_APP_INVALID check). */
const APP_ID = /^[a-z][a-z0-9-]{1,39}$/;

/** What the sheet shows for a refusal: the sentence, the fix, and the code with the server's words for Details. */
interface ImportProblem {
  sentence: string;
  fix?: string;
  details?: string;
}

/** A refusal's copy (AD-10): the code's sentence and fix; the code and the server's message only under Details. */
function importProblem(error: unknown): ImportProblem {
  const code = error instanceof IntegrationImportApiError ? error.code : "REQUEST_FAILED";
  return codeProblem(code, error instanceof Error ? error.message : null);
}

/**
 * The copy for a code: a refusal's, or a check the sheet makes before asking the server, worded as the server's refusal
 * of the same thing would be. An unknown code gets the generic sentence; the code waits under Details either way.
 */
function codeProblem(code: string | undefined, message: string | null = null): ImportProblem {
  const copy = errorCopy(code);
  const shown = code ?? "REQUEST_FAILED";
  const extra = message && message !== shown ? message : null;
  return { sentence: copy.sentence, ...(copy.fix ? { fix: copy.fix } : {}), details: extra ? `${shown}: ${extra}` : shown };
}

function ImportProblemCallout({ problem }: { problem: ImportProblem }) {
  return (
    <div data-testid="import-api-error" role="alert">
      <Callout variant="danger" title={problem.sentence} {...(problem.details ? { details: problem.details } : {})}>
        {problem.fix}
      </Callout>
    </div>
  );
}

export interface ImportApiSheetProps {
  /** The project to import into; the sheet is open while this is set. */
  project: string | null;
  /** Called when the sheet closes; `imported` is the app id when an import was accepted. */
  onClose: (imported: string | null) => void;
}

export function ImportApiSheet({ project, onClose }: ImportApiSheetProps) {
  const gate = useCan("import_api");
  if (!project || !gate.allowed) return null;
  // A sheet opened for one project never carries its inputs to another.
  return <ImportApiSheetBody key={project} project={project} onClose={onClose} />;
}

type Step = 1 | 2 | 3;

function ImportApiSheetBody({ project, onClose }: { project: string; onClose: (imported: string | null) => void }) {
  const isMutating = useStudioStore((s) => s.isMutating);
  const lock = useStudioStore((s) => canvasLock(s));
  const [step, setStep] = useState<Step>(1);
  const [source, setSource] = useState<ImportSourceInput>({ mode: "url", url: "", file: null, app: "", baseUrl: "" });
  const [problem, setProblem] = useState<ImportProblem | null>(null);
  // The run the server is answering, and the step its answer opens.
  const [run, setRun] = useState<ImportPreviewRun | null>(null);
  const [pending, setPending] = useState<{ run: number; step: 2 | 3 } | null>(null);
  const [preview, setPreview] = useState<IntegrationImportPreview | null>(null);
  // The request the shown preview was made from: Import sends the same source, app id and base URL.
  const [previewed, setPreviewed] = useState<IntegrationImportRequest | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const query = useImportPreview(project, run);
  const stepHeading = useRef<HTMLHeadingElement | null>(null);

  // An answer for the run in flight opens the step it was asked for, with the server's selection.
  useEffect(() => {
    const data = query.data;
    if (!data || !pending || !run || pending.run !== run.run) return;
    setPreview(data);
    setPreviewed(run.request);
    setSelected(data.selection);
    setAcknowledged(false);
    setStep(pending.step);
    setPending(null);
  }, [query.data, pending, run]);
  // A refusal stays on the step that asked, as a sentence and a fix.
  useEffect(() => {
    if (query.error && pending && run && pending.run === run.run) {
      setProblem(importProblem(query.error));
      setPending(null);
    }
  }, [query.error, pending, run]);

  // Focus follows the step: its heading, which names it.
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    stepHeading.current?.focus();
  }, [step]);

  const asking = pending !== null;
  const ask = (request: IntegrationImportRequest, target: 2 | 3) => {
    setProblem(null);
    const next = nextImportPreviewRun(request);
    setRun(next);
    setPending({ run: next.run, step: target });
  };

  const sourceOf = (): IntegrationImportSource | null => {
    if (source.mode === "url") return source.url.trim() ? { kind: "url", url: source.url.trim() } : null;
    return source.file?.text !== undefined && source.file.text !== null ? { kind: "upload", text: source.file.text, filename: source.file.name } : null;
  };

  const previewSource = () => {
    if (source.mode === "file" && source.file && source.file.size > SPEC_MAX_BYTES) return setProblem(codeProblem("IMPORT_SPEC_TOO_LARGE"));
    const src = sourceOf();
    if (!src) return setProblem({ sentence: IMPORT_API_COPY.noSource.sentence, fix: IMPORT_API_COPY.noSource.fix });
    const app = source.app.trim();
    if (!APP_ID.test(app)) return setProblem(codeProblem("IMPORT_APP_INVALID"));
    const baseUrl = source.baseUrl.trim();
    ask({ app, source: src, ...(baseUrl ? { baseUrl } : {}) }, 2);
  };

  const sameSelection = preview !== null && selected.length === preview.selection.length && selected.every((id) => preview.selection.includes(id));
  const goReview = () => {
    if (!preview || !previewed) return;
    setProblem(null);
    // The report and the approximations follow the selection: a changed selection is previewed again first.
    if (sameSelection) setStep(3);
    else ask({ ...previewed, operations: selected }, 3);
  };

  const back = () => {
    setProblem(null);
    setStep(step === 3 ? 2 : 1);
  };

  const close = (imported: string | null) => {
    // Nothing still asked for is read once the sheet has gone.
    setRun(null);
    onClose(imported);
  };

  const importNow = async () => {
    if (!preview || !previewed || saving || isMutating || lock) return;
    setProblem(null);
    setSaving(true);
    const body: IntegrationImportRequest = { ...previewed, operations: selected, expectedSpecHash: preview.specHash };
    try {
      const proposed = await proposeIntegrationImport(project, body);
      const accepted = await acceptProjectProposal(project, proposed.proposalId);
      if (!accepted.ok) {
        setProblem(codeProblem(accepted.code, accepted.message));
        setSaving(false);
        return;
      }
      useStudioStore.setState({ projectState: accepted.state, readiness: accepted.readiness, currentRevision: accepted.revision });
      toast(IMPORT_API_COPY.done(body.app, selected.length), { testId: "import-api-done" });
      setSaving(false);
      close(body.app);
    } catch (error) {
      setProblem(importProblem(error));
      setSaving(false);
    }
  };

  const max = preview?.cap.max ?? 30;
  const blockingSelected = preview ? preview.operations.filter((o) => o.blocking && selected.includes(o.operationId)).map((o) => o.operationId) : [];
  const needsAck = (preview?.acknowledgements.length ?? 0) > 0;
  const reviewReason =
    selected.length === 0 ? IMPORT_API_COPY.noneSelected : blockingSelected.length > 0 ? IMPORT_API_COPY.blockingSelected(blockingSelected) : null;
  // Another change saving is said once, by the alert in the review; the button's reason is its tooltip only.
  const busy = isMutating && !saving;
  const importReason = lock ? canvasLockReason(lock) : needsAck && !acknowledged ? IMPORT_API_COPY.needsAck : busy ? IMPORT_API_COPY.busy : null;

  const footer =
    step === 1 ? (
      <>
        <Button data-testid="import-api-cancel" onClick={() => close(null)}>
          {IMPORT_API_COPY.cancel}
        </Button>
        <Button data-testid="import-api-preview" variant="primary" loading={asking} onClick={previewSource}>
          {IMPORT_API_COPY.preview}
        </Button>
      </>
    ) : (
      <>
        <Button data-testid="import-api-back" onClick={back} disabled={saving} disabledReason="">
          {IMPORT_API_COPY.back}
        </Button>
        {step === 2 ? (
          reviewReason ? (
            <Button data-testid="import-api-review" variant="primary" disabled disabledReason={reviewReason}>
              {IMPORT_API_COPY.review}
            </Button>
          ) : (
            <Button data-testid="import-api-review" variant="primary" loading={asking} onClick={goReview}>
              {IMPORT_API_COPY.review}
            </Button>
          )
        ) : importReason ? (
          <Button
            data-testid="import-api-approve"
            variant="primary"
            disabled
            disabledReason={importReason}
            {...(busy && importReason === IMPORT_API_COPY.busy ? { reasonPlacement: "tooltip" as const } : {})}
          >
            {IMPORT_API_COPY.confirm(selected.length)}
          </Button>
        ) : (
          <Button data-testid="import-api-approve" variant="primary" loading={saving} onClick={() => void importNow()}>
            {IMPORT_API_COPY.confirm(selected.length)}
          </Button>
        )}
      </>
    );

  const stepName = IMPORT_API_COPY.steps[step - 1]!;
  return (
    <Sheet
      open
      onOpenChange={(next) => {
        if (!next && !saving) close(null);
      }}
      title={IMPORT_API_COPY.title}
      description={IMPORT_API_COPY.description}
      footer={footer}
    >
      <div data-testid="import-api-sheet" data-step={step} className="contents">
        <ol aria-label={IMPORT_API_COPY.stepsLabel} className="flex min-w-0 items-center gap-4">
          {IMPORT_API_COPY.steps.map((name, i) => (
            <li
              key={name}
              aria-current={i + 1 === step ? "step" : undefined}
              className={i + 1 === step ? "type-label text-text-primary" : "type-caption text-text-secondary"}
            >
              {`${i + 1}. ${name}`}
            </li>
          ))}
        </ol>
        <h3 ref={stepHeading} tabIndex={-1} data-testid="import-api-step-heading" className="type-label text-text-primary outline-hidden">
          {IMPORT_API_COPY.stepOf(step, stepName)}
        </h3>
        {problem ? <ImportProblemCallout problem={problem} /> : null}
        {step === 1 ? <SourceStep value={source} onChange={(patch) => setSource((s) => ({ ...s, ...patch }))} /> : null}
        {step === 2 && preview ? <ChooseStep preview={preview} selected={selected} onSelectedChange={setSelected} max={max} /> : null}
        {step === 3 && preview ? (
          <>
            {busy ? (
              <p data-testid="import-api-busy" role="alert" className="type-body text-text-primary">
                {IMPORT_API_COPY.busy}
              </p>
            ) : null}
            <ReviewStep preview={preview} selectedCount={selected.length} acknowledged={acknowledged} onAcknowledgedChange={setAcknowledged} />
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
