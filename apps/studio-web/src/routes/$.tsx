import { createFileRoute } from "@tanstack/react-router";
import { StudioApp } from "../App.tsx";
import { legacySearchSchema } from "../legacy-search.ts";

// Every path without a route of its own still renders the legacy app. The not-found page replaces this in 7.13.
export const Route = createFileRoute("/$")({
  validateSearch: legacySearchSchema,
  component: StudioApp,
});
