import { ListIcon, PuzzlePieceIcon } from "@phosphor-icons/react";
import { EntitiesView } from "../../components/EntitiesView.tsx";
import { DATA_COPY } from "../../copy/data.ts";
import { EmptyState } from "../../ui/empty-state.tsx";
import type { DataTableEntry } from "./tables.ts";

// Story 10.7: the Fields tab. A table you declared mounts the legacy schema designer until story 10.9 replaces it; a
// brick's table says the brick sets its fields and links to the brick on Bricks.

export interface FieldsTabProps {
  table: DataTableEntry;
  creating: boolean;
  /** The table was just created: the designer says it was saved. */
  saved?: boolean;
  onCreatingChange: (creating: boolean) => void;
  onOpenBrick: (brickId: string) => void;
  onOpenRecords: () => void;
}

export function FieldsTab({ table, creating, saved, onCreatingChange, onOpenBrick, onOpenRecords }: FieldsTabProps) {
  const source = table.source;
  if (source.kind === "blueprint") return <EntitiesView table={table.id} creating={creating} saved={saved} onCreatingChange={onCreatingChange} />;
  if (source.kind === "brick" || source.kind === "ledger") {
    return (
      <div data-testid="data-fields-brick" className="rounded-md elev-1">
        <EmptyState
          title={DATA_COPY.brickFields(source.brickName)}
          body={DATA_COPY.brickFieldsBody}
          action={{ label: DATA_COPY.openBrick, icon: PuzzlePieceIcon, onClick: () => onOpenBrick(source.brickId) }}
        />
      </div>
    );
  }
  return (
    <div data-testid="data-fields-unknown" className="rounded-md elev-1">
      <EmptyState
        title={DATA_COPY.unknownFields}
        body={DATA_COPY.unknownFieldsBody}
        action={{ label: DATA_COPY.openRecords, icon: ListIcon, onClick: onOpenRecords }}
      />
    </div>
  );
}
