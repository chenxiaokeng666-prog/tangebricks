import { SignOutIcon, UserCircleIcon, UsersIcon } from "@phosphor-icons/react";
import { Button } from "../ui/button.tsx";
import { Menu } from "../ui/menu.tsx";

// Story 7.14 (EXPERIENCE.md Shell; component-specs 7): the top bar's account menu. The avatar opens, top to bottom: a
// header naming who is signed in (name, email, and their role in the current org; plain text, as there is no profile
// page yet), "Switch org" with the user's orgs and their role in each (story 7.7), Members (disabled until Settings
// brings members and roles, and it says so), then a separator and Sign out. Props only: the shell passes the user and
// runs the sign-out.

export interface AccountOrg {
  id: string;
  name: string;
  /** The user's role in it, as a word ("Owner", "Viewer"). */
  role: string;
}

export interface AccountMenuProps {
  /** Who is signed in, for the header and the trigger's name. */
  userName: string;
  email: string;
  orgs: AccountOrg[];
  activeOrgId: string | null;
  onSwitchOrg: (orgId: string) => void;
  onSignOut: () => void;
}

/** Why Members is not available yet (epic decision 2026-12-04: no members API until Settings). */
export const MEMBERS_DISABLED_REASON = "Members and roles arrive with Settings";

/** The header's lines under the name: the email, and the role in the current org ("Owner in Acme"). */
export function accountHeaderLines(email: string, activeOrg: AccountOrg | undefined): string[] {
  const lines: string[] = [];
  if (email) lines.push(email);
  if (activeOrg) lines.push(`${activeOrg.role} in ${activeOrg.name}`);
  return lines;
}

export function AccountMenu({ userName, email, orgs, activeOrgId, onSwitchOrg, onSignOut }: AccountMenuProps) {
  const activeOrg = orgs.find((org) => org.id === activeOrgId);
  return (
    <Menu
      align="end"
      trigger={<Button variant="ghost" iconOnly icon={UserCircleIcon} aria-label={`Account: ${userName}`} data-testid="account-menu-trigger" />}
      items={[
        { header: userName, lines: accountHeaderLines(email, activeOrg), testId: "account-menu-header" },
        { separator: true, key: "after-header" },
        {
          radioGroup: "Switch org",
          value: activeOrgId ?? "",
          onValueChange: (orgId) => {
            if (orgId !== activeOrgId) onSwitchOrg(orgId);
          },
          options: orgs.map((org) => ({ value: org.id, label: org.name, description: org.role, testId: `account-org-${org.id}` })),
        },
        { label: "Members", icon: UsersIcon, disabledReason: MEMBERS_DISABLED_REASON, testId: "account-members" },
        { separator: true, key: "before-sign-out" },
        { label: "Sign out", icon: SignOutIcon, onSelect: onSignOut, testId: "account-sign-out" },
      ]}
    />
  );
}
