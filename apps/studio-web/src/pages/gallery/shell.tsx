import { useState } from "react";
import type { ReactNode } from "react";
import type { ProjectDeployEnvironmentRecord, StudioSandboxSummaryPayload } from "../../api.ts";
import { EnvironmentChip } from "../../shell/environment-chip.tsx";
import { ProjectSwitcher } from "../../shell/project-switcher.tsx";
import { AccountMenu, TopBar } from "../../shell/top-bar.tsx";
import { EnvironmentSwitcher } from "../../ui/environment-switcher.tsx";
import type { EnvironmentId, EnvironmentOption } from "../../ui/environment-switcher.tsx";

// The shell of story 7.7 (EXPERIENCE.md Shell; component-specs 7 and 20): the top bar and the environment switcher,
// each in every state. Every cell carries `data-testid="gallery-shell-<component>-<state>"`, which e2e/top-bar.spec.ts
// checks against its list of states. Sample data held in this file: no store, router or API.

type Env = Pick<ProjectDeployEnvironmentRecord, "envName" | "deployedRev" | "driftReport">;

const ENVIRONMENTS: Env[] = [
  { envName: "preview", deployedRev: 9 },
  { envName: "production", deployedRev: 7 },
];

const SANDBOX: StudioSandboxSummaryPayload = {
  sandboxId: "sbx_sample",
  projectId: "invoice-intake",
  orgId: "org_sample",
  status: "active",
  previewUrl: "https://invoice-intake.sandbox.example.dev",
  buildHash: "0".repeat(64),
  codeHash: "c",
  graphHash: "g",
  revision: 11,
  createdAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2026-12-08T00:00:00.000Z",
  remainingDays: 5,
  dailyRequestCount: 120,
  dailyRequestLimit: 1000,
  d1RowCount: 40,
  d1RowLimit: 5000,
};

const OPTIONS: EnvironmentOption[] = [
  { id: "preview", name: "Preview", status: "warn", state: "Live at r9, 3 changes not live yet" },
  { id: "production", name: "Production", status: "warn", state: "Live at r7, 5 changes not live yet" },
  { id: "sandbox", name: "Sandbox", status: "neutral", state: "Not running" },
];

const PROJECTS = ["invoice-intake", "billing-portal", "support-inbox"];
const ORGS = [
  { id: "org_sample", name: "Sample Labs", role: "Owner" },
  { id: "org_partner", name: "Partner Co", role: "Viewer" },
];

function State({ component, state, label, wide, children }: { component: string; state: string; label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div
      data-testid={`gallery-shell-${component}-${state}`}
      className={wide ? "col-span-3 flex min-w-0 flex-col gap-2" : "flex min-w-0 flex-col items-start gap-2"}
    >
      <span className="type-caption text-text-muted">{label}</span>
      {children}
    </div>
  );
}

/** A switcher in one state; picking another environment shows it, as the URL would. */
function Switcher({
  initial,
  liveRevision,
  changes,
  status,
}: {
  initial: EnvironmentId;
  liveRevision: number | null;
  changes: string;
  status: "ok" | "warn" | "neutral";
}) {
  const [value, setValue] = useState<EnvironmentId>(initial);
  return <EnvironmentSwitcher environments={OPTIONS} value={value} onValueChange={setValue} liveRevision={liveRevision} changes={changes} status={status} />;
}

/** The environment chip with every signal its menu holds: a sandbox, a major upgrade, drift and 3 issues. */
function ChipWithSignals({ calm }: { calm?: boolean }) {
  const [env, setEnv] = useState<EnvironmentId>("preview");
  const [issuesOpen, setIssuesOpen] = useState(false);
  const noop = () => undefined;
  return (
    <EnvironmentChip
      selected={env}
      onSelect={setEnv}
      environments={calm ? [{ envName: "preview", deployedRev: 12 }] : ENVIRONMENTS}
      sandbox={calm ? null : SANDBOX}
      upgrade={calm ? null : { label: "Upgrade available (major)", title: "audit-trail 1.3.1 → 2.0.0 (major)", major: true, kind: "major" }}
      currentRevision={12}
      ready={Boolean(calm)}
      issueCount={calm ? 0 : 3}
      issuesOpen={issuesOpen}
      onOpenUpgrades={noop}
      onOpenDrift={noop}
      onOpenHistory={noop}
      onToggleIssues={() => setIssuesOpen((open) => !open)}
      onMoveToByoc={noop}
    />
  );
}

function SampleTopBar({ viewer, loading }: { viewer?: boolean; loading?: boolean }) {
  const [project, setProject] = useState(PROJECTS[0]!);
  const [org, setOrg] = useState(viewer ? "org_partner" : "org_sample");
  return (
    <TopBar
      projectSwitcher={
        <ProjectSwitcher
          projects={PROJECTS}
          current={project}
          onSelect={setProject}
          onNewProject={() => undefined}
          newProjectDisabledReason={viewer ? "Viewers can't create projects" : undefined}
        />
      }
      environment={<ChipWithSignals />}
      onOpenSearch={() => undefined}
      onDeploy={() => undefined}
      deployDisabledReason={viewer ? "Viewers can't deploy" : loading ? "The project is still loading" : undefined}
      account={<AccountMenu userName="Sample User" orgs={ORGS} activeOrgId={org} onSwitchOrg={setOrg} />}
    />
  );
}

export function ShellGallery() {
  return (
    <>
      <section aria-labelledby="gallery-shell-topbar-heading" data-testid="gallery-shell-topbar" className="mt-10">
        <h2 id="gallery-shell-topbar-heading" className="type-h2">
          Top bar
        </h2>
        <p className="mt-1 type-caption text-text-secondary">
          52px, translucent black. Brand, project switcher, environment chip, search, Deploy and the account menu, on one line.
        </p>
        <div className="mt-4 flex flex-col gap-6">
          <State component="topbar" state="default" label="Builder" wide>
            <SampleTopBar />
          </State>
          <State component="topbar" state="viewer" label="Viewer: Deploy and New project say why" wide>
            <SampleTopBar viewer />
          </State>
          <State component="topbar" state="loading" label="Project still loading" wide>
            <SampleTopBar loading />
          </State>
        </div>
      </section>

      <section aria-labelledby="gallery-shell-env-heading" data-testid="gallery-shell-environment" className="mt-10">
        <h2 id="gallery-shell-env-heading" className="type-h2">
          Environment switcher
        </h2>
        <p className="mt-1 type-caption text-text-secondary">
          The environment, its live revision and what is not live yet. Its menu lists each environment with its state.
        </p>
        <div className="mt-4 grid grid-cols-3 gap-6 rounded-md p-6 elev-1">
          <State component="environment" state="changes" label="Changes not live">
            <Switcher initial="preview" liveRevision={9} changes="3 changes not live yet" status="warn" />
          </State>
          <State component="environment" state="up-to-date" label="Up to date">
            <Switcher initial="production" liveRevision={12} changes="Up to date" status="ok" />
          </State>
          <State component="environment" state="not-deployed" label="Not deployed">
            <Switcher initial="sandbox" liveRevision={null} changes="Not deployed" status="neutral" />
          </State>
          <State component="environment" state="truncated" label="Narrow: cut off, full text in a tooltip">
            <div className="flex w-48 min-w-0">
              <Switcher initial="production" liveRevision={1284} changes="128 changes not live yet" status="warn" />
            </div>
          </State>
          <State component="environment" state="signals" label="With every signal in its menu">
            <ChipWithSignals />
          </State>
          <State component="environment" state="calm" label="Nothing to report: calm lines">
            <ChipWithSignals calm />
          </State>
        </div>
      </section>
    </>
  );
}
