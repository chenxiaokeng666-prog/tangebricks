// Story 12.1: the phone frame's words (EXPERIENCE.md Form factor: the phone is read-only; a page made for a larger screen
// says so and gives its link).

import { changeCount } from "./changes.ts";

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

/** Story 12.11: turning push on from the phone (the Inbox header and the account menu). */
export const PHONE_PUSH_COPY = {
  entry: "Notify me on this phone",
  close: "Done",
} as const;

/** Story 12.4: the phone Inbox (a list, then each item as its own screen); story 12.5: its decisions. */
export const PHONE_INBOX_COPY = {
  title: "Inbox",
  showLabel: "Show",
  pending: "To review",
  done: "Done",
  pendingList: "Items to review",
  doneList: "Done items",
  loading: "Loading the Inbox",
  loadingItem: "Loading the item",
  back: "Back to Inbox",
  suggestion: "Suggested change",
  approval: "Approval request",
  riskTitle: "Review this one with care.",
  changesTitle: "What it changes",
  missingTitle: "This item no longer exists.",
  missingBody: "It may have been removed. Go back to the Inbox for the others.",
  /** Story 12.5: the decision bar. */
  decideLabel: "Your decision",
  /** The whole suggestion; choosing only some of its changes is done on a computer. */
  acceptAll: (count: number) => `Accept ${changeCount(count)}`,
  approve: "Approve",
  reject: "Reject",
  saving: "Saving your decision.",
  partialOnDesktop: "To accept only some of the changes, open this item on a computer.",
  /** A risky item (the server's risk): only Reject here, and why. */
  reviewOnDesktopTitle: "Review on desktop",
  riskyOnlyReject: "This one is risky, so on the phone you can only reject it. To accept or approve it, open this link on a computer and review it in full.",
  itemLinkLabel: "Link to this item",
  /** A viewer: what their role can't do, from the permission's reason. */
  viewerTitle: "You can read this item.",
  emptyPendingTitle: "Nothing to review.",
  emptyPendingBody: "Your coding agent's suggested changes and approval requests wait here for you.",
  emptyDoneTitle: "Nothing decided yet.",
  emptyDoneBody: "Items you accept, reject, approve or that expire move here.",
} as const;
