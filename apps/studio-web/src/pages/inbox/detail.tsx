import { CheckIcon, XIcon } from "@phosphor-icons/react";
import { useId } from "react";
import { changeCount, describeChange } from "../../copy/changes.ts";
import { describeError } from "../../copy/errors.ts";
import { useCan } from "../../data/permissions.ts";
import { useAcceptProposal, useRejectProposal } from "../../data/proposals.ts";
import type { ProposalRecord } from "../../types.ts";
import { Button } from "../../ui/button.tsx";
import { Callout } from "../../ui/callout.tsx";
import { Tag } from "../../ui/tag.tsx";
import { isPending, outcome, proposalTitle, proposerName, relativeAge } from "./items.ts";

// Story 8.1: the selected suggested change. Plain on purpose (the facts strip, risk and grouped diff rows are stories
// 8.3 and 8.4): who suggested it and when, the title, the summary as the agent wrote it, and the list of changes. A
// pending item offers Reject and Accept all, gated by `can("review_proposals")` with the reason shown; a refusal from
// the server shows the copy module's sentence and the item stays where it is.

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
  const accept = useAcceptProposal(project);
  const reject = useRejectProposal(project);
  const pending = isPending(proposal);
  const done = outcome(proposal);
  const title = proposalTitle(proposal);
  const summary = proposal.summary?.trim() ?? "";
  const n = proposal.ops.length;
  const busy = accept.isPending || reject.isPending;
  const failure = accept.error ?? reject.error;
  const refusal = failure ? describeError(failure) : null;
  const disabledReason = gate.reason ?? (busy ? "Studio is still saving your last choice." : "");
  const createdAt = new Date(proposal.createdAt);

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
        <h2 id={headingId} data-testid="inbox-detail-title" className="type-h2 text-text-primary">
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
            loading={reject.isPending}
            disabled={!gate.allowed || busy}
            disabledReason={disabledReason}
            onClick={() => {
              accept.reset();
              reject.mutate(proposal.proposalId);
            }}
          >
            Reject
          </Button>
          <Button
            data-testid="inbox-accept-all"
            variant="primary"
            icon={CheckIcon}
            loading={accept.isPending}
            disabled={!gate.allowed || busy}
            disabledReason={disabledReason}
            onClick={() => {
              reject.reset();
              accept.mutate(proposal.proposalId);
            }}
          >
            {n === 1 ? "Accept 1 change" : `Accept all ${n} changes`}
          </Button>
        </footer>
      ) : null}
    </article>
  );
}
