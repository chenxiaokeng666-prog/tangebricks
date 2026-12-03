import type { Icon } from "@phosphor-icons/react";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "./button.tsx";
import { useTruncated } from "./lib/hooks.ts";
import { FOCUS_RING, HOVER_MOTION, cn } from "./lib/utils.ts";
import { Skeleton } from "./skeleton.tsx";
import { Tooltip } from "./tooltip.tsx";

// Card (component-specs 9; DESIGN.md Components: Panel / card, Elevation): a summary that leads somewhere (template
// cards, environment cards). An e1 panel, 6px radius, a hairline ring and no shadow, with no icon-on-top layout. The
// whole card is one click target (an invisible button over the card, named by the title) plus at most one explicit
// action above it. Hover brightens the light (e2), never lifts. Its detail sits in a sunk well: raised holds sunk.

export interface CardProps {
  /** One line; a long title is cut off with the full text in a tooltip. */
  title: string;
  description?: string;
  /** A status beside the title (a Tag). */
  meta?: ReactNode;
  /** Detail in a sunk well under the description (brick chips, a facts strip). */
  children?: ReactNode;
  /** The whole-card click: opens what the card summarises. */
  onOpen?: () => void;
  /** The one explicit action ("Use template"), placed above the card's click target. */
  action?: { label: string; icon?: Icon; onClick: () => void };
  /** Skeletons in the card's own layout while its data loads. */
  loading?: boolean;
  /** Layout classes only. */
  className?: string;
}

export function Card({ title, description, meta, children, onOpen, action, loading = false, className }: CardProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [titleElement, setTitleElement] = useState<HTMLSpanElement | null>(null);
  const truncated = useTruncated(titleElement, title);

  if (loading) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={`Loading ${title}`}
        data-slot="card"
        data-loading
        className={cn("flex min-w-0 flex-col gap-3 rounded-md p-4 elev-1", className)}
      >
        <Skeleton shape="title" className="w-1/2" />
        <Skeleton className="w-3/4" />
        <Skeleton shape="control" className="w-full" />
      </div>
    );
  }

  return (
    <div
      data-slot="card"
      data-interactive={onOpen ? "" : undefined}
      className={cn("relative flex min-w-0 flex-col gap-3 rounded-md p-4 elev-1", onOpen && cn("hover:elev-2", HOVER_MOTION), className)}
    >
      {onOpen ? (
        <Tooltip content={title} disabled={!truncated}>
          <button
            type="button"
            data-slot="card-open"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            onClick={onOpen}
            className={cn("absolute inset-0 cursor-pointer rounded-md", FOCUS_RING)}
          />
        </Tooltip>
      ) : null}
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id={titleId} className="min-w-0 type-h2 text-text-primary">
            {/* The span holds the single line: a heading's balanced wrap would otherwise undo the ellipsis. */}
            <span ref={setTitleElement} className="block truncate">
              {title}
            </span>
          </h3>
          {description ? (
            <p id={descriptionId} className="type-body text-text-secondary">
              {description}
            </p>
          ) : null}
        </div>
        {meta ? <div className="flex shrink-0 items-center">{meta}</div> : null}
      </div>
      {children ? <div className="min-w-0 rounded elev-sunk p-2">{children}</div> : null}
      {action ? (
        <Button size="dense" icon={action.icon} onClick={action.onClick} className="relative z-10 self-start">
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
