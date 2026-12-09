import { MONITOR_COPY } from "../../copy/monitor.ts";
import { Link } from "../../ui/link.tsx";

// Story 11.6: Monitor's Runs tab. Story 11.7 fills it with the runs list (filters in the URL, a run's replay); until then
// it says where runs are listed today and links there.

/** `carried`: the environment and the suggested change under review, kept as every page-to-page link keeps them. */
export function RunsTab({ project, carried }: { project: string; carried: { env?: string; proposal?: string } }) {
  return (
    <div data-testid="monitor-tab-panel-runs" className="flex min-w-0 flex-col items-start gap-2 rounded-md p-4 elev-1">
      <p className="type-body text-text-secondary">{MONITOR_COPY.runsSoon}</p>
      <Link to="/p/$project/workflows" params={{ project }} search={{ ...carried, drawer: "runs" }}>
        {MONITOR_COPY.openRuns}
      </Link>
    </div>
  );
}
