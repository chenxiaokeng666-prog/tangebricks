import { useEffect } from "react";
import { useStudioStore } from "./store.ts";
import { useLiveProjectSync } from "./useLiveProjectSync.ts";

/**
 * Loads the active project into the store and keeps it live: the project WebSocket plus its HTTP catch-up (state,
 * revisions, proposals, activity), and the proposals again whenever the revision moves. The legacy shell and the routed
 * Overview frame both call it, so a page reached by URL gets the same data as one reached through the shell.
 */
export function useProjectLoad(project: string | null | undefined) {
  useLiveProjectSync(true);
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const loadProjectProposals = useStudioStore((s) => s.loadProjectProposals);

  useEffect(() => {
    if (!project || project === "unselected-project" || typeof fetch !== "function") {
      return;
    }
    void loadProjectProposals();
  }, [project, currentRevision, loadProjectProposals]);
}
