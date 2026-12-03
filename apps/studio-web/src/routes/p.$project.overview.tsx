import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { useStudioBootstrap } from "../App.tsx";
import { AuthScreen } from "../components/AuthScreen.tsx";
import { OverviewBackendMap } from "../components/OverviewBackendMap.tsx";
import { useStudioStore } from "../store.ts";
import { useProjectLoad } from "../useProjectLoad.ts";

// `/p/$project/overview` (AD-2): today's Overview in a bare token-styled frame. The shell around it arrives in 7.7.
export const Route = createFileRoute("/p/$project/overview")({
  validateSearch: z.object({}),
  component: OverviewRoute,
});

function OverviewRoute() {
  const { project } = Route.useParams();
  return <OverviewTracer key={project} project={project} />;
}

function OverviewTracer({ project }: { project: string }) {
  const user = useStudioStore((s) => s.user);
  useStudioBootstrap({ project });
  return user ? <TracerFrame project={project} /> : <AuthScreen />;
}

function TracerFrame({ project }: { project: string }) {
  const known = useStudioStore((s) => s.projects.some((p) => p.project === project));
  return (
    <main data-testid="tracer-frame" className="min-h-screen bg-surface-0 p-6 text-text-primary">
      {known ? (
        <ProjectOverview project={project} />
      ) : (
        <p data-testid="tracer-project-not-found">
          Project not found: <span className="font-mono">{project}</span>
        </p>
      )}
    </main>
  );
}

function ProjectOverview({ project }: { project: string }) {
  const activeProjectId = useStudioStore((s) => s.activeProjectId);
  const selectProject = useStudioStore((s) => s.selectProject);

  useEffect(() => {
    if (activeProjectId !== project) selectProject(project);
  }, [activeProjectId, project, selectProject]);

  return activeProjectId === project ? <LoadedOverview project={project} /> : null;
}

function LoadedOverview({ project }: { project: string }) {
  // Live sync only: no proposals here, so no proposal review is restored and nothing writes the URL behind the router.
  const { status, retry } = useProjectLoad(project, { proposals: false });
  const loaded = useStudioStore((s) => s.projectState?.project === project);
  useLegacyHandOff(project);

  if (loaded) {
    return (
      <div data-testid="view-overview">
        <OverviewBackendMap />
      </div>
    );
  }
  if (status === "error") {
    return (
      <div role="alert" data-testid="tracer-load-error">
        <p>
          Could not load <span className="font-mono">{project}</span>.
        </p>
        <button type="button" data-testid="tracer-load-retry" onClick={retry} className="mt-2 rounded px-3 py-1 underline">
          Try again
        </button>
      </div>
    );
  }
  return (
    <p data-testid="tracer-loading" aria-busy="true">
      Loading {project}…
    </p>
  );
}

/**
 * The Overview's links and cards set the store's page (`activeNav`) or a selection, which only the legacy shell shows.
 * Until those pages have routes (7.8), such a click opens the legacy app on this project, where the shell shows it.
 */
function useLegacyHandOff(project: string) {
  const navigate = useNavigate();
  useEffect(() => {
    const store = useStudioStore.getState();
    if (store.activeNav !== "overview") store.setActiveNav("overview");
    if (store.selection) store.selectItem(null);
    let handedOff = false;
    return useStudioStore.subscribe((state) => {
      if (handedOff || (state.activeNav === "overview" && !state.selection)) return;
      handedOff = true;
      void navigate({ to: "/", search: { project } });
    });
  }, [navigate, project]);
}
