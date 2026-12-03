import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { Icon } from "@phosphor-icons/react";
import { Fragment, useId } from "react";
import type { ReactElement } from "react";
import { POPUP_MOTION, cn } from "./lib/utils.ts";

// Menu (component-specs 10 row actions, 7 account menu): a list of actions behind a trigger, in an e3 popup. Keyboard:
// Enter, Space or Down opens it on the first item, Up on the last; arrows move, typing jumps to a match, Enter runs
// the item, Esc or Tab closes it and focus returns to the trigger. A disabled item stays in the list and says why.

interface MenuAction {
  label: string;
  icon?: Icon;
  /** A shortcut shown on the right ("Ctrl+D"). */
  kbd?: string;
  onSelect?: () => void;
  /** The final step of a destructive action: danger text. */
  danger?: boolean;
  /** Disables the item and says why, under its label. */
  disabledReason?: string;
}

type MenuEntry = MenuAction | { separator: true; key: string } | { group: string; items: MenuAction[] };

export interface MenuProps {
  /** The element that opens the menu: a ui/ Button (an icon-only one needs its aria-label). */
  trigger: ReactElement<Record<string, unknown>>;
  items: MenuEntry[];
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}

const ITEM_CLASS = cn(
  "flex min-h-control-height cursor-default items-center gap-2 rounded-xs px-2 py-1.5 type-body text-text-secondary outline-hidden select-none",
  "data-highlighted:bg-surface-4 data-highlighted:text-text-primary",
  "data-disabled:cursor-not-allowed data-danger:text-status-danger data-danger:data-highlighted:text-status-danger",
);

function Item({ item }: { item: MenuAction }) {
  const { label, icon: IconComponent, kbd, onSelect, danger, disabledReason } = item;
  const reasonId = useId();
  return (
    <MenuPrimitive.Item
      disabled={Boolean(disabledReason)}
      onClick={onSelect}
      data-danger={danger || undefined}
      // The reason is the item's description, not part of its name: hidden from the name, still read by describedby.
      aria-describedby={disabledReason ? reasonId : undefined}
      className={ITEM_CLASS}
    >
      {IconComponent ? <IconComponent size={16} aria-hidden="true" className={cn("shrink-0", disabledReason && "opacity-50")} /> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate", disabledReason && "opacity-50")}>{label}</span>
        {disabledReason ? (
          <span id={reasonId} aria-hidden="true" className="type-caption text-text-secondary">
            {disabledReason}
          </span>
        ) : null}
      </span>
      {kbd ? <kbd className="shrink-0 rounded-sm elev-sunk px-1 type-micro text-text-muted max-hints:hidden">{kbd}</kbd> : null}
    </MenuPrimitive.Item>
  );
}

export function Menu({ trigger, items, side = "bottom", align = "start" }: MenuProps) {
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger render={trigger} />
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner side={side} align={align} sideOffset={4} className="z-50">
          <MenuPrimitive.Popup data-slot="menu" className={cn("max-w-inspector-min min-w-48 rounded-md p-1 elev-3 outline-hidden", POPUP_MOTION)}>
            {items.map((entry, index) => {
              if ("separator" in entry) return <MenuPrimitive.Separator key={entry.key} className="mx-1 my-1 h-px bg-border-2" />;
              if ("group" in entry) {
                return (
                  <MenuPrimitive.Group key={entry.group}>
                    <MenuPrimitive.GroupLabel className="px-2 pt-1.5 pb-1 type-caption text-text-muted">{entry.group}</MenuPrimitive.GroupLabel>
                    {entry.items.map((item) => (
                      <Item key={item.label} item={item} />
                    ))}
                  </MenuPrimitive.Group>
                );
              }
              return (
                <Fragment key={`${entry.label}-${index}`}>
                  <Item item={entry} />
                </Fragment>
              );
            })}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}
