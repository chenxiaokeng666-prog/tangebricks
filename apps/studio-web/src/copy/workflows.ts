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

// Story 9.6 (EXPERIENCE.md Workflows; component-specs 18; the epic's 2026-12-07 decisions): the step picker at the '+'
// under an output. A step from a brick that is off says 'Turn on first' and links to the brick on Bricks (the turn-on
// sheet comes with story 9.11); an app step with no connection asks for its key in place.
export const STEP_PICKER_COPY = {
  label: (step: string, output?: string) => (output ? `Add a step after ${step}: ${output}` : `Add a step after ${step}`),
  search: "Search steps",
  searchLabel: "Steps",
  empty: (query: string) => `No step matches “${query}”. Try another word, such as if, email or http.`,
  groups: {
    logic: "Logic",
    data: "Data",
    bricks: "Your bricks",
    apps: "Apps",
  },
  hints: { move: "move", add: "add", close: "close" },
  offMark: "Turn on first",
  offReason: (brick: string) => `${brick} is off. Turn it on to use this step; it adds the brick's steps, tables and routes.`,
  offAction: (brick: string) => `Turn on ${brick} on Bricks`,
  summary: (step: string, after: string) => `Add ${step} after ${after}`,
  cantConnect: (step: string, reason: string) => `${step} can't follow this output. ${reason}`,
  connectTitle: (app: string) => `Connect ${app}`,
  connectBody: (app: string, step: string) => `${step} was added. It needs a ${app} key to run: paste one to save it as a secret and use it for this step.`,
  connectField: (app: string) => `${app} key`,
  connectHelper: "Saved encrypted. Studio never shows it again.",
  connectHandle: "Secret name",
  connectEmpty: (app: string) => `Paste a ${app} key, or skip and connect it later from the step's settings.`,
  connect: "Connect",
  connectSkip: "Skip for now",
  connectBusy: "Saving",
} as const;
