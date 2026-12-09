import { useState } from "react";
import type { ReactNode } from "react";
import { HealthCard } from "../../ui/health-card.tsx";
import { TabBar } from "../../ui/tabs.tsx";

// Story 11.6: the health card (EXPERIENCE.md Monitor) in every state, and the tab bar that sits under content. Every cell
// carries `data-testid="gallery-monitor-<component>-<state>"` and `data-monitor-gallery-cell`, which e2e/gallery.spec.ts
// checks against its list.

function State({ component, state, label, children }: { component: string; state: string; label: string; children: ReactNode }) {
  return (
    <div data-testid={`gallery-monitor-${component}-${state}`} data-monitor-gallery-cell className="flex min-w-0 flex-col items-stretch gap-2">
      <span className="type-caption text-text-muted">{label}</span>
      {children}
    </div>
  );
}

const TABS = [
  { value: "runs", label: "Runs" },
  { value: "logs", label: "Logs" },
  { value: "failing", label: "Failing" },
];

export function MonitorGallery() {
  const [tab, setTab] = useState("runs");
  return (
    <section aria-labelledby="gallery-monitor-heading" data-testid="gallery-monitor" className="mt-10">
      <h2 id="gallery-monitor-heading" className="type-h2">
        Monitor
      </h2>
      <p className="mt-1 type-body text-text-secondary">
        Health cards. The plain name comes first and the technical term second, the value is in large mono, and a state is a dot and a word.
      </p>
      <div className="mt-4 grid min-w-0 grid-cols-3 gap-4">
        <State component="health-card" state="plain" label="A count, no state">
          <HealthCard title="Requests" value="12,480" detail="8.7 a minute on average" />
        </State>
        <State component="health-card" state="ok" label="With a unit and an ok state">
          <HealthCard title="Server errors" term="5xx" value="0" detail="0% of requests" status={{ status: "ok", word: "None" }} />
        </State>
        <State component="health-card" state="warn" label="Warn">
          <HealthCard title="Queues" value="18" unit="waiting" detail="1 queue · 2 failed messages" status={{ status: "warn", word: "Failed messages" }} />
        </State>
        <State component="health-card" state="danger" label="Danger">
          <HealthCard title="Workflow failures" value="4" detail="of 12 runs" status={{ status: "danger", word: "Failing" }} />
        </State>
        <State component="health-card" state="quiet" label="Nothing to measure yet">
          <HealthCard title="Response time" term="p95" value="0" unit="ms" detail="No requests in this window" quiet />
        </State>
        <State component="health-card" state="loading" label="Loading">
          <HealthCard title="Database" value="" loading />
        </State>
      </div>
      <div className="mt-4">
        <State component="tab-bar" state="default" label="Tab bar under content, with its panel">
          <TabBar
            label="Monitor views"
            items={TABS}
            value={tab}
            onValueChange={setTab}
            panel={<p className="type-body text-text-secondary">The {TABS.find((t) => t.value === tab)?.label} tab's content.</p>}
          />
        </State>
      </div>
    </section>
  );
}
