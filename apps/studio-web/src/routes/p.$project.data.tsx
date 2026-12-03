import { createFileRoute, useParams } from "@tanstack/react-router";
import { correctSearch, dataSearchSchema } from "../navigation.ts";
import { StudioRoutePage } from "../pages/_shared/studio-route.tsx";

// `/p/$project/data` and `/p/$project/data/$table` (the selected data table, AD-2). Search: `tab` (schema, browser,
// ledger) and the data browser's `env`, `ws` (workspace) and `browse` (table).
export const Route = createFileRoute("/p/$project/data")({
  validateSearch: dataSearchSchema,
  beforeLoad: correctSearch(dataSearchSchema),
  component: DataRoute,
});

function DataRoute() {
  const { project } = Route.useParams();
  const { table } = useParams({ strict: false });
  const search = Route.useSearch();
  return <StudioRoutePage nav="data" project={project} selection={table ? { kind: "entity", id: table } : null} search={search} />;
}
