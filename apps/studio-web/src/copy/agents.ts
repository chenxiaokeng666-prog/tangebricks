import type { AgentScope } from "../api.ts";

// Story 11.13 (AD-10; EXPERIENCE.md Voice and Tone, Agents): the plain words of the Agents page. Agents are named;
// each scope says what it lets the agent do, and a change says its effect before it is made.

export const AGENT_SCOPES: readonly AgentScope[] = ["read", "edit", "deploy", "connect"];

const AGENTS_SCOPE_WORDS: Record<AgentScope, { label: string; does: string; doing: string }> = {
  read: { label: "Read", does: "see this project", doing: "seeing this project" },
  edit: { label: "Edit", does: "make changes", doing: "making changes" },
  deploy: { label: "Deploy", does: "ask to deploy", doing: "asking to deploy" },
  connect: { label: "Connections", does: "manage connections", doing: "managing connections" },
};

export const AGENTS_COPY = {
  title: "Agents",
  description: "The coding agents connected to this project, what each may do, and when each was last seen.",
  listLabel: "Connected agents",
  filterLabel: "Which agents",
  filters: { active: "Active", revoked: "Revoked" },
  loading: "Loading the agents",
  connect: "Connect an agent",
  connectLater: "Connecting an agent from here is coming soon. Until then, use the MCP snippet on Overview.",
  emptyTitle: "No agents yet",
  emptyBody:
    "An agent is a coding tool, like Claude Code, that works on this project through Studio. It suggests changes for you to review, and asks before anything risky.",
  emptyRevokedTitle: "No revoked agents",
  emptyRevokedBody: "Agents you revoke show here, so you can see what they could do and when they were last seen.",
  readOnlyTitle: "Owners and admins manage agents",
  words: { active: "Active", revoked: "Revoked" },
  project: (project: string) => `Project ${project}`,
  actsFor: (name: string) => `Acts for ${name}`,
  actsForUnknown: "Acts for a member who left this organization",
  lastSeen: (age: string) => `Last seen ${age}`,
  neverSeen: "Not seen yet",
  revokedAt: (age: string) => `Revoked ${age}`,
  scopesLabel: (agent: string) => `What ${agent} may do`,
  scopes: {
    read: { label: "Read", description: "See this project: its bricks, data tables, workflows and history." },
    edit: { label: "Edit", description: "Make changes. Risky ones wait for your review in Inbox." },
    deploy: { label: "Deploy", description: "Ask to deploy. Every deploy waits for your approval." },
    connect: { label: "Connections", description: "Manage the Cloudflare account Studio deploys with." },
  } satisfies Record<AgentScope, { label: string; description: string }>,
  lastScope: "An agent keeps at least one scope. Revoke it to stop it.",
  ownerOnly: "Only an owner can turn this on for an agent that acts for an owner.",
  saving: "Saving the change",
  confirmOn: (agent: string, scope: AgentScope) => ({
    title: `Let ${agent} ${AGENTS_SCOPE_WORDS[scope].does}?`,
    consequence: `${agent} will be able to ${AGENTS_SCOPE_WORDS[scope].does} from its next call.`,
    confirmLabel: `Turn on ${AGENTS_SCOPE_WORDS[scope].label.toLowerCase()}`,
  }),
  confirmOff: (agent: string, scope: AgentScope) => ({
    title: `Stop ${agent} ${AGENTS_SCOPE_WORDS[scope].doing}?`,
    consequence: `${agent} won't be able to ${AGENTS_SCOPE_WORDS[scope].does} from its next call. You can turn it on again here.`,
    confirmLabel: `Turn off ${AGENTS_SCOPE_WORDS[scope].label.toLowerCase()}`,
  }),
  revoke: "Revoke",
  revokeTitle: (agent: string) => `Revoke ${agent}?`,
  revokeBody: (agent: string, project: string) =>
    `${agent} can no longer reach ${project}, from its next call. To use it again, connect it again. This can't be undone.`,
  revokeConfirm: (agent: string) => `Revoke ${agent}`,
  revoked: (agent: string) => `${agent} is revoked.`,
  changed: (agent: string) => `${agent}'s scopes are saved.`,
};
