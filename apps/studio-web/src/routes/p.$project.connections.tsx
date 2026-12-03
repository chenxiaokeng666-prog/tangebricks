import { createFileRoute } from "@tanstack/react-router";
import { correctSearch, pageSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/p/$project/connections` (AD-2): secrets, connections and deploys.
export const Route = createFileRoute("/p/$project/connections")({
  validateSearch: pageSearchSchema,
  beforeLoad: correctSearch(pageSearchSchema),
  component: ConnectionsRoute,
});

function ConnectionsRoute() {
  const { project } = Route.useParams();
  const search = Route.useSearch();
  return <StudioRoutePage nav="connections" project={project} selection={null} search={search} />;
}
