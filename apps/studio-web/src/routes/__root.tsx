import { Outlet, createRootRoute } from "@tanstack/react-router";

// Client-only root (AD-1). No shell yet: the routed pages and the legacy app each draw their own frame until 7.7.
export const Route = createRootRoute({
  component: Outlet,
});
