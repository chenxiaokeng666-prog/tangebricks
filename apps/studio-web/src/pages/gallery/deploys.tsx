import { ArrowCounterClockwiseIcon, FlaskIcon, GlobeIcon, RocketLaunchIcon, TestTubeIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { ReactNode } from "react";
import { EnvironmentCard } from "../../ui/environment-card.tsx";

// Story 11.1: the environment card (component-specs 9; EXPERIENCE.md Deploys) in every state. Every cell carries
// `data-testid="gallery-deploys-<component>-<state>"` and `data-deploys-gallery-cell`, which e2e/gallery.spec.ts checks
// against its list.

function State({ component, state, label, children }: { component: string; state: string; label: string; children: ReactNode }) {
  return (
    <div data-testid={`gallery-deploys-${component}-${state}`} data-deploys-gallery-cell className="flex min-w-0 flex-col items-stretch gap-2">
      <span className="type-caption text-text-muted">{label}</span>
      {children}
    </div>
  );
}

const noop = () => undefined;

export function DeploysGallery() {
  const [selected, setSelected] = useState(true);
  return (
    <section aria-labelledby="gallery-deploys-heading" data-testid="gallery-deploys" className="mt-10">
      <h2 id="gallery-deploys-heading" className="type-h2">
        Deploys
      </h2>
      <p className="mt-1 type-body text-text-secondary">
        Environment cards. Health is a dot and a word, the revision is in large mono, and the environment shown is lit.
      </p>
      <div className="mt-4 grid min-w-0 grid-cols-3 gap-4">
        <State component="environment-card" state="healthy" label="Healthy, selected, with actions">
          <EnvironmentCard
            name="Production"
            purpose="What your users use."
            icon={GlobeIcon}
            health={{ status: "ok", word: "Healthy" }}
            revision="r42"
            live
            revisionLabel="Revision"
            meta={["Deployed 5 min ago", "Up to date"]}
            selected={selected}
            onOpen={() => setSelected(!selected)}
            actions={[
              { label: "Deploy to Production", icon: RocketLaunchIcon, onClick: noop },
              { label: "Roll back", icon: ArrowCounterClockwiseIcon, onClick: noop },
            ]}
          />
        </State>
        <State component="environment-card" state="degraded" label="Degraded, behind">
          <EnvironmentCard
            name="Preview"
            purpose="Where you try changes before production."
            icon={TestTubeIcon}
            health={{ status: "warn", word: "Degraded" }}
            revision="r45"
            live
            revisionLabel="Revision"
            meta={["Deployed 2 h ago", "3 changes not live"]}
            onOpen={noop}
            actions={[{ label: "Deploy to Preview", icon: RocketLaunchIcon, onClick: noop }]}
          />
        </State>
        <State component="environment-card" state="failing" label="Failing">
          <EnvironmentCard
            name="Production"
            icon={GlobeIcon}
            health={{ status: "danger", word: "Failing" }}
            revision="r40"
            live
            revisionLabel="Revision"
            meta={["Deployed 1 d ago"]}
            onOpen={noop}
          />
        </State>
        <State component="environment-card" state="not-deployed" label="Not deployed">
          <EnvironmentCard
            name="Preview"
            purpose="Where you try changes before production."
            icon={TestTubeIcon}
            health={{ status: "neutral", word: "Not deployed" }}
            revision="None"
            live={false}
            revisionLabel="Revision"
            meta={["Nothing is deployed here yet."]}
            onOpen={noop}
            actions={[{ label: "Deploy to Preview", icon: RocketLaunchIcon, onClick: noop }]}
          />
        </State>
        <State component="environment-card" state="sandbox" label="Sandbox, running">
          <EnvironmentCard
            name="Sandbox"
            purpose="A free trial run, on Studio's account for 7 days."
            icon={FlaskIcon}
            health={{ status: "ok", word: "Running" }}
            revision="r12"
            live
            revisionLabel="Revision"
            meta={["Expires in 6 days"]}
            onOpen={noop}
          />
        </State>
        <State component="environment-card" state="busy" label="Action disabled, with its reason">
          <EnvironmentCard
            name="Production"
            icon={GlobeIcon}
            health={{ status: "neutral", word: "Health unknown" }}
            revision="r7"
            live
            revisionLabel="Revision"
            meta={["Deployed 3 d ago"]}
            onOpen={noop}
            actions={[{ label: "Deploy to Production", icon: RocketLaunchIcon, onClick: noop, disabledReason: "A deploy is running." }]}
          />
        </State>
      </div>
    </section>
  );
}
