import { MONITOR_COPY } from "../../copy/monitor.ts";
import { Link } from "../../ui/link.tsx";

// Story 11.6: Monitor's Logs tab. Story 11.8 fills it with the stored structured logs (today's filters in the URL); until
// then it says where the logs show today and links there.

/** `carried`: the environment and the suggested change under review, kept as every page-to-page link keeps them. */
export function LogsTab({ project, carried }: { project: string; carried: { env?: string; proposal?: string } }) {
  return (
    <div data-testid="monitor-tab-panel-logs" className="flex min-w-0 flex-col items-start gap-2 rounded-md p-4 elev-1">
      <p className="type-body text-text-secondary">{MONITOR_COPY.logsSoon}</p>
      <Link to="/p/$project/workflows" params={{ project }} search={{ ...carried, drawer: "logs" }}>
        {MONITOR_COPY.openLogs}
      </Link>
    </div>
  );
}
