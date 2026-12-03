import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { CaretUpDownIcon, CheckIcon } from "@phosphor-icons/react";
import { fieldAria, useFieldControl } from "./field.tsx";
import { WELL_CLASS, WELL_HEIGHT } from "./input.tsx";
import { FOCUS_RING, HOVER_MOTION, cn } from "./lib/utils.ts";
import { LIST_POPUP_CLASS, OPTION_CLASS } from "./select.tsx";
import type { SelectOption } from "./select.tsx";

// Combobox (component-specs 3): a sunk input that filters a list of options as you type (the ARIA combobox pattern).
// Keyboard: typing or Down opens the list, arrows move, Enter picks, Esc closes; focus stays in the input.

export interface ComboboxProps {
  options: SelectOption[];
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
  placeholder?: string;
  /** Shown when nothing matches what was typed. */
  emptyText?: string;
  size?: "default" | "dense";
  disabled?: boolean;
  name?: string;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  /** Layout classes only. */
  className?: string;
}

export function Combobox({
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  emptyText = "Nothing matches. Check the spelling or clear the search.",
  size = "default",
  disabled,
  name,
  className,
  ...own
}: ComboboxProps) {
  const field = useFieldControl();
  const aria = fieldAria(field, own);
  const toOption = (v: string | null) => (v === null ? null : (options.find((o) => o.value === v) ?? null));
  const isDisabled = disabled ?? field?.disabled;

  return (
    <ComboboxPrimitive.Root<SelectOption>
      items={options}
      value={value === undefined ? undefined : toOption(value)}
      defaultValue={defaultValue === undefined ? undefined : toOption(defaultValue)}
      onValueChange={(next) => onValueChange?.((next as SelectOption | null)?.value ?? null)}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => item.value}
      isItemEqualToValue={(a, b) => a.value === b.value}
      disabled={isDisabled}
      name={name}
    >
      <div data-slot="combobox" className={cn("relative flex min-w-0 items-center", className)}>
        <ComboboxPrimitive.Input
          {...aria}
          aria-label={own["aria-label"]}
          aria-labelledby={own["aria-labelledby"]}
          placeholder={placeholder}
          className={cn(WELL_CLASS, WELL_HEIGHT[size], "truncate pr-8")}
        />
        <ComboboxPrimitive.Trigger
          aria-label="Show options"
          className={cn(
            "absolute right-1 flex size-6 items-center justify-center rounded text-text-muted not-disabled:hover:text-text-primary disabled:opacity-50",
            HOVER_MOTION,
            FOCUS_RING,
          )}
        >
          <CaretUpDownIcon size={16} aria-hidden="true" />
        </ComboboxPrimitive.Trigger>
      </div>
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner sideOffset={4} className="z-50">
          <ComboboxPrimitive.Popup data-slot="combobox-popup" className={LIST_POPUP_CLASS} style={{ minWidth: "var(--anchor-width)" }}>
            <ComboboxPrimitive.Empty>
              <p className="px-2 py-1.5 type-body text-text-muted">{emptyText}</p>
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List>
              {(item: SelectOption) => (
                <ComboboxPrimitive.Item key={item.value} value={item} disabled={item.disabled} className={OPTION_CLASS}>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <ComboboxPrimitive.ItemIndicator className="flex shrink-0 text-text-primary">
                    <CheckIcon size={16} aria-hidden="true" />
                  </ComboboxPrimitive.ItemIndicator>
                </ComboboxPrimitive.Item>
              )}
            </ComboboxPrimitive.List>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}
