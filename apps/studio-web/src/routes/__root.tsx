import { QueryClientProvider } from "@tanstack/react-query";
import { Outlet, createRootRoute, useLocation } from "@tanstack/react-router";
import { useMemo } from "react";
import { createStudioQueryClient } from "../api.ts";
import { useStudioBootstrap } from "../App.tsx";
import { NotFoundPage } from "../pages/not-found/index.tsx";

// Client-only root (AD-1): the session check runs once here for every route, and the routes decide what to show.
export const Route = createRootRoute({
  component: StudioRoot,
  notFoundComponent: () => <NotFoundPage />,
});

function StudioRoot() {
  const queryClient = useMemo(() => createStudioQueryClient(), []);
  // `/?benchmark=200` (dev builds only) opens the synthetic 200-node canvas.
  const benchmark = useLocation({ select: (l) => l.pathname === "/" && (l.search as Record<string, unknown>).benchmark === "200" });
  // The component gallery needs no session; checking one there would log a 401.
  const gallery = useLocation({ select: (l) => l.pathname === "/_gallery" });
  useStudioBootstrap({ benchmark, skip: gallery });
  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  );
}
