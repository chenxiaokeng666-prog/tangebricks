import { Suspense, lazy } from "react";
import { WORKFLOWS_COPY } from "../../copy/workflows.ts";
import { Loading, Skeleton } from "../../ui/skeleton.tsx";

// Story 12.10: the Workflows page holds the canvas (React Flow), so it loads in its own chunk, the first time a desktop
// Workflows page shows. Every other page, and the whole phone frame (whose workflow pages are read-only step lists,
// src/phone/workflows), never loads React Flow's code. While the chunk loads, the page's own loading state shows.

const WorkflowsPage = lazy(() => import("./index.tsx").then((module) => ({ default: module.WorkflowsPage })));

function WorkflowsChunkLoading() {
  return (
    <div data-testid="workflows-page" data-state="loading" className="flex min-w-0 flex-col gap-4">
      <Loading label={WORKFLOWS_COPY.loading}>
        <Skeleton shape="control" className="w-full" />
        <Skeleton shape="row" className="w-1/2" />
        <Skeleton shape="row" className="w-1/3" />
        <Skeleton shape="row" className="w-1/2" />
      </Loading>
    </div>
  );
}

/** The Workflows page, loaded on first use (see above). */
export function LazyWorkflowsPage({ workflowId }: { workflowId: string | null }) {
  return (
    <Suspense fallback={<WorkflowsChunkLoading />}>
      <WorkflowsPage workflowId={workflowId} />
    </Suspense>
  );
}
