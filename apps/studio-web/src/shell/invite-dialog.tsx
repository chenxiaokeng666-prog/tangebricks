import { INVITE_COPY } from "../copy/settings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import type { StudioOrgRole } from "../types.ts";

// Story 11.16: an invite to an organization, opened from the account menu. It names the org, the role and who invited
// them; Join accepts (the person becomes a member with that role) and Decline turns it down. Props only: the shell
// runs the answer.

export interface InviteDialogProps {
  orgName: string;
  role: StudioOrgRole;
  invitedByName: string | null;
  /** Which answer is being sent, if any. */
  answering: "accept" | "decline" | null;
  onAnswer: (answer: "accept" | "decline") => void;
  onClose: () => void;
}

export function InviteDialog({ orgName, role, invitedByName, answering, onAnswer, onClose }: InviteDialogProps) {
  const busy = answering !== null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={INVITE_COPY.title(orgName)}
      description={INVITE_COPY.body(orgName, role, invitedByName)}
      footer={
        <>
          <Button
            variant="secondary"
            data-testid="invite-decline"
            loading={answering === "decline"}
            disabled={busy}
            disabledReason={INVITE_COPY.answering}
            onClick={() => onAnswer("decline")}
          >
            {INVITE_COPY.decline}
          </Button>
          <Button
            variant="primary"
            data-testid="invite-accept"
            loading={answering === "accept"}
            disabled={busy}
            disabledReason={INVITE_COPY.answering}
            onClick={() => onAnswer("accept")}
          >
            {INVITE_COPY.accept(orgName)}
          </Button>
        </>
      }
    />
  );
}
