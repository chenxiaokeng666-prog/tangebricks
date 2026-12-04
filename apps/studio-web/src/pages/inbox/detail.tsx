import { CheckIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { changeCount, describeChange } from "../../copy/changes.ts";
import { describeError } from "../../copy/errors.ts";
import { useCan } from "../../data/permissions.ts";
import { useAcceptProposal, useRejectProposal, useReviewSaving } from "../../data/proposals.ts";
import type { ProposalRecord } from "../../types.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Tag } from "../../ui/tag.tsx";
import { isPending, outcome, proposalTitle, proposerName, relativeAge } from "./items.ts";

// Story 8.1: the selected suggested change. Plain on purpose (the facts strip, risk and grouped diff rows are stories
// 8.3 and 8.4): who suggested it and when, the title, the summary as the agent wrote it, and the list of changes. A
// pending item offers Reject and Accept all, gated by `can("review_proposals")` with the reason shown; a refusal from
// the server shows the copy module's sentence and the item stays where it is. Once the item is accepted or rejected the
// actions leave, so focus moves to the item's heading (when it would otherwise drop to the page) and a polite live
// region says what happened.

/** What a screen reader hears when a suggested change is accepted or rejected while it is open. */
export function outcomeSentence(proposal: ProposalRecord): string {
  const done = outcome(proposal);
  if (!done) return "";
  const rev = typeof proposal.acceptedRev === "number" && proposal.status !== "rejected" ? ` Revision ${proposal.acceptedRev} created.` : "";
  return `${done.word}.${rev}`;
}

export interface InboxDetailProps {
  project: string;
  proposal: ProposalRecord;
  userId: string | null;
  now: number;
}

/** Rendered with `key={proposalId}`, so a refusal shown for one item never shows on the next. */
export function InboxDetail({ project, proposal, userId, now }: InboxDetailProps) {
  const headingId = useId();
  const changesId = useId();
  const gate = useCan("review_proposals");
  const accept = useAcceptProposal(project, proposal.proposalId);
  const reject = useRejectProposal(project, proposal.proposalId);
  // Read from the query client's mutation cache, so a choice still saving keeps both actions disabled even after
  // switching to another item and back (this component is keyed by the item and remounts).
  const saving = useReviewSaving(project, proposal.proposalId);
  const pending = isPending(proposal);
  const done = outcome(proposal);
  const title = proposalTitle(proposal);
  const summary = proposal.summary?.trim() ?? "";
  const n = proposal.ops.length;
  const busy = saving !== null;
  const failure = accept.error ?? reject.error;
  const refusal = failure ? describeError(failure) : null;
  const disabledReason = gate.reason ?? (busy ? "Studio is still saving your last choice." : "");
  const createdAt = new Date(proposal.createdAt);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [announcement, setAnnouncement] = useState("");
  const wasPending = useRef(pending);
  useEffect(() => {
    if (wasPending.current && !pending) {
      setAnnouncement(outcomeSentence(proposal));
      // The actions just unmounted: focus would drop to the page, so it goes to the item's heading instead. Focus that
      // is somewhere else (the list) stays there.
      const active = document.activeElement;
      if (!active || active === document.body) headingRef.current?.focus();
    }
    wasPending.current = pending;
  }, [pending, proposal]);

  return (
    <article
      aria-labelledby={headingId}
      data-testid="inbox-detail"
      data-proposal-id={proposal.proposalId}
      data-status={proposal.status}
      className="flex min-w-0 flex-col gap-5 rounded-md elev-1 p-5"
    >
      <header className="flex min-w-0 flex-col gap-2">
        <p className="type-caption text-text-secondary">
          <span data-testid="inbox-detail-agent">{proposerName(proposal, userId)}</span>
          {" · "}
          <time dateTime={proposal.createdAt} title={Number.isNaN(createdAt.getTime()) ? undefined : createdAt.toLocaleString()} className="tabular-nums">
            {relativeAge(proposal.createdAt, now)}
          </time>
        </p>
        <h2
          ref={headingRef}
          id={headingId}
          tabIndex={-1}
          data-testid="inbox-detail-title"
          className="rounded-xs type-h2 text-text-primary outline-hidden focus-visible:focus-ring"
        >
          {title}
        </h2>
        {summary && summary !== title ? (
          <p data-testid="inbox-detail-summary" className="type-body whitespace-pre-line text-text-secondary">
            {summary}
          </p>
        ) : null}
        {done ? (
          <p data-testid="inbox-detail-outcome" className="flex items-center gap-2 type-body text-text-secondary">
            <Tag status={done.status}>{done.word}</Tag>
            {typeof proposal.acceptedRev === "number" ? <span className="tabular-nums">as revision {proposal.acceptedRev}</span> : null}
          </p>
        ) : null}
      </header>

      <section aria-labelledby={changesId} className="flex min-w-0 flex-col gap-2">
        <h3 id={changesId} className="type-label text-text-primary">
          <span className="tabular-nums">{changeCount(n)}</span>
        </h3>
        <ul data-testid="inbox-detail-changes" className="flex min-w-0 flex-col gap-px rounded-md elev-sunk p-1">
          {proposal.ops.map((op) => (
            <li key={op.opId} className="min-w-0 rounded px-3 py-2 type-body break-words text-text-primary">
              {describeChange(op)}
            </li>
          ))}
        </ul>
      </section>

      <p role="status" data-testid="inbox-detail-announcement" className="sr-only">
        {announcement}
      </p>

      {refusal ? (
        <div role="alert" data-testid="inbox-detail-error" data-code={refusal.details ?? undefined}>
          <Callout variant="danger" title={refusal.text} />
        </div>
      ) : null}

      {pending ? (
        <footer className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <Button
            data-testid="inbox-reject"
            icon={XIcon}
            loading={saving === "reject"}
            disabled={!gate.allowed || busy}
            disabledReason={disabledReason}
            onClick={() => {
              accept.reset();
              reject.mutate();
            }}
          >
            Reject
          </Button>
          <Button
            data-testid="inbox-accept-all"
            variant="primary"
            icon={CheckIcon}
            loading={saving === "accept"}
            disabled={!gate.allowed || busy}
            disabledReason={disabledReason}
            onClick={() => {
              reject.reset();
              accept.mutate();
            }}
          >
            {n === 1 ? "Accept 1 change" : `Accept all ${n} changes`}
          </Button>
        </footer>
      ) : null}
    </article>
  );
}
