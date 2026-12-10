// Story 12.1: the phone frame's words (EXPERIENCE.md Form factor: the phone is read-only; a page made for a larger screen
// says so and gives its link).

export const PHONE_COPY = {
  tabsLabel: "Project pages",
  accountLabel: (name: string) => `Account: ${name}`,
  signOut: "Sign out",
  openOnDesktopTitle: "Open on desktop",
  /** A page made for a larger screen. */
  openOnDesktopBody: (page: string) => `${page} is made for a larger screen. Open this link on a computer to use it.`,
  /** One of the four phone tabs whose phone page has not landed yet (review of #230, M1). */
  comingToPhoneTitle: (page: string) => `${page} is coming to the phone`,
  comingToPhoneBody: (page: string) => `You can use ${page} on a computer now. Open this link there.`,
  linkLabel: "Link to this page",
  noProject: "No project yet",
  noProjectBody: "Creating a project is made for a larger screen. Open Studio on a computer to start your first project.",
  useDesktop: "Use desktop view",
  phoneView: "Phone view",
} as const;

/** Story 12.10: the phone's workflow pages (a list, then one workflow's steps, read-only). */
export const PHONE_WORKFLOWS_COPY = {
  title: "Workflows",
  listLabel: "Workflows in this project",
  loading: "Loading the workflows",
  emptyTitle: "No workflows yet.",
  emptyBody: "Workflows are built on a computer. Once one exists, its steps show here.",
  stepCount: (n: number) => (n === 1 ? "1 step" : `${n} steps`),
  back: "Back to Workflows",
  stepsLabel: (name: string) => `Steps of ${name}`,
  trigger: "Trigger",
  joins: (name: string) => `Continues at ${name}, listed above`,
  unconnected: "Not connected to the trigger",
  noSteps: "This workflow has no steps yet.",
  missingTitle: "This workflow no longer exists.",
  missingBody: "It may have been deleted or renamed. Go back to Workflows for the others.",
  builtIn: "Built-in",
  readOnly: "To change or test this workflow, open this link on a computer.",
  lastRun: (env: string, status: string, age: string) => `Last run in ${env}: ${status}, ${age}`,
  noRuns: (env: string) => `No runs in ${env} yet.`,
  runsFailed: "The last run couldn't be checked.",
  runStatus: { queued: "Queued", running: "Running", succeeded: "Succeeded", failed: "Failed" } as Record<string, string>,
  stepStatus: { queued: "Queued", running: "Running", succeeded: "Ran", failed: "Failed", skipped: "Skipped" } as Record<string, string>,
} as const;
