import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { CheckIcon, MinusIcon } from "@phosphor-icons/react";
import { useId } from "react";
import type { ReactNode } from "react";
import { FOCUS_RING, HOVER_MOTION, cn } from "./lib/utils.ts";

// Checkbox (component-specs 4): selection within a form or a list; a setting that applies at once is a Switch. Off is
// a sunk well, checked and mixed are platinum (DESIGN.md). Space toggles it. Disabled shows its reason as text below
// the label, read as the checkbox's description.

export interface ChoiceTextProps {
  label: ReactNode;
  /** A line under the label. */
  description?: ReactNode;
  /** Disables the control and says why, as text under the label. */
  disabledReason?: string;
}

/** The label and the description or reason beside a checkbox, switch or radio. */
export function ChoiceText({ id, label, description, disabledReason, descriptionId }: ChoiceTextProps & { id: string; descriptionId: string }) {
  const text = disabledReason ?? description;
  return (
    <span className="flex min-w-0 flex-col">
      <label htmlFor={id} className={cn("type-body", disabledReason ? "text-text-secondary" : "text-text-primary")}>
        {label}
      </label>
      {text ? (
        <span id={descriptionId} className="type-caption text-text-secondary">
          {text}
        </span>
      ) : null}
    </span>
  );
}

export interface CheckboxProps extends ChoiceTextProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Some, not all, of a group are chosen. */
  indeterminate?: boolean;
  name?: string;
  value?: string;
  id?: string;
  /** Layout classes only. */
  className?: string;
}

export function Checkbox({
  label,
  description,
  disabledReason,
  checked,
  defaultChecked,
  onCheckedChange,
  indeterminate,
  name,
  value,
  id,
  className,
}: CheckboxProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const descriptionId = `${controlId}-description`;
  const hasText = Boolean(disabledReason ?? description);
  return (
    <span data-slot="checkbox" className={cn("flex items-start gap-2", className)}>
      <CheckboxPrimitive.Root
        id={controlId}
        nativeButton
        render={<button type="button" />}
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={onCheckedChange ? (next) => onCheckedChange(next) : undefined}
        indeterminate={indeterminate}
        disabled={Boolean(disabledReason)}
        name={name}
        value={value}
        aria-describedby={hasText ? descriptionId : undefined}
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded elev-sunk text-on-platinum",
          "not-data-disabled:hover:ring-1 not-data-disabled:hover:ring-border-3",
          "data-checked:platinum data-indeterminate:platinum data-disabled:cursor-not-allowed data-disabled:opacity-50",
          HOVER_MOTION,
          FOCUS_RING,
        )}
      >
        <CheckboxPrimitive.Indicator className="flex data-unchecked:hidden">
          {indeterminate ? <MinusIcon size={12} weight="bold" aria-hidden="true" /> : <CheckIcon size={12} weight="bold" aria-hidden="true" />}
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      <ChoiceText id={controlId} descriptionId={descriptionId} label={label} description={description} disabledReason={disabledReason} />
    </span>
  );
}
