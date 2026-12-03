import { createFileRoute } from "@tanstack/react-router";
import { correctSearch, overviewSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/p/$project/overview` (AD-2): the Overview. `?healthEnv=production&healthWindow=24h` is the backend health panel.
export const Route = createFileRoute("/p/$project/overview")({
  validateSearch: overviewSearchSchema,
  beforeLoad: correctSearch(overviewSearchSchema),
  component: OverviewRoute,
});

function OverviewRoute() {
  const { project } = Route.useParams();
  const search = Route.useSearch();
  return <StudioRoutePage nav="overview" project={project} selection={null} search={search} />;
}
