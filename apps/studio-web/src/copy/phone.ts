// Story 12.1: the phone frame's words (EXPERIENCE.md Form factor: the phone is read-only; a page made for a larger screen
// says so and gives its link).

export const PHONE_COPY = {
  tabsLabel: "Project pages",
  accountLabel: (name: string) => `Account: ${name}`,
  signOut: "Sign out",
  openOnDesktopTitle: "Open on desktop",
  openOnDesktopBody: (page: string) =>
    `${page} is made for a larger screen. On your phone you can check Overview, Inbox, History and Deploys. Open this link on a computer to use ${page}.`,
  linkLabel: "Link to this page",
  noProject: "No project yet",
  noProjectBody: "Creating a project is made for a larger screen. Open Studio on a computer to start your first project.",
  orgPages: "Organization pages",
} as const;
