import { ArrowCounterClockwiseIcon, ClockCounterClockwiseIcon, FlowArrowIcon } from "@phosphor-icons/react";
import { summarizeDiff } from "@tangebricks/blueprint";
import type { PlainSummary } from "@tangebricks/blueprint";
import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { describeError } from "../../copy/errors.ts";
import { useCan } from "../../data/permissions.ts";
import { useRevert, useRevisionDiff } from "../../data/revisions.ts";
import type { TimelineChange, TimelineDeploy } from "../../data/timeline.ts";
import { useStudioStore } from "../../store.ts";
import { Button } from "../../ui/button.tsx";
import { ConfirmDialog } from "../../ui/dialog.tsx";
import { ErrorState } from "../../ui/error-state.tsx";
import { Field } from "../../ui/field.tsx";
import { Select } from "../../ui/select.tsx";
import type { SelectOption } from "../../ui/select.tsx";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";
import { Tag } from "../../ui/tag.tsx";
import { absoluteTime, authorName, changeTitle, deployOutcome, deployTitle, envWords, relativeAge, revertConsequence } from "./items.ts";

// Story 8.7 (EXPERIENCE.md History): the selected row's detail. A change shows what it did in plain words (the plain
// summary of its semantic diff, from the diff endpoint), then its actions: Undo on the latest revision only, Revert to
// this on an older one (a confirm that names what changes), both gated by `can("edit_blueprint")` with the reason shown.
// A refusal from the server (a conflict: someone changed the project since) shows as a card with the copy module's
// sentence, Try again, and the code under Details (AD-10). Compare picks any other revision and shows the change between
// the two, and Show on canvas opens the canvas's compare mode for them. A deploy shows where it went, how it ended, and a way to its revision.

const NO_COMPARE = "none";

function Meta({ children }: { children: ReactNode }) {
  return <p className="type-caption text-text-secondary">{children}</p>;
}

function When({ at, now }: { at: string; now: number }) {
  return (
    <time dateTime={at} title={absoluteTime(at)} className="tabular-nums">
      {relativeAge(at, now)}
    </time>
  );
}

/** A plain summary: the sentence, then a line per change when there are several. */
function PlainChange({ summary, testId }: { summary: PlainSummary; testId: string }) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-2">
      <p className="type-body text-text-primary">{summary.sentence}.</p>
      {summary.details.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-px rounded-md elev-sunk p-1">
          {summary.details.map((line) => (
            <li key={line} className="min-w-0 rounded px-3 py-2 type-body break-words text-text-secondary">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The plain summary of the diff between two revisions, with its loading and error states. */
function DiffSummary({ project, from, to, label, testId }: { project: string; from: number; to: number; label: string; testId: string }) {
  const diff = useRevisionDiff(project, from, to);
  const summary = useMemo(() => (diff.data ? summarizeDiff(diff.data.diff) : null), [diff.data]);
  if (diff.isError) {
    const failure = describeError(diff.error);
    return (
      <ErrorState
        sentence={failure.text}
        {...(failure.details ? { details: failure.details } : {})}
        onRetry={() => void diff.refetch()}
        retrying={diff.isFetching}
      />
    );
  }
  if (!summary) {
    return (
      <Loading label={label}>
        <Skeleton className="w-2/3" />
        <Skeleton className="w-1/2" />
      </Loading>
    );
  }
  return <PlainChange summary={summary} testId={testId} />;
}

export interface RevisionDetailProps {
  project: string;
  change: TimelineChange;
  /** Every change in the timeline, newest first: the revisions Compare offers. */
  changes: readonly TimelineChange[];
  /** The newest revision: Undo shows on it only, and a revert is based on it. */
  latest: number;
  /** The revision compared with this one (`?compare=`), when one is picked. */
  compare: number | null;
  onCompare: (revision: number | null) => void;
  /** A revert made a new revision: the page selects it. */
  onReverted: (revision: number) => void;
  userId: string | null;
  now: number;
}

/** Rendered with `key={revision}`, so a refusal shown for one change never shows on the next. */
export function RevisionDetail({ project, change, changes, latest, compare, onCompare, onReverted, userId, now }: RevisionDetailProps) {
  const headingId = useId();
  const changedId = useId();
  const compareId = useId();
  const gate = useCan("edit_blueprint");
  const revert = useRevert(project);
  const isLatest = change.revision === latest;
  // What going back to this revision changes: the diff from the latest revision to it, named in the confirm.
  const back = useRevisionDiff(project, isLatest ? null : latest, isLatest ? null : change.revision);
  const backSummary = useMemo(() => (back.data ? summarizeDiff(back.data.diff) : null), [back.data]);
  const [confirming, setConfirming] = useState(false);
  const [lastRequest, setLastRequest] = useState<number | null>(null);
  const failure = revert.error ? describeError(revert.error) : null;

  const run = (targetRevision: number) => {
    setLastRequest(targetRevision);
    revert.mutate({ targetRevision, baseRevision: latest }, { onSuccess: (result) => onReverted(result.revision) });
  };

  const busy = revert.isPending;
  const workingOut = !isLatest && back.isPending && back.fetchStatus !== "idle";
  const disabledReason = gate.reason ?? (busy ? "Studio is still saving your last change." : workingOut ? "Studio is working out what this would change." : "");

  const compareOptions: SelectOption[] = [
    { value: NO_COMPARE, label: "Don't compare" },
    ...changes.filter((c) => c.revision !== change.revision).map((c) => ({ value: String(c.revision), label: `Revision ${c.revision}: ${changeTitle(c)}` })),
  ];

  return (
    <article
      aria-labelledby={headingId}
      data-testid="history-detail"
      data-kind="change"
      data-revision={change.revision}
      className="flex min-w-0 flex-col gap-5 rounded-md elev-1 p-5"
    >
      <header className="flex min-w-0 flex-col gap-2">
        <Meta>
          <span data-testid="history-detail-author">{authorName(change.actor, userId)}</span>
          {" · "}
          <When at={change.at} now={now} />
          {" · "}
          <span className="tabular-nums">revision {change.revision}</span>
        </Meta>
        <h2 id={headingId} data-testid="history-detail-title" className="type-h2 text-text-primary">
          {changeTitle(change)}
        </h2>
        {isLatest ? (
          <p>
            <Tag status="info">Latest</Tag>
          </p>
        ) : null}
      </header>

      <section aria-labelledby={changedId} className="flex min-w-0 flex-col gap-2">
        <h3 id={changedId} className="type-label text-text-primary">
          What this changed
        </h3>
        {change.revision > 0 ? (
          <DiffSummary project={project} from={change.parentRevision} to={change.revision} label="Loading what this changed" testId="history-detail-diff" />
        ) : null}
      </section>

      {failure ? (
        <div
          role="alert"
          data-testid="history-conflict"
          data-code={failure.details ?? undefined}
          className="flex min-w-0 flex-col gap-2 rounded-md elev-sunk p-4"
        >
          <p className="type-label text-text-primary">{isLatest ? "This change wasn't undone." : `Your app didn't go back to revision ${change.revision}.`}</p>
          <ErrorState
            sentence={failure.serverMessage && failure.serverMessage !== failure.text ? `${failure.text} ${failure.serverMessage}` : failure.text}
            {...(failure.details ? { details: failure.details } : {})}
            onRetry={() => (lastRequest !== null ? run(lastRequest) : undefined)}
            retrying={busy}
          />
        </div>
      ) : null}

      <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        {isLatest ? (
          <Button
            data-testid="history-undo"
            variant="primary"
            icon={ArrowCounterClockwiseIcon}
            loading={busy}
            disabled={!gate.allowed || busy}
            disabledReason={disabledReason}
            onClick={() => run(change.parentRevision)}
          >
            Undo this change
          </Button>
        ) : (
          <>
            <Button
              data-testid="history-revert"
              variant="primary"
              icon={ClockCounterClockwiseIcon}
              loading={busy}
              disabled={!gate.allowed || busy || workingOut}
              disabledReason={disabledReason}
              onClick={() => setConfirming(true)}
            >
              Revert to this
            </Button>
            <ConfirmDialog
              open={confirming}
              onOpenChange={setConfirming}
              title={`Go back to revision ${change.revision}?`}
              consequence={revertConsequence(change.revision, latest, backSummary)}
              confirmLabel={`Revert to revision ${change.revision}`}
              onConfirm={() => {
                // AD-13: asked again where the confirm acts.
                if (gate.allowed) run(change.revision);
              }}
            />
          </>
        )}
      </footer>

      <section aria-labelledby={compareId} className="flex min-w-0 flex-col gap-3">
        <h3 id={compareId} className="type-label text-text-primary">
          Compare
        </h3>
        <Field label="Compare with" helper="Pick another revision to see what changed between the two.">
          <Select
            options={compareOptions}
            value={compare !== null ? String(compare) : NO_COMPARE}
            onValueChange={(value) => onCompare(value && value !== NO_COMPARE ? Number(value) : null)}
            className="max-w-sheet-width"
          />
        </Field>
        {compare !== null && compare !== change.revision ? (
          <div data-testid="history-compare" className="flex min-w-0 flex-col gap-2">
            <Meta>
              <span className="tabular-nums">
                From revision {Math.min(compare, change.revision)} to revision {Math.max(compare, change.revision)}
              </span>
            </Meta>
            <DiffSummary
              project={project}
              from={Math.min(compare, change.revision)}
              to={Math.max(compare, change.revision)}
              label="Loading the comparison"
              testId="history-compare-diff"
            />
            <Button
              data-testid="history-compare-on-canvas"
              icon={FlowArrowIcon}
              onClick={() => void useStudioStore.getState().startCanvasVisualDiff(compare, change.revision)}
              className="self-start"
            >
              Show on canvas
            </Button>
          </div>
        ) : null}
      </section>
    </article>
  );
}

export interface DeployDetailProps {
  deploy: TimelineDeploy;
  /** Opens the deployed revision's row, when the timeline has it. */
  onShowRevision: ((revision: number) => void) | null;
  userId: string | null;
  now: number;
}

export function DeployDetail({ deploy, onShowRevision, userId, now }: DeployDetailProps) {
  const headingId = useId();
  const outcome = deployOutcome(deploy);
  return (
    <article
      aria-labelledby={headingId}
      data-testid="history-detail"
      data-kind="deploy"
      data-deploy-id={deploy.deployId}
      className="flex min-w-0 flex-col gap-5 rounded-md elev-1 p-5"
    >
      <header className="flex min-w-0 flex-col gap-2">
        <Meta>
          <span data-testid="history-detail-author">{authorName(deploy.actor, userId)}</span>
          {" · "}
          <When at={deploy.at} now={now} />
        </Meta>
        <h2 id={headingId} data-testid="history-detail-title" className="type-h2 text-text-primary">
          {deployTitle(deploy)}
        </h2>
        <p className="flex items-center gap-2 type-body text-text-secondary">
          {outcome ? <Tag status={outcome.status}>{outcome.word}</Tag> : <Tag status="ok">Done</Tag>}
          <span>To {envWords(deploy.env)}</span>
        </p>
      </header>
      {deploy.revision !== null && onShowRevision ? (
        <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <Button data-testid="history-show-revision" onClick={() => onShowRevision(deploy.revision ?? 0)}>
            Show revision {deploy.revision}
          </Button>
        </footer>
      ) : null}
    </article>
  );
}
