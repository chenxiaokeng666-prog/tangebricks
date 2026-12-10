import { useMutation } from "@tanstack/react-query";
import { StudioApiError, renameProject } from "../api.ts";
import { useStudioStore } from "../store.ts";

// Story 11.17 (AD-7): renaming a project, `PATCH /api/projects/:project` (Settings, Project). The project list lives in
// the store (session.ts loads it), so a rename writes the server's answer into that list: the switcher shows the new
// name at once, and a reload reads the same name from the server.

/** A failure without a code (the request never reached Studio) becomes REQUEST_FAILED, so copy words it (AD-10). */
function coded(error: unknown): StudioApiError {
  if (error instanceof StudioApiError) return error;
  return new StudioApiError(0, "REQUEST_FAILED", error instanceof Error ? error.message : "Failed to rename the project");
}

export function useRenameProject(project: string) {
  return useMutation({
    mutationKey: ["p", project, "rename"],
    mutationFn: async (displayName: string) => {
      try {
        return await renameProject(project, displayName);
      } catch (error) {
        throw coded(error);
      }
    },
    onSuccess: (saved) => {
      useStudioStore.setState((state) => ({
        projects: state.projects.map((p) => (p.project === saved.project ? { ...p, displayName: saved.displayName } : p)),
      }));
    },
  });
}
