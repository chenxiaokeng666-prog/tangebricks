import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { createStudioQueryClient, fetchAuthMe, fetchStudioOrgs, fetchStudioProjects } from "./api.ts";
import { AuthScreen } from "./components/AuthScreen.tsx";
import { StudioShell } from "./components/StudioShell.tsx";
import type { StudioShellProps } from "./components/StudioShell.tsx";
import { createSynthetic200NodeBlueprint } from "./components/WorkflowCanvasView.tsx";
import { useStudioStore } from "./store.ts";
import type { StudioState } from "./store.ts";

// Dev-only test hooks; see the `import.meta.env.DEV` block in useStudioBootstrap.
declare global {
  interface Window {
    __STUDIO_STORE__?: typeof useStudioStore;
    __STUDIO_BOOTSTRAP__?: Partial<StudioState>;
  }
}

export interface StudioBootstrapOptions {
  /** The dev-only synthetic 200-node benchmark (`?benchmark=200` on `/`), read from the route by the caller. */
  benchmark?: boolean;
  /** No session check (the dev-only `/_gallery`, which needs none); it runs once this turns false. */
  skip?: boolean;
}

/**
 * Signs the user in from the existing session and loads their orgs and projects into the store, once on mount; with no
 * session it leaves `user` null. Either way it then sets `authChecked`, so a route knows whether to send the visitor to
 * sign-in. Which project is open is the route's business (story 7.8): the projects load without changing it.
 */
export function useStudioBootstrap(options: StudioBootstrapOptions = {}) {
  const benchmark = options.benchmark ?? false;
  const skip = options.skip ?? false;
  useEffect(() => {
    if (typeof window === "undefined" || skip) return;
    // Test-only hooks for the e2e suite and the jsdom unit tests. `import.meta.env.DEV` is a literal `false` in a
    // production `vite build`, so this whole block (and the fake benchmark session) is dropped from the bundle.
    if (import.meta.env.DEV) {
      window.__STUDIO_STORE__ = useStudioStore;
      if (window.__STUDIO_BOOTSTRAP__) {
        useStudioStore.getState().resetStore({ authChecked: true, ...window.__STUDIO_BOOTSTRAP__ });
        return;
      }
      if (benchmark) {
        const synthetic = createSynthetic200NodeBlueprint();
        useStudioStore.getState().resetStore({
          user: { id: "usr_bench", email: "bench@example.com", name: "Benchmark Runner" },
          orgs: [{ id: "org_bench", slug: "bench", name: "Benchmark Org", role: "owner" }],
          activeOrgId: "org_bench",
          projectState: synthetic,
          activeNav: "workflows",
          activeWorkflowId: "wf-200-nodes",
          authChecked: true,
        });
        return;
      }
    }
    if (useStudioStore.getState().user) {
      useStudioStore.getState().setAuthChecked(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const me = await fetchAuthMe();
        if (cancelled || !me.user || useStudioStore.getState().user) return;
        const orgs = me.orgs.length > 0 ? me.orgs : await fetchStudioOrgs().catch(() => []);
        const projects = await fetchStudioProjects().catch(() => []);
        if (cancelled || useStudioStore.getState().user) return;
        useStudioStore.getState().setAuth(me.user, orgs, orgs[0]?.id ?? null);
        // Keeps the project a route already opened; otherwise the first one.
        useStudioStore.getState().setProjects(projects);
      } catch {
        // No session (or no API): the visitor signs in.
      } finally {
        if (!cancelled) useStudioStore.getState().setAuthChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Runs once on mount, as the legacy app always did (or once the gallery is left).
  }, [skip]);
}

/** The legacy shell on its own, store-driven (the unit tests render it without a router). */
export function StudioApp(props: StudioShellProps = {}) {
  const queryClient = useMemo(() => createStudioQueryClient(), []);
  const user = useStudioStore((s) => s.user);
  useStudioBootstrap();

  return <QueryClientProvider client={queryClient}>{user ? <StudioShell {...props} /> : <AuthScreen />}</QueryClientProvider>;
}
