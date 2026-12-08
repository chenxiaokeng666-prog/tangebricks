import { useCan } from "../data/permissions.ts";
import { ImportApiDialog } from "./ImportApiDialog.tsx";

// The last legacy Bricks dialog: Import API. Story 10.1 moved the Bricks page to src/pages/bricks, which opens it from
// its header and the Imported APIs tab until story 10.6 replaces it with the import sheet (10.2 and 10.3 replaced the
// turn-on and turn-off modals with the shared sheets in src/pages/_shared). AD-13: it checks the role again where it
// opens, and shows nothing to a person who may not use it.

export interface BrickLegacyDialogsProps {
  /** The project the Import API dialog imports into, while it is open. */
  importProject: string | null;
  onCloseImport: () => void;
}

export function BrickLegacyDialogs({ importProject, onCloseImport }: BrickLegacyDialogsProps) {
  const importGate = useCan("import_api");
  return importProject && importGate.allowed ? <ImportApiDialog project={importProject} onClose={onCloseImport} /> : null;
}
