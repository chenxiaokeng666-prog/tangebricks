import { FlowArrowIcon, GitForkIcon, HandTapIcon, LightningIcon, PaperPlaneTiltIcon, ShuffleIcon, WebhooksLogoIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { ReactNode } from "react";
import { CanvasBar, CanvasBarDivider, CanvasBarFact, CanvasReadOnly, CanvasSaveStatus, CanvasSwitcher } from "../../ui/canvas/canvas-bar.tsx";
import type { CanvasSaveState } from "../../ui/canvas/canvas-bar.tsx";
import { StepCard } from "../../ui/canvas/step-card.tsx";
import type { StepCardProps } from "../../ui/canvas/step-card.tsx";

// Story 9.1: the canvas components of src/ui/canvas (component-specs 17; DESIGN.md Step card, canvas toolbars), each in
// every state. Every cell carries `data-testid="gallery-canvas-<component>-<state>"` and `data-canvas-gallery-cell`, which
// e2e/gallery.spec.ts checks against its list.

function State({ component, state, label, children }: { component: string; state: string; label: string; children: ReactNode }) {
  return (
    <div data-testid={`gallery-canvas-${component}-${state}`} data-canvas-gallery-cell className="flex min-w-0 flex-col items-start gap-3 pb-10">
      <span className="type-caption text-text-muted">{label}</span>
      {children}
    </div>
  );
}

const BASE: Omit<StepCardProps, "stepId"> = {
  kind: "Logic",
  icon: GitForkIcon,
  name: "If balance is low",
  summary: "condition: balance < 50",
  inputs: ["in"],
  outputs: [{ id: "out" }],
};

const BRANCH = {
  outputs: [
    { id: "true", label: "yes" },
    { id: "false", label: "no" },
  ],
};

/** A step that renames in place, as the canvas does (one change per rename). */
function RenameDemo() {
  const [name, setName] = useState("Pick the invoice title");
  return <StepCard stepId="gallery-rename" {...BASE} kind="Data" icon={ShuffleIcon} name={name} summary="path: title" onRename={setName} />;
}

function SwitcherDemo({ state, readOnly }: { state: CanvasSaveState; readOnly?: boolean }) {
  const [current, setCurrent] = useState("wf-alert");
  return (
    <CanvasBar label="Workflow" className="w-full">
      <CanvasSwitcher
        heading="Workflows"
        prefix="Workflow: "
        icon={FlowArrowIcon}
        items={[
          { id: "wf-alert", name: "Low balance alert" },
          { id: "wf-billing", name: "Invoice billing flow" },
        ]}
        current={current}
        onSelect={setCurrent}
      />
      <CanvasBarFact icon={LightningIcon}>Event trigger</CanvasBarFact>
      <span className="flex-1" />
      {readOnly ? (
        <>
          <CanvasReadOnly reason="Viewers can't change this project. Ask an owner, admin or builder." />
          <CanvasBarDivider />
        </>
      ) : null}
      <span className="pr-1.5">
        <CanvasSaveStatus state={state} />
      </span>
    </CanvasBar>
  );
}

export function CanvasGallery() {
  return (
    <section aria-labelledby="gallery-canvas-heading" data-testid="gallery-canvas" className="mt-10">
      <h2 id="gallery-canvas-heading" className="type-h2">
        Canvas
      </h2>
      <p className="mt-1 type-caption text-text-secondary">
        The step card and the floating bar. The selected step is the one brand moment: lit, over a pool of light.
      </p>

      <div className="mt-4 grid grid-cols-3 gap-x-6 gap-y-4 rounded-md p-8 elev-1">
        <State component="step-card" state="default" label="Default">
          <StepCard stepId="gallery-default" {...BASE} />
        </State>
        <State component="step-card" state="selected" label="Selected (lit)">
          <StepCard stepId="gallery-selected" {...BASE} {...BRANCH} selected />
        </State>
        <State component="step-card" state="trigger" label="Trigger, no input">
          <StepCard stepId="gallery-trigger" kind="Trigger" icon={WebhooksLogoIcon} name="Invoice paid" inputs={[]} outputs={[{ id: "out" }]} />
        </State>
        <State component="step-card" state="branches" label="Branch outputs">
          <StepCard stepId="gallery-branches" {...BASE} {...BRANCH} />
        </State>
        <State component="step-card" state="succeeded" label="Last run ok">
          <StepCard stepId="gallery-succeeded" {...BASE} run={{ status: "succeeded" }} />
        </State>
        <State component="step-card" state="running" label="Running">
          <StepCard stepId="gallery-running" {...BASE} run={{ status: "running" }} />
        </State>
        <State component="step-card" state="failed" label="Failed">
          <StepCard
            stepId="gallery-failed"
            kind="Omnichannel outbound"
            icon={PaperPlaneTiltIcon}
            name="Send message"
            summary="to: user.email"
            inputs={["in"]}
            outputs={[{ id: "out" }]}
            run={{ status: "failed", detail: "The email provider refused the message: no sender address." }}
          />
        </State>
        <State component="step-card" state="issue" label="Needs a fix">
          <StepCard stepId="gallery-issue" {...BASE} issue="Choose the value to check." />
        </State>
        <State component="step-card" state="skipped" label="Skipped">
          <StepCard stepId="gallery-skipped" {...BASE} run={{ status: "skipped" }} />
        </State>
        <State component="step-card" state="review-added" label="Review: added, by an agent">
          <StepCard stepId="gallery-added" {...BASE} review="added" author={{ label: "Claude Code", agent: true }} />
        </State>
        <State component="step-card" state="review-changed" label="Review: changed, by a person">
          <StepCard stepId="gallery-changed" {...BASE} review="changed" author={{ label: "Priya", agent: false }} />
        </State>
        <State component="step-card" state="review-removed" label="Review: removed">
          <StepCard stepId="gallery-removed" {...BASE} review="removed" />
        </State>
        <State component="step-card" state="pinned" label="Pinned test output">
          <StepCard stepId="gallery-pinned" kind="Trigger" icon={HandTapIcon} name="Run by hand" inputs={[]} outputs={[{ id: "out" }]} pinned />
        </State>
        <State component="step-card" state="multi-selected" label="In a multi-selection">
          <StepCard stepId="gallery-multi" {...BASE} multiSelected />
        </State>
        <State component="step-card" state="long" label="Long name and summary">
          <StepCard
            stepId="gallery-long"
            {...BASE}
            name="If the workspace balance is lower than the warning threshold the owner set"
            summary="condition: workspace.balance < settings.walletWarningThreshold"
          />
        </State>
        <State component="step-card" state="rename" label="Rename: double-click the name, or F2">
          <RenameDemo />
        </State>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 rounded-md p-6 elev-1">
        <State component="canvas-bar" state="saved" label="Saved">
          <SwitcherDemo state="saved" />
        </State>
        <State component="canvas-bar" state="saving" label="Saving">
          <SwitcherDemo state="saving" />
        </State>
        <State component="canvas-bar" state="offline" label="Offline">
          <SwitcherDemo state="offline" />
        </State>
        <State component="canvas-bar" state="read-only" label="Read only (viewer)">
          <SwitcherDemo state="saved" readOnly />
        </State>
      </div>
    </section>
  );
}
