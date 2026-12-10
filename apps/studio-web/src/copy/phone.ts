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
