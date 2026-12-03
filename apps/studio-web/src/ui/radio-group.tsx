import { Radio } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { useId } from "react";
import type { ReactNode } from "react";
import { ChoiceText } from "./checkbox.tsx";
import { FOCUS_RING, HOVER_MOTION, cn } from "./lib/utils.ts";

// Radio group (component-specs 4): one choice from a few, all visible. The group is one tab stop; the arrow keys move
// and choose. Off is a sunk ring, chosen is platinum. A disabled option shows its reason under its label.

interface RadioOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabledReason?: string;
}

export interface RadioGroupProps {
  /** The question the group answers, shown above it. */
  label: ReactNode;
  options: RadioOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  orientation?: "vertical" | "horizontal";
  name?: string;
  /** Disables the whole group and says why. */
  disabledReason?: string;
  /** Layout classes only. */
  className?: string;
}

export function RadioGroup({ label, options, value, defaultValue, onValueChange, orientation = "vertical", name, disabledReason, className }: RadioGroupProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const reasonId = `${id}-reason`;
  return (
    <div data-slot="radio-group" className={cn("flex min-w-0 flex-col gap-2", className)}>
      <span id={labelId} className="type-label text-text-primary">
        {label}
      </span>
      <RadioGroupPrimitive
        aria-labelledby={labelId}
        aria-describedby={disabledReason ? reasonId : undefined}
        aria-orientation={orientation}
        value={value}
        defaultValue={defaultValue}
        onValueChange={onValueChange ? (next) => onValueChange(next as string) : undefined}
        disabled={Boolean(disabledReason)}
        name={name}
        className={cn("flex gap-2", orientation === "vertical" ? "flex-col" : "flex-row flex-wrap gap-x-5")}
      >
        {options.map((option, index) => {
          const optionId = `${id}-${index}`;
          const descriptionId = `${optionId}-description`;
          const hasText = Boolean(option.disabledReason ?? option.description);
          // A disabled group's reason describes each radio too, so a chosen (platinum) radio always says why.
          const describedBy = [hasText ? descriptionId : undefined, disabledReason ? reasonId : undefined].filter(Boolean).join(" ") || undefined;
          return (
            <span key={option.value} className="flex items-start gap-2">
              <Radio.Root
                id={optionId}
                value={option.value}
                nativeButton
                render={<button type="button" />}
                disabled={Boolean(option.disabledReason)}
                aria-describedby={describedBy}
                className={cn(
                  "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full elev-sunk",
                  "not-data-disabled:hover:ring-1 not-data-disabled:hover:ring-border-3",
                  "data-checked:platinum data-disabled:cursor-not-allowed data-disabled:opacity-50",
                  HOVER_MOTION,
                  FOCUS_RING,
                )}
              >
                <Radio.Indicator className="block size-2 rounded-full bg-on-platinum data-unchecked:hidden" />
              </Radio.Root>
              <ChoiceText
                id={optionId}
                descriptionId={descriptionId}
                label={option.label}
                description={option.description}
                disabledReason={option.disabledReason}
              />
            </span>
          );
        })}
      </RadioGroupPrimitive>
      {disabledReason ? (
        <p id={reasonId} className="type-caption text-text-secondary">
          {disabledReason}
        </p>
      ) : null}
    </div>
  );
}
