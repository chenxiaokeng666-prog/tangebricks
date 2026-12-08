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
