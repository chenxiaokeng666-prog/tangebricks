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

// Story 11.3 (EXPERIENCE.md Deploys, deploy plan sheet; Voice and Tone; epic decision 2026-12-09 on 'Token permissions
// 4/4'): the deploy plan sheet. Every check it words comes from an API answer; codes go through copy/errors.ts and
// copy/readiness.ts, never on their own.
export const PLAN_SHEET_COPY = {
  title: (env: string) => `Deploy to ${env}`,
  description: (env: string) => `What deploying the project's latest revision to ${env} creates, changes and removes, and what to fix first.`,
  loading: "Working out the deploy plan",
  countsLabel: "What this deploy changes",
  checksTitle: "Before you deploy",
  checksLabel: "Checks before you deploy",
  changesTitle: "What changes",
  planLabel: "The deploy plan",
  progressTitle: "Deploy",
  nothingListed: "The plan lists nothing here.",
  sqlNotStored: "The plan names this migration but doesn't carry its SQL.",
  facts: {
    environment: "Environment",
    revision: "Revision",
    live: "Live now",
    build: "Build",
    notDeployed: "Not deployed",
  },
  kinds: {
    appCode: "App code",
    database: "Database",
    migration: "Database change",
    queue: "Queue",
    workflow: "Workflow",
    schedule: "Schedule",
  },
  details: {
    newBuild: "a new build",
    newDatabase: "a new database",
    migrations: (n: number) => (n === 1 ? "1 database change" : `${n} database changes`),
    schedules: (n: number) => (n === 1 ? "1 schedule" : `${n} schedules`),
  },
  words: {
    ready: "Ready",
    needsFix: "Needs a fix",
    missing: "Missing",
    set: "Set",
    generated: "Made for you",
    optional: "Optional",
    blocked: "Blocked",
    working: "Working",
    neverChecked: "Not checked",
    expired: "Expired",
    revoked: "Revoked",
    unknown: "Unknown",
    review: "Review",
    nothing: "Nothing to do",
    checkFailed: "Check failed",
  },
  readinessOk: "Everything in the project is wired correctly.",
  secretPresent: (name: string, brick: string) => `The secret ${name} for the ${brick} brick is set.`,
  secretGenerated: (name: string, brick: string) => `Studio makes the secret ${name} for the ${brick} brick when it deploys.`,
  secretOptional: (name: string, brick: string) => `The ${brick} brick can use the secret ${name}. It runs without it.`,
  secretLabel: (name: string) => `Value of ${name}`,
  secretHelper: "Studio stores it encrypted and never shows it again.",
  secretSave: "Add secret",
  secretEmpty: "Type the secret's value first.",
  switchIdentity: "Switch to Better Auth",
  openFix: "Open it",
  token: {
    line: (account: string, last4: string) => `The Cloudflare token for ${account} (ending ${last4}) works.`,
    neverChecked: (account: string, last4: string) => `The Cloudflare token for ${account} (ending ${last4}) hasn't been checked yet.`,
    expired: (account: string, last4: string) => `The Cloudflare token for ${account} (ending ${last4}) has expired. Connect a new one in Connections.`,
    revoked: (account: string, last4: string) => `The Cloudflare token for ${account} (ending ${last4}) no longer works. Connect a new one in Connections.`,
    lastChecked: (age: string) => `Last checked ${age}`,
    lastGood: (age: string) => `Last worked ${age}`,
    noPermissions: (account: string, last4: string, labels: string[]) =>
      labels.length > 0
        ? `The Cloudflare token for ${account} (ending ${last4}) doesn't have the permissions Studio needs: ${labels.join(", ")}. Connect a token with them in Connections.`
        : `The Cloudflare token for ${account} (ending ${last4}) doesn't have the permissions Studio needs. Connect a token with them in Connections.`,
    globalKey: (account: string, last4: string) =>
      `The Cloudflare key for ${account} (ending ${last4}) is a Global API Key, which Studio doesn't deploy with. Connect a scoped API token in Connections.`,
    notListed: "Studio can't find the Cloudflare token this environment deploys with. Connect your account again in Connections.",
    loadFailed: "Studio couldn't load the Cloudflare token's last check.",
    recheck: "Re-check",
    retry: "Try again",
  },
  upgrades: (n: number) =>
    n === 1 ? "This deploy upgrades 1 brick. Its review is in the full plan." : `This deploy upgrades ${n} bricks. Their review is in the full plan.`,
  fullPlan: {
    majorTitle: "This deploy includes a major brick upgrade.",
    majorBody: "Read what changes and acknowledge it in the full plan, then deploy from there.",
    destructiveTitle: "This deploy deletes data.",
    destructiveBody: "Read what will be lost and confirm it in the full plan, then deploy from there.",
    action: "Open the full plan",
    reason: "This deploy needs the full plan",
  },
  planAgainReason: "The last deploy didn't finish. Plan again before you deploy",
  noop: (env: string, rev: number) => `${env} already runs revision r${rev}. There's nothing new to deploy.`,
  noopReason: "Nothing new to deploy",
  blockedReason: "Fix the checks marked Blocked or Missing to deploy",
  loadingReason: "The plan is still loading",
  deployingReason: "The deploy is running",
  readyReason: (env: string, rev: number | null) => (rev !== null ? `Deploys revision r${rev} to ${env}.` : `Deploys the latest revision to ${env}.`),
  cancel: "Cancel",
  close: "Close",
  planAgain: "Plan again",
  sandbox: {
    noPlan: (rev: number | null) =>
      rev !== null
        ? `A sandbox deploy builds revision r${rev} as it is, on Studio's account. Studio doesn't plan sandbox deploys, so there's no list of changes.`
        : "A sandbox deploy builds the latest revision as it is, on Studio's account. Studio doesn't plan sandbox deploys, so there's no list of changes.",
    runningSentence: "Studio builds your app and starts it in the sandbox.",
    doneSentence: (rev: number) => `Revision r${rev} runs in the sandbox.`,
  },
  progress: {
    label: (env: string) => `Deploy to ${env}`,
    runningTitle: (env: string) => `Deploy to ${env}`,
    runningSentence: (env: string) => `Studio builds your app and sends it to ${env} on your Cloudflare account.`,
    failedTitle: (env: string) => `Deploy to ${env}`,
    done: (env: string, rev: number) => `${env} now runs revision r${rev}.`,
    noChanges: (env: string, rev: number) => `${env} already ran revision r${rev}, so nothing changed.`,
  },
  /** A deploy step's title, by the kind of thing it touched. */
  stepTitles: {
    token: "Check the Cloudflare token",
    d1: "Set up the database",
    migration: "Change the database",
    queue: "Set up a queue",
    worker: "Upload your app",
    workflow: "Set up a workflow",
    graph: "Load your workflows",
  } as Record<string, string>,
  stepActions: {
    create: "Created",
    update: "Updated",
    hot_apply: "Updated without a new upload",
    noop: "Already up to date",
    verify: "Checked",
  } as Record<string, string>,
} as const;
