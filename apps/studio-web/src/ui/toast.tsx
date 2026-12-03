import { ArrowCounterClockwiseIcon, CheckCircleIcon, WarningOctagonIcon, XIcon } from "@phosphor-icons/react";
import { Toaster as SonnerToaster, toast as sonnerToast } from "sonner";
import { Button } from "./button.tsx";
import { ENTER_MOTION, cn } from "./lib/utils.ts";

// Toast (component-specs 13; Sonner): bottom right, for the results of the user's own actions. A reversible action
// offers Undo in the toast ("Step deleted · Undo"); Undo calls the action's undo and closes the toast. A toast lasts 5s
// and pauses while the pointer is over the toasts (Sonner expands the stack then). Toasts never take focus: they are
// announced politely, and Alt+T reaches them from the keyboard. Agent activity is not a toast: it is the Inbox pop-up.
//
// Sonner positions and stacks the toasts; the card is ours, an e3 surface. Its own styles are off (`unstyled`), and its
// slide is kept within Studio's motion: the slow duration, and only the card's fade under reduced motion.

/** How long a toast stays, in ms (component-specs 13). */
export const TOAST_DURATION = 5000;

export interface ToastOptions {
  /** A second line, when the message needs one. */
  description?: string;
  /** Reverses the action: shows Undo in the toast. */
  undo?: () => void;
  /** Undo's label; "Undo" by default. */
  undoLabel?: string;
  /** A failed action: a danger icon instead of the check. */
  tone?: "success" | "error";
}

/** The Toaster: render it once, at the app root (or in the gallery). */
export function Toaster() {
  return (
    <SonnerToaster
      position="bottom-right"
      duration={TOAST_DURATION}
      visibleToasts={3}
      gap={8}
      offset={20}
      containerAriaLabel="Notifications"
      toastOptions={{
        unstyled: true,
        // Sonner's own rules are unlayered, so these override them with !important: the platinum focus ring on a focused
        // toast, and the slow duration for its slide.
        className: "focus-visible:focus-ring! duration-slow!",
      }}
    />
  );
}

function ToastCard({ id, message, description, undo, undoLabel = "Undo", tone = "success" }: ToastOptions & { id: string | number; message: string }) {
  const Icon = tone === "error" ? WarningOctagonIcon : CheckCircleIcon;
  return (
    <div className="w-full">
      <div data-slot="toast" className={cn("flex w-full min-w-0 items-start gap-3 rounded-md py-3 pr-2 pl-3 elev-3", ENTER_MOTION)}>
        <Icon size={16} aria-hidden="true" className={cn("mt-0.5 shrink-0", tone === "error" ? "text-status-danger" : "text-status-ok")} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="type-body text-text-primary">{message}</p>
          {description ? <p className="type-caption text-text-secondary">{description}</p> : null}
        </div>
        {undo ? (
          <Button
            variant="secondary"
            size="dense"
            icon={ArrowCounterClockwiseIcon}
            onClick={() => {
              undo();
              sonnerToast.dismiss(id);
            }}
          >
            {undoLabel}
          </Button>
        ) : null}
        <Button variant="ghost" size="dense" iconOnly icon={XIcon} aria-label="Dismiss" onClick={() => sonnerToast.dismiss(id)} />
      </div>
    </div>
  );
}

/** Shows a toast for the result of the user's own action; returns its id. */
export function toast(message: string, options: ToastOptions = {}): string | number {
  return sonnerToast.custom((id) => <ToastCard id={id} message={message} {...options} />, { duration: TOAST_DURATION });
}

/** Closes one toast, or every toast. */
export function dismissToast(id?: string | number) {
  sonnerToast.dismiss(id);
}
