// Story 9.10 (R11; EXPERIENCE.md Accessibility Floor "step order has menu actions", WCAG 2.5.7): a workflow's steps in
// the canvas's reading order, top to bottom and then left to right. What runs next is decided by the wires, so a step's
// order on the canvas is where it sits: Tab follows it (the canvas renders the steps in this order), and Move step up or
// down swaps a step's place with its neighbour's, as one layout change (the keyboard's way to move a card).

export interface Point {
  x: number;
  y: number;
}

/** Steps whose tops are this close are on one row, ordered left to right. */
const ROW_TOLERANCE = 24;

/** The ids in reading order. A step with no position keeps its place after the placed ones. */
export function readingOrder(ids: readonly string[], positions: Readonly<Record<string, Point | undefined>>): string[] {
  const indexed = ids.map((id, index) => ({ id, index, at: positions[id] }));
  return indexed
    .sort((a, b) => {
      if (!a.at || !b.at) return a.at ? -1 : b.at ? 1 : a.index - b.index;
      if (Math.abs(a.at.y - b.at.y) > ROW_TOLERANCE) return a.at.y - b.at.y;
      if (a.at.x !== b.at.x) return a.at.x - b.at.x;
      return a.index - b.index;
    })
    .map((entry) => entry.id);
}

/** The step a move swaps places with: the one before (up) or after (down) in reading order, or null at either end. */
export function moveNeighbour(order: readonly string[], stepId: string, direction: "up" | "down"): string | null {
  const at = order.indexOf(stepId);
  if (at === -1) return null;
  const other = direction === "up" ? at - 1 : at + 1;
  return order[other] ?? null;
}

/** The layout after `a` and `b` swap places (every other position kept). */
export function swappedLayout(layout: Readonly<Record<string, Point>>, a: string, b: string): Record<string, Point> {
  const next = { ...layout };
  const pa = layout[a];
  const pb = layout[b];
  if (!pa || !pb) return next;
  next[a] = { ...pb };
  next[b] = { ...pa };
  return next;
}
