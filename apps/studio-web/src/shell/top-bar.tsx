import { UserCircleIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Button } from "../ui/button.tsx";
import { PaletteTrigger } from "../ui/command-palette.tsx";
import { Menu } from "../ui/menu.tsx";

// Story 7.7 (EXPERIENCE.md Shell, DESIGN.md Components: Top bar): the 52px top bar across the full width, translucent
// black with a backdrop blur. Left to right, and nothing else: the brand, the project switcher, the environment chip,
// search (Ctrl+K opens the command palette), Deploy (the one primary action) and the account menu. It stays on one line:
// as the window narrows the search shrinks first, down to 150px, then the keyboard hints hide (below 1180px), then the
// project name and the environment chip truncate. Every signal the old bar showed as a badge is in the environment
// chip's menu; undo, redo, Follow AI, sync and presence moved to the LegacyPageToolbar. Props only.

export interface TopBarProps {
  /** The project switcher (ProjectSwitcher). */
  projectSwitcher: ReactNode;
  /** The environment chip (EnvironmentChip). */
  environment: ReactNode;
  onOpenSearch: () => void;
  onDeploy: () => void;
  /** Why Deploy is unavailable, shown beside it; Deploy is enabled when this is absent. */
  deployDisabledReason?: string;
  /** The account menu (AccountMenu). */
  account: ReactNode;
}

function Brand() {
  return (
    <span data-testid="topbar-brand" className="flex shrink-0 items-center gap-2">
      <span aria-hidden="true" className="size-5 shrink-0 rounded-sm platinum" />
      <span className="type-label whitespace-nowrap text-text-primary">tangebricks</span>
    </span>
  );
}

export function TopBar({ projectSwitcher, environment, onOpenSearch, onDeploy, deployDisabledReason, account }: TopBarProps) {
  return (
    <header data-testid="studio-topbar" className="relative z-40 flex h-topbar-height w-full shrink-0 items-center gap-3 border-b border-border-1 bar px-4">
      <Brand />
      <div className="flex min-w-0 shrink items-center gap-2">
        {projectSwitcher}
        {environment}
      </div>
      <div className="flex min-w-search-min flex-1 justify-end">
        <PaletteTrigger data-testid="topbar-search" onClick={onOpenSearch} />
      </div>
      {/* One tree whether or not it is disabled, so a focused Deploy is never remounted. */}
      <Button
        variant="primary"
        data-testid="deploy-button"
        onClick={onDeploy}
        disabled={Boolean(deployDisabledReason)}
        disabledReason={deployDisabledReason ?? ""}
        className="min-w-0 shrink-0"
      >
        Deploy
      </Button>
      {account}
    </header>
  );
}

interface AccountOrg {
  id: string;
  name: string;
  /** The user's role in it, as a word ("Owner", "Viewer"). */
  role: string;
}

export interface AccountMenuProps {
  /** Who is signed in, for the trigger's name. */
  userName: string;
  orgs: AccountOrg[];
  activeOrgId: string | null;
  onSwitchOrg: (orgId: string) => void;
}

/**
 * The account menu slot: an avatar that opens a menu holding "Switch org" with the user's orgs and their role in each
 * (the roundtable moved the org switch here). Story 7.14 adds profile, members and sign-out.
 */
export function AccountMenu({ userName, orgs, activeOrgId, onSwitchOrg }: AccountMenuProps) {
  return (
    <Menu
      align="end"
      trigger={<Button variant="ghost" iconOnly icon={UserCircleIcon} aria-label={`Account: ${userName}`} data-testid="account-menu-trigger" />}
      items={[
        {
          radioGroup: "Switch org",
          value: activeOrgId ?? "",
          onValueChange: (orgId) => {
            if (orgId !== activeOrgId) onSwitchOrg(orgId);
          },
          options: orgs.map((org) => ({ value: org.id, label: org.name, description: org.role, testId: `account-org-${org.id}` })),
        },
      ]}
    />
  );
}
