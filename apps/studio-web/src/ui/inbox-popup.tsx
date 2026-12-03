import { RobotIcon } from "@phosphor-icons/react";
import { useId } from "react";
import { Button } from "./button.tsx";
import { ENTER_MOTION, cn } from "./lib/utils.ts";

// Inbox pop-up (component-specs 13; DESIGN.md Elevation e3): a card at the top right for agent activity, apart from
// toasts (which answer the user's own actions). Each card names the agent and the change, with Review and Dismiss. It
// stays until one of them is pressed: there is no timer. The 3 newest show, the newest on top: a new arrival takes the
// top and pushes the oldest shown card out of the stack. Cards pushed out are not lost: as shown cards are acted on,
// the next newest comes back in, and the "n more waiting in Inbox" line under the stack counts the older arrivals not
// shown. The cards never take focus: the stack is a polite live region, so a new card is announced without moving the
// user.
//
// The page owns the list (props and callbacks only): Review and Dismiss call back, and the page removes the item.

/** How many cards show at once (component-specs 13). */
const INBOX_POPUP_LIMIT = 3;

export interface InboxArrival {
  id: string;
  /** Who did it ("Coding agent"). */
  agent: string;
  /** What arrived, in a sentence ("Suggested a new data table: refunds"). */
  title: string;
}

export interface InboxPopupsProps {
  /** Arrivals not yet acted on, oldest first. */
  items: InboxArrival[];
  onReview: (id: string) => void;
  onDismiss: (id: string) => void;
}

function InboxPopupCard({ item, onReview, onDismiss }: { item: InboxArrival; onReview: (id: string) => void; onDismiss: (id: string) => void }) {
  const titleId = useId();
  const agentId = useId();
  return (
    <li
      data-slot="inbox-popup"
      aria-labelledby={titleId}
      aria-describedby={agentId}
      className={cn("flex min-w-0 flex-col gap-3 rounded-md p-3 elev-3", ENTER_MOTION)}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden="true" className="flex size-control-height-dense shrink-0 items-center justify-center rounded elev-sunk text-status-info">
          <RobotIcon size={16} />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span id={agentId} className="truncate type-caption text-text-secondary">
            {item.agent}
          </span>
          <p id={titleId} className="type-body text-text-primary">
            {item.title}
          </p>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" size="dense" onClick={() => onDismiss(item.id)} aria-label={`Dismiss: ${item.title}`}>
          Dismiss
        </Button>
        <Button variant="secondary" size="dense" onClick={() => onReview(item.id)} aria-label={`Review: ${item.title}`}>
          Review
        </Button>
      </div>
    </li>
  );
}

export function InboxPopups({ items, onReview, onDismiss }: InboxPopupsProps) {
  const shown = items.slice(-INBOX_POPUP_LIMIT).reverse();
  const waiting = items.length - shown.length;
  return (
    <section
      aria-label="Agent activity"
      aria-live="polite"
      aria-relevant="additions"
      data-slot="inbox-popups"
      className="fixed top-5 right-5 z-40 flex w-inbox-popup-width max-w-full flex-col gap-2"
    >
      <ol className="flex flex-col gap-2">
        {shown.map((item) => (
          <InboxPopupCard key={item.id} item={item} onReview={onReview} onDismiss={onDismiss} />
        ))}
      </ol>
      {waiting > 0 ? (
        <p data-slot="inbox-popup-queue" className="self-end rounded-sm bg-surface-2 px-2 py-0.5 type-caption text-text-secondary tabular-nums">
          {waiting === 1 ? "1 more waiting in Inbox" : `${waiting} more waiting in Inbox`}
        </p>
      ) : null}
    </section>
  );
}
