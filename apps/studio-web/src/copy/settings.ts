import type { StudioOrgRole } from "../types.ts";

// Story 11.16 (AD-10; EXPERIENCE.md Settings): the Settings page's words, and the invite the invited person answers.
// Members is the first section; Project, Retention and Danger zone come with stories 11.17 and 11.18.

const ROLE_WORD: Record<StudioOrgRole, string> = { owner: "Owner", admin: "Admin", builder: "Builder", viewer: "Viewer" };

/** What each role may do, in a line (the role select's second line). */
const ROLE_MEANING: Record<StudioOrgRole, string> = {
  owner: "Everything, including owners and deleting the organization",
  admin: "Everything except owners: members, agents and every project",
  builder: "Changes, tests and deploys projects",
  viewer: "Sees projects and changes nothing",
};

export const SETTINGS_COPY = {
  title: "Settings",
  description: "Who is in your organization and what each person can do.",
  sectionsLabel: "Settings sections",
  sections: { members: "Members" },

  members: {
    tableLabel: "Members",
    columns: { name: "Name", email: "Email", role: "Role", joined: "Joined" },
    invited: "Invited",
    notJoined: "Not joined yet",
    unnamed: "No name yet",
    loading: "Loading members",
    readOnlyTitle: "You can see who is here",
    emptyTitle: "Nobody here yet",
    emptyBody: "Add the people you build with. They join when they accept the invite.",
    add: "Add member",
    changeRole: "Change role",
    remove: "Remove",
    cancelInvite: "Cancel invite",
    rowLabel: (name: string) => `member ${name}`,
    inviteRowLabel: (email: string) => `invite for ${email}`,
  },

  roles: {
    word: (role: StudioOrgRole): string => ROLE_WORD[role],
    meaning: (role: StudioOrgRole): string => ROLE_MEANING[role],
  },

  reasons: {
    lastOwner: "An organization needs at least one owner. Make another member an owner first.",
    ownerOnly: "Only an owner can change or remove an owner.",
    ownerInviteOnly: "Only an owner can cancel an invite to be an owner.",
    ownerRoleOnly: "Only an owner can make someone an owner.",
    sameRole: "Choose a different role.",
    noEmail: "Enter their email.",
    badEmail: "That doesn't look like an email. Check it and try again.",
    saving: "Saving…",
  },

  addSheet: {
    title: "Add a member",
    description: "They need a Studio account with this email. They join when they accept the invite.",
    emailLabel: "Email",
    emailHelper: "The email they sign in to Studio with.",
    roleLabel: "Role",
    noEmailTitle: "Studio doesn't send email",
    noEmailSent: "Once you've invited them, let them know. They'll see the invite when they sign in.",
    submit: "Send invite",
    cancel: "Cancel",
  },

  roleDialog: {
    title: (name: string) => `Change ${name}'s role`,
    description: (name: string, role: StudioOrgRole) => `${name} is ${article(role)} ${ROLE_WORD[role].toLowerCase()} now.`,
    selectLabel: "New role",
    submit: "Change role",
    cancel: "Cancel",
  },

  confirmRemove: (name: string, org: string) => ({
    title: `Remove ${name} from ${org}?`,
    consequence: `${name} loses access to every project in ${org}, and the agents ${name} connected or set up there stop working.`,
    confirmLabel: "Remove member",
  }),

  confirmCancelInvite: (email: string) => ({
    title: `Cancel the invite for ${email}?`,
    consequence: `${email} won't be able to join with this invite. You can invite them again later.`,
    confirmLabel: "Cancel invite",
    cancelLabel: "Keep invite",
  }),

  toasts: {
    invited: (email: string) => `Invited ${email}. Let them know: they'll see the invite when they sign in.`,
    roleChanged: (name: string, role: StudioOrgRole) => `${name} is now ${article(role)} ${ROLE_WORD[role].toLowerCase()}.`,
    removed: (name: string) => `Removed ${name}.`,
    inviteCancelled: (email: string) => `Cancelled the invite for ${email}.`,
  },
} as const;

/** The invite the invited person sees: in the account menu, and in a dialog with Accept and Decline. */
export const INVITE_COPY = {
  menuGroup: "Invites",
  menuItem: (org: string) => `Join ${org}`,
  menuDetail: (role: StudioOrgRole, inviter: string | null) => `As ${article(role)} ${ROLE_WORD[role].toLowerCase()}${inviter ? `, from ${inviter}` : ""}`,
  triggerLabel: (name: string, count: number) => (count > 0 ? `Account: ${name}, ${count} ${count === 1 ? "invite" : "invites"}` : `Account: ${name}`),
  title: (org: string) => `Join ${org}?`,
  body: (org: string, role: StudioOrgRole, inviter: string | null) =>
    `${inviter ?? "Someone"} invited you to ${org} as ${article(role)} ${ROLE_WORD[role].toLowerCase()}. ${ROLE_MEANING[role]}.`,
  accept: (org: string) => `Join ${org}`,
  decline: "Decline",
  answering: "Sending your answer…",
  /** The invite was changed to another role while it was open: nothing happened, and the dialog now shows the new role. */
  changed: (role: StudioOrgRole) => `This invite changed while you were looking. It's now for ${article(role)} ${ROLE_WORD[role].toLowerCase()}.`,
  changedDetail: "Nothing happened yet. Check the role below, then answer again.",
  joined: (org: string) => `You joined ${org}.`,
  declined: (org: string) => `Declined the invite to ${org}.`,
} as const;

function article(role: StudioOrgRole): string {
  return role === "owner" || role === "admin" ? "an" : "a";
}
