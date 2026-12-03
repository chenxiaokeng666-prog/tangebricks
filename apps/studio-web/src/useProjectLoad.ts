import { useCallback, useEffect, useState } from "react";
import { useStudioStore } from "./store.ts";
import { useLiveProjectSync } from "./useLiveProjectSync.ts";

export interface ProjectLoadOptions {
  /**
   * Load proposals with the project and again whenever the revision moves (default true, the legacy shell). The routed
   * Overview frame turns it off: loading proposals can restore a proposal review, which writes the URL behind the router.
   */
  proposals?: boolean;
}

export interface ProjectLoadState {
  /** "error" when the project's state could not be loaded; `retry` loads it again. */
  status: "loading" | "ok" | "error";
  retry: () => void;
}

/**
 * Loads the active project into the store and keeps it live: the project WebSocket plus its HTTP catch-up (state,
 * revisions and, unless turned off, proposals and activity). The legacy shell and the routed Overview frame both call
 * it, so a page reached by URL gets the same project data as one reached through the shell.
 */
export function useProjectLoad(project: string | null | undefined, options: ProjectLoadOptions = {}): ProjectLoadState {
  const proposals = options.proposals ?? true;
  const [reloadKey, setReloadKey] = useState(0);
  const [status, setStatus] = useState<ProjectLoadState["status"]>("loading");
  const onLoad = useCallback(({ ok }: { ok: boolean }) => setStatus(ok ? "ok" : "error"), []);
  useLiveProjectSync(true, { proposals, reloadKey, onLoad });
  const currentRevision = useStudioStore((s) => s.currentRevision);
  const loadProjectProposals = useStudioStore((s) => s.loadProjectProposals);

  useEffect(() => {
    if (!proposals || !project || project === "unselected-project" || typeof fetch !== "function") {
      return;
    }
    void loadProjectProposals();
  }, [proposals, project, currentRevision, loadProjectProposals]);

  const retry = useCallback(() => {
    setStatus("loading");
    setReloadKey((k) => k + 1);
  }, []);

  return { status, retry };
}
