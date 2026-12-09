// Story 11.1 (AD-10; EXPERIENCE.md Voice and Tone, Deploys): the plain words of the Deploys page, its environment cards
// and its deploy history. Sentence case; health is a dot and a word; every empty state says what to do next.

/** The environments, by their id (the URL keeps the id). */
const ENVIRONMENT_NAMES = { production: "Production", preview: "Preview", sandbox: "Sandbox" } as const;

/** The words an environment card's health dot carries. */
export const HEALTH_WORDS = {
  healthy: "Healthy",
  quiet: "No traffic yet",
  degraded: "Degraded",
  failing: "Failing",
  unknown: "Health unknown",
  checking: "Checking health",
  "not-deployed": "Not deployed",
  running: "Running",
  expired: "Expired",
  moved: "Moved to your account",
} as const;

export const DEPLOYS_COPY = {
  title: "Deploys",
  description: "Where your app runs: each environment, what it runs, how it's doing, and every deploy to it.",
  loading: "Loading the environments",
  environmentsLabel: "Environments",
  /** What each environment is for, under its name. */
  purpose: {
    production: "What your users use.",
    preview: "Where you try changes before production.",
    sandbox: "A free trial run, on Studio's account for 7 days.",
  },
  noRevision: "None",
  revisionLabel: "Revision",
  revision: (rev: number) => `r${rev}`,
  deployed: (age: string) => `Deployed ${age}`,
  changesNotLive: (n: number) => (n === 1 ? "1 change not live" : `${n} changes not live`),
  upToDate: "Up to date",
  notDeployedMeta: "Nothing is deployed here yet.",
  sandboxExpires: (days: number) => (days <= 0 ? "Expires today" : days === 1 ? "Expires in 1 day" : `Expires in ${days} days`),
  sandboxExpired: "Its 7 days are over. Try your app again from Overview.",
  sandboxMoved: "It now runs on your own Cloudflare account.",
  sandboxTry: "Try your app from Overview to start one.",
  deploy: (env: string) => `Deploy to ${env}`,
  rollBack: "Roll back",
  rollBackTo: "Roll back to this",
  readOnly: (reason: string) => reason,
  partialTitle: (names: string[]) => (names.length === 1 ? `${names[0]}'s health didn't load.` : `${names.join(" and ")} health didn't load.`),
  partialBody: "The cards show the rest. Their health shows as unknown until it loads.",
  retry: "Try again",
  history: {
    label: (env: string) => `${env} deploy history`,
    heading: (env: string) => `${env} deploys`,
    version: "Version",
    revision: "Revision",
    action: "What happened",
    status: "Result",
    by: "By",
    when: "When",
    live: "Live",
    rolledBack: "Rollback",
    you: "You",
    emptyTitle: (env: string) => `Nothing has been deployed to ${env} yet.`,
    emptyBody:
      "An environment is a separate copy of your app with its own data. Deploying sends the project's latest revision there, and every deploy shows up here.",
    sandboxEmptyTitle: "The sandbox hasn't run yet.",
    sandboxEmptyBody: "The sandbox is a free copy of your app on Studio's account. Try your app from Overview to start one.",
    sandboxNote: "The sandbox keeps only its latest deploy.",
    openOverview: "Go to Overview",
  },
  /** Deploy history actions, as the API names them. */
  actions: {
    deploy: "Deploy",
    create: "Deploy",
    update: "Deploy",
    promote: "Promote",
    rollback: "Rollback",
    sandbox_deploy: "Sandbox deploy",
    promote_to_byoc: "Moved to your account",
  } as Record<string, string>,
  results: {
    succeeded: "Succeeded",
    success: "Succeeded",
    live: "Live",
    failed: "Failed",
    running: "Running",
    pending: "Waiting",
  } as Record<string, string>,
} as const;

/** The plain name of an environment id. */
export function environmentName(env: "production" | "preview" | "sandbox"): string {
  return ENVIRONMENT_NAMES[env];
}
