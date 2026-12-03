import { createFileRoute } from "@tanstack/react-router";
import { StudioApp } from "../App.tsx";
import { legacySearchSchema } from "../legacy-search.ts";

// `/` and `/?nav=...` render the legacy app exactly as before (until 7.8).
export const Route = createFileRoute("/")({
  validateSearch: legacySearchSchema,
  component: StudioApp,
});
