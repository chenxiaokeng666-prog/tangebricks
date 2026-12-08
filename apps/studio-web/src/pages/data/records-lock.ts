import { RECORDS_COPY } from "../../copy/data.ts";
import type { Permission } from "../../data/permissions.ts";
import type { StudioView } from "../../navigation.ts";

// Story 10.8 (EXPERIENCE.md State Patterns; AD-13; epic Boundaries): the one place that decides whether the Records tab
// may write, and why not. The server stays the authority (it refuses a production write, a viewer's write and a write to
// a brick or ledger table); this only decides what Studio offers. A replay or a comparison on screen locks records too,
// as it locks every other change (story 9.8's replayLocked, story 9.9's compare and proposal previews).

export interface RecordsLockInput {
  environment: StudioView["environment"];
  /** `can("edit_records")` for the active role. */
  edit: Permission;
  /** A replayed run is on screen (store `replayLocked`). */
  replaying: boolean;
  /** A comparison or a proposal preview is on screen (store `canvasVisualDiff`). */
  comparing: boolean;
  /** The table as this environment's data store lists it; null when it is not there (yet). */
  table: { category: "entity" | "brick"; readOnly: boolean } | null;
  /** The brick that keeps the table, for a brick table's reason. */
  brickName?: string | null;
}

/** Why the records can't be changed here, or null when they can. */
export function recordsLockReason({ environment, edit, replaying, comparing, table, brickName }: RecordsLockInput): string | null {
  if (environment === "production") return RECORDS_COPY.lock.production;
  if (!edit.allowed) return edit.reason ?? RECORDS_COPY.lock.readOnly;
  if (replaying) return RECORDS_COPY.lock.replay;
  if (comparing) return RECORDS_COPY.lock.compare;
  if (!table) return RECORDS_COPY.lock.notHere;
  if (table.category === "brick") return brickName ? RECORDS_COPY.lock.brick(brickName) : RECORDS_COPY.lock.readOnly;
  if (table.readOnly) return RECORDS_COPY.lock.readOnly;
  return null;
}
