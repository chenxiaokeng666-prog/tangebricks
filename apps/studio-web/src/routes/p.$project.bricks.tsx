import { createFileRoute, useParams } from "@tanstack/react-router";
import { correctSearch, pageSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/p/$project/bricks` and `/p/$project/bricks/$brickId` (the selected brick, AD-2).
export const Route = createFileRoute("/p/$project/bricks")({
  validateSearch: pageSearchSchema,
  beforeLoad: correctSearch(pageSearchSchema),
  component: BricksRoute,
});

function BricksRoute() {
  const { project } = Route.useParams();
  const { brickId } = useParams({ strict: false });
  const search = Route.useSearch();
  return <StudioRoutePage nav="bricks" project={project} selection={brickId ? { kind: "brick", id: brickId } : null} search={search} />;
}
