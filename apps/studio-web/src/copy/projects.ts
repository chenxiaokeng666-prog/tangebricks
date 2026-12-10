// Story 11.18 (AD-10): the org's project list, where Studio goes after a project is deleted.

export const PROJECTS_COPY = {
  title: "Projects",
  description: (org: string) => `The projects in ${org}. Open one to work on it.`,
  listLabel: "Projects",
  emptyTitle: "No projects here yet",
  emptyBody: "Start one with New project in the project switcher at the top.",
  open: (name: string) => `Open ${name}`,
};
