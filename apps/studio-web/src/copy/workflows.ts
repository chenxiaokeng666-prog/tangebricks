// Story 9.1 (AD-10; EXPERIENCE.md Voice and Tone, Workflows): the plain words of the Workflows page. "Step", not
// "node"; sentence case; every empty or missing state says what to do next.

/** The kind line on a step card: the step picker's groups (the epic's 2026-12-07 decision). */
export const STEP_KIND = {
  trigger: "Trigger",
  logic: "Logic",
  data: "Data",
  apps: "Apps",
  brick: "Brick",
  step: "Step",
} as const;

/** A branch output's label under its port: yes and no for a true/false branch, else the port's own label. */
export function stepOutputLabel(id: string, label: string | undefined): string {
  const key = id.toLowerCase();
  if (key === "true" || key === "yes") return "yes";
  if (key === "false" || key === "no") return "no";
  const text = (label ?? id).trim();
  return text ? text[0]!.toLowerCase() + text.slice(1) : id;
}

/** The trigger tag in the canvas bar, by the workflow's trigger kind (a workflow without one starts by hand). */
export function triggerTagText(kind: string | undefined): string {
  switch (kind ?? "manual") {
    case "manual":
      return "Manual trigger";
    case "webhook":
      return "Webhook trigger";
    case "schedule":
    case "cron":
      return "Schedule trigger";
    case "queue":
      return "Queue trigger";
    case "event":
    case "brick_event":
      return "Event trigger";
    default:
      return "Trigger";
  }
}

export const WORKFLOWS_COPY = {
  barLabel: "Workflow",
  switcherHeading: "Workflows",
  switcherPrefix: "Workflow: ",
  loading: "Loading the workflows",
  emptyTitle: "Workflows run your backend's steps when something happens.",
  emptyBody: "A workflow starts from a trigger, such as a webhook or a schedule, and runs its steps in order. Start one and add its trigger.",
  emptyAction: "New workflow",
  missingTitle: "This workflow doesn't exist.",
  missingBody: (name: string) => `It may have been deleted or renamed. ${name} is the project's first workflow.`,
  missingAction: (name: string) => `Open ${name}`,
  // Story 9.4: renaming the workflow from the switcher, as one change.
  rename: "Rename workflow",
  renameField: "Workflow name",
  renameSummary: (name: string) => `Rename workflow to ${name}`,
  renameDuringReplay: "Exit the replay to rename this workflow.",
  renameDuringCompare: "Exit compare to rename this workflow.",
  renameBusy: "Another change is still saving. Press Enter again once it's saved.",
  // Story 9.5: a new workflow, from the switcher, as one change; it opens on 'Choose a trigger'.
  newWorkflow: "New workflow",
  newWorkflowName: (n: number) => `Workflow ${n}`,
  newWorkflowSummary: (name: string) => `Create workflow ${name}`,
  newWorkflowDuringReplay: "Exit the replay to start a new workflow.",
  newWorkflowDuringCompare: "Exit compare to start a new workflow.",
} as const;

/** The trigger kinds 'Choose a trigger' offers, in order. */
export const TRIGGER_KINDS = ["manual", "webhook", "schedule", "queue", "event"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

// Story 9.5 (EXPERIENCE.md Workflows: an empty workflow shows 'Choose a trigger', with the 5 trigger kinds explained;
// the card teaches what a step is and that later steps use the data the trigger brings).
export const TRIGGER_CHOOSER_COPY = {
  title: "Choose a trigger",
  body: "A workflow starts with a trigger step. The steps after it can use the data the trigger brings.",
  label: "Trigger kinds",
  changeTitle: "Change the trigger",
  changeBody: "The trigger step is replaced; the steps after it stay connected.",
  changeLabel: (tag: string) => `${tag}. Change the trigger`,
  current: "Current",
  kinds: {
    manual: { name: "Manual", line: "Starts when you press Test, or when your app calls it." },
    webhook: { name: "Webhook", line: "Starts when another service sends a request to its URL." },
    schedule: { name: "Schedule", line: "Starts on a timer, such as every hour." },
    queue: { name: "Queue", line: "Starts once for each message on its queue. Nothing sends queue messages to a workflow yet." },
    event: { name: "Event", line: "Starts when one of your bricks reports something, such as a new record." },
  } satisfies Record<TriggerKind, { name: string; line: string }>,
  stepLabel: {
    manual: "Manual trigger",
    queue: "Queue trigger",
  },
  eventsHeading: "Events your bricks declare",
  eventsLabel: "Events",
  eventsEmpty: "None of this project's bricks declare an event yet. Turn on a brick that does, on Bricks.",
  back: "All trigger kinds",
  summary: (tag: string) => `Start with a ${tag.toLowerCase()}`.replace(/^Start with a ([aeiou])/, "Start with an $1"),
  duringReplay: "Exit the replay to change the trigger.",
  duringCompare: "Exit compare to change the trigger.",
} as const;
