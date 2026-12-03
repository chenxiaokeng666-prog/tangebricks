import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";
import { StudioApp } from "../App.tsx";
import { legacySearchSchema } from "../legacy-search.ts";

// `/_gallery` (AD-5): the dev-only design gallery. `[_]` escapes the underscore, which would otherwise make a pathless
// layout. In a production build `import.meta.env.DEV` is false, so the lazy import is dropped with the gallery code and
// the path renders what every unknown path renders (the `$` route: the legacy app, until the not-found page of 7.13).
export const Route = createFileRoute("/_gallery")({
  validateSearch: legacySearchSchema,
  component: import.meta.env.DEV ? lazyRouteComponent(() => import("../pages/gallery/index.tsx"), "Gallery") : StudioApp,
});
