import { createFileRoute, useParams } from "@tanstack/react-router";
import { correctSearch, pageSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/p/$project/history` and `/p/$project/history/$revision` (the selected revision, AD-2).
export const Route = createFileRoute("/p/$project/history")({
  validateSearch: pageSearchSchema,
  beforeLoad: correctSearch(pageSearchSchema),
  component: HistoryRoute,
});

function HistoryRoute() {
  const { project } = Route.useParams();
  const { revision } = useParams({ strict: false });
  const search = Route.useSearch();
  return <StudioRoutePage nav="history" project={project} selection={revision ? { kind: "revision", id: revision } : null} search={search} />;
}
