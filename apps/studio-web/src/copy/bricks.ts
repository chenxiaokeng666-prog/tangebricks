// Story 10.1 (AD-10; EXPERIENCE.md Voice and Tone, Bricks): the plain words of the Bricks page and its brick cards.
// Sentence case; states are words (On, Needs setup, Off); every empty state says what to do next.

/** The category chips and group headings, by the catalog's category id (the URL keeps the id). */
const BRICK_CATEGORY_NAMES: Record<string, string> = {
  identity: "Accounts",
  billing: "Money",
  data: "Data",
  automation: "Automation",
  communication: "Messaging",
  ai: "AI",
  developer: "Developer tools",
  governance: "Governance",
  apps: "Apps",
};

/** A category's plain name; an unknown id shows as it is, with its first letter raised. */
export function brickCategoryName(id: string): string {
  return BRICK_CATEGORY_NAMES[id] ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id);
}

/** The words a brick card shows. */
export const BRICK_CARD_COPY = {
  state: {
    on: "On",
    "needs-setup": "Needs setup",
    off: "Off",
  },
  maturity: {
    production: "Production",
    beta: "Beta",
    experimental: "Experimental",
    unverified: "Unverified",
  },
  review: {
    added: "Added",
    changed: "Changed",
    removed: "Removed",
  },
  version: (version: string) => `v${version}`,
} as const;

export const BRICKS_COPY = {
  title: "Bricks",
  description: "Ready-made, tested backend parts. Turn one on and it adds its tables, routes and workflow steps.",
  tabsLabel: "Bricks views",
  tabs: {
    app: "In your app",
    catalog: "Catalog",
    imported: "Imported APIs",
  },
  searchLabel: "Search bricks",
  searchPlaceholder: "Search bricks",
  categoriesLabel: "Categories",
  allCategories: "All",
  includeExperimental: "Include experimental",
  importApi: "Import an API",
  loading: "Loading the bricks",
  turnOn: "Turn on",
  turnOff: "Turn off",
  openConnections: "Open Connections",
  busy: "Another change is still saving.",
  mutationFailed: "That change didn't save. Nothing in your app changed.",
  dismiss: "Dismiss",
  appEmptyTitle: "Bricks are ready-made backend parts: sign-in, payments, data tables, messages.",
  appEmptyBody: "Your app has none yet. Find one in the catalog and turn it on; it adds its tables, routes and workflow steps.",
  appEmptyAction: "Browse the catalog",
  noMatchTitle: "No bricks match these filters.",
  noMatchBody: "Try another word or category, or clear the filters to see every brick.",
  noMatchAction: "Clear filters",
  importedEmptyTitle: "Imported APIs turn another service's API into workflow steps.",
  importedEmptyBody: "Import an OpenAPI, Swagger 2.0 or Google Discovery file, then use its operations as steps in this project.",
  importedHost: "Host",
  importedOperations: "Operations",
  importedAuth: "Sign-in",
  importedSource: "Source",
  importedUpload: (filename?: string) => (filename ? `Uploaded file ${filename}` : "Uploaded file"),
  importedTag: "Imported",
  appsNote: "Apps connect through Connections. They can't be turned on here.",
  partialTitle: (count: number) =>
    count === 1 ? "1 brick in your app isn't in this Studio's catalog." : `${count} bricks in your app aren't in this Studio's catalog.`,
  partialBody: "It still runs in your app. Studio can't show its card until its catalog entry loads; reload to try again.",
} as const;

// Story 10.2 (EXPERIENCE.md Bricks; component-specs 12): the turn-on sheet. It names what else turns on, what blocks it,
// what the brick adds and, for an experimental brick, asks for an explicit tick.
export const TURN_ON_COPY = {
  title: (name: string) => `Turn on ${name}`,
  alsoTurnsOnTitle: "This will also turn on",
  alsoTurnsOnLead: (names: string[]) => `This will also turn on: ${names.join(", ")}.`,
  nothingElse: "Everything it needs is already on.",
  provides: (capability: string) => `Provides ${capability}`,
  conflictsTitle: "Can't turn on",
  conflict: (other: string) => `It can't run beside ${other}.`,
  addsTitle: "What it adds",
  addsRoutes: "Routes",
  addsSteps: "Workflow steps",
  addsTables: "Tables",
  addsNothing: "Nothing new: it works through the bricks already on.",
  step: (label: string, role: "trigger" | "action" | "logic") => (role === "trigger" ? `${label} (trigger)` : label),
  moneyTitle: (names: string[]) => (names.length === 1 ? `${names[0]} moves money.` : `${names.join(" and ")} move money.`),
  moneyBody: "An agent can only suggest a change like this; you're making it yourself, and History records who did.",
  experimentalTitle: "Experimental",
  experimentalLabel: "I understand this brick is experimental",
  experimentalFallback: "Experimental bricks can change or break between versions.",
  experimentalNeeded: (names: string[]) =>
    names.length === 1 ? `It also turns on ${names[0]}, which is experimental.` : `It also turns on ${names.join(" and ")}, which are experimental.`,
  cancel: "Cancel",
  confirm: (count: number, name: string) => (count > 1 ? `Turn on ${count} bricks` : `Turn on ${name}`),
  blockedByConflict: (other: string, reason: string) => `Turn off ${other} first: ${reason}`,
  needsExperimentalTick: "Tick the box to confirm you understand it's experimental.",
  failed: "That brick didn't turn on. Nothing in your app changed.",
  busy: "Another change is still saving.",
  changedTitle: "This project changed while the sheet was open.",
  changedBody: "Nothing was turned on. Check what turns on now, then confirm again.",
  alreadyOn: (name: string) => `${name} is already on.`,
  summary: (name: string, needed: string[]) => (needed.length > 0 ? `Turn on ${name} and ${needed.join(", ")}` : `Turn on ${name}`),
} as const;

// Story 10.3 (EXPERIENCE.md Bricks): the turn-off sheet. It names the bricks that stop working without the brick, the
// workflows whose steps stop working, and what is removed; the inline confirm step names the consequence and the undo.
export const TURN_OFF_COPY = {
  title: (name: string) => `Turn off ${name}`,
  dependentsTitle: "Bricks that need it",
  dependentsLead: (names: string[]) => `These turn off with it: ${names.join(", ")}.`,
  noDependents: "No other brick needs it.",
  needs: (capability: string) => `Needs ${capability}`,
  needsThrough: (capability: string) => `Needs ${capability}, from a brick that turns off with it`,
  workflowsTitle: "Workflows that use it",
  workflowsLead: "Their steps stay, but stop working until it's back on or you remove them.",
  noWorkflows: "No workflow uses its steps.",
  workflowSteps: (steps: string[]) => (steps.length === 1 ? `Step: ${steps[0]}` : `Steps: ${steps.join(", ")}`),
  removesTitle: "What is removed",
  removesRoutes: "Routes",
  removesSteps: "Workflow steps",
  removesTables: "Tables",
  removesNothing: "Nothing else: it adds no routes, steps or tables of its own.",
  step: (label: string, role: "trigger" | "action" | "logic") => (role === "trigger" ? `${label} (trigger)` : label),
  moneyTitle: (names: string[]) => (names.length === 1 ? `${names[0]} moves money.` : `${names.join(" and ")} move money.`),
  moneyBody: "An agent can only suggest a change like this; you're making it yourself, and History records who did.",
  signInTitle: "Sign-in goes back to the test sign-in.",
  signInBody: (name: string) => `${name} signs people in to your app. Until you turn on another sign-in brick, your app uses the test sign-in.`,
  cancel: "Cancel",
  confirm: (count: number, name: string) => (count > 1 ? `Turn off ${count} bricks` : `Turn off ${name}`),
  confirmTitle: (name: string) => `Turn off ${name}?`,
  confirmConsequence: (name: string, others: number, workflows: number, signIn = false) =>
    [
      others === 0
        ? `${name} turns off.`
        : others === 1
          ? `${name} and 1 brick that needs it turn off.`
          : `${name} and ${others} bricks that need it turn off.`,
      workflows === 0 ? "" : workflows === 1 ? "1 workflow loses steps it uses." : `${workflows} workflows lose steps they use.`,
      signIn ? "Sign-in goes back to the test sign-in." : "",
      "Ctrl+Z brings it all back.",
    ]
      .filter(Boolean)
      .join(" "),
  keepOn: "Keep it on",
  alreadyOff: (name: string) => `${name} is already off.`,
  failed: "That brick didn't turn off. Nothing in your app changed.",
  busy: "Another change is still saving.",
  changedTitle: "This project changed while the sheet was open.",
  changedBody: "Nothing was turned off. Check what turns off now, then confirm again.",
  summary: (name: string, dependents: string[]) => (dependents.length > 0 ? `Turn off ${name} and ${dependents.join(", ")}` : `Turn off ${name}`),
} as const;
