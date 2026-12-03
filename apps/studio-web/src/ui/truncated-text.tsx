import { useState } from "react";
import { useTruncated } from "./lib/hooks.ts";
import { cn } from "./lib/utils.ts";
import { Tooltip } from "./tooltip.tsx";

// The single-line rule (component-specs Depth and character; DESIGN.md Typography): text in a row, tag, card title or
// cell never wraps. It is cut off with an ellipsis, and the full text shows in a tooltip only while it is cut off. The
// full text stays in the DOM, so it is also the accessible name.

export interface TruncatedTextProps {
  children: string;
  /** Type and colour classes from the owning ui/ component. */
  className?: string;
  id?: string;
}

export function TruncatedText({ children, className, id }: TruncatedTextProps) {
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  const truncated = useTruncated(element, children);
  return (
    <Tooltip content={children} disabled={!truncated}>
      <span ref={setElement} id={id} data-slot="truncated-text" data-truncated={truncated || undefined} className={cn("block min-w-0 truncate", className)}>
        {children}
      </span>
    </Tooltip>
  );
}
