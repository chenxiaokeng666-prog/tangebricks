import { createFileRoute } from "@tanstack/react-router";
import { correctSearch, pageSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/o/$org/connected` (AD-2): existing apps on bricks, an org-level page.
export const Route = createFileRoute("/o/$org/connected")({
  validateSearch: pageSearchSchema,
  beforeLoad: correctSearch(pageSearchSchema),
  component: ConnectedRoute,
});

function ConnectedRoute() {
  const { org } = Route.useParams();
  const search = Route.useSearch();
  return <StudioRoutePage nav="connected" org={org} selection={null} search={search} />;
}
