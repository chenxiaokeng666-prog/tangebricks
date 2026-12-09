import { MONITOR_COPY } from "../../copy/monitor.ts";

// Story 11.6: Monitor's Failing tab. Story 11.7 fills it with the failing workflows from the health summary and the failed
// runs; until then it says where the failures are counted today.

export function FailingTab() {
  return (
    <div data-testid="monitor-tab-panel-failing" className="flex min-w-0 flex-col items-start gap-2 rounded-md p-4 elev-1">
      <p className="type-body text-text-secondary">{MONITOR_COPY.failingSoon}</p>
    </div>
  );
}
