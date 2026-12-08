import { ListIcon, PuzzlePieceIcon, TextColumnsIcon } from "@phosphor-icons/react";
import { DATA_COPY } from "../../copy/data.ts";
import { EmptyState } from "../../ui/empty-state.tsx";
import type { DataTableEntry } from "./tables.ts";

// Story 10.7: the API tab, as the page's structure. Story 10.10 fills it with the table's routes, what uses it and its
// SQL; until then a table you declared points to Fields, where the legacy designer still shows them, and a brick's table
// links to the brick on Bricks.

export interface ApiTabProps {
  table: DataTableEntry;
  onOpenBrick: (brickId: string) => void;
  onOpenFields: () => void;
  onOpenRecords: () => void;
}

export function ApiTab({ table, onOpenBrick, onOpenFields, onOpenRecords }: ApiTabProps) {
  const source = table.source;
  let state;
  if (source.kind === "blueprint") {
    state = (
      <EmptyState title={DATA_COPY.apiTitle} body={DATA_COPY.apiBody} action={{ label: DATA_COPY.apiAction, icon: TextColumnsIcon, onClick: onOpenFields }} />
    );
  } else if (source.kind === "brick" || source.kind === "ledger") {
    state = (
      <EmptyState
        title={DATA_COPY.brickApi(source.brickName)}
        body={DATA_COPY.brickApiBody}
        action={{ label: DATA_COPY.openBrick, icon: PuzzlePieceIcon, onClick: () => onOpenBrick(source.brickId) }}
      />
    );
  } else {
    state = (
      <EmptyState
        title={DATA_COPY.unknownFields}
        body={DATA_COPY.unknownFieldsBody}
        action={{ label: DATA_COPY.openRecords, icon: ListIcon, onClick: onOpenRecords }}
      />
    );
  }
  return (
    <div data-testid="data-api-tab" className="rounded-md elev-1">
      {state}
    </div>
  );
}
