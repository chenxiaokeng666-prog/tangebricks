import { Tabs } from "@base-ui/react/tabs";
import type { ReactNode, Ref } from "react";
import { FOCUS_RING, HOVER_MOTION, cn } from "./lib/utils.ts";

// Page header (component-specs 8): the title in Inter Display, a one-line description for beginners (a page may hide
// it), and right-aligned page actions (at most one primary). Tabs sit under the header when the page has them; the
// arrow keys move between tabs and choose one. The selected tab is marked with a platinum line, a checked state.

interface PageHeaderTab {
  value: string;
  label: string;
  /** A count after the label, in tabular numbers. */
  count?: number;
}

export interface PageHeaderProps {
  title: string;
  /** One line telling a newcomer what this page is for. */
  description?: string;
  /** Page actions: ui/ Buttons, at most one primary. */
  actions?: ReactNode;
  /**
   * Tabs under the header; the page holds the value (in the URL's search). With `panel`, the selected tab's content is
   * rendered under the header as the tab panel the tabs control (`role="tabpanel"`, labelled by its tab).
   */
  tabs?: { label: string; items: PageHeaderTab[]; value: string; onValueChange: (value: string) => void; panel?: ReactNode };
  /**
   * Story 8.9: a ref to the title, which then takes focus from code (tabindex -1, with the focus ring), so a page can
   * move focus to it when its content is replaced.
   */
  titleRef?: Ref<HTMLHeadingElement>;
  /** Layout classes only. */
  className?: string;
}

export function PageHeader({ title, description, actions, tabs, titleRef, className }: PageHeaderProps) {
  const list = tabs ? (
    <Tabs.List aria-label={tabs.label} activateOnFocus className="flex min-w-0 gap-1 border-b border-border-1">
      {tabs.items.map((tab) => (
        <Tabs.Tab
          key={tab.value}
          value={tab.value}
          className={cn(
            "relative flex h-control-height shrink-0 items-center gap-2 rounded px-3 type-label whitespace-nowrap text-text-secondary hover:text-text-primary",
            "data-active:text-text-primary data-active:after:absolute data-active:after:inset-x-3 data-active:after:-bottom-px data-active:after:border-b-2 data-active:after:border-platinum",
            HOVER_MOTION,
            FOCUS_RING,
          )}
        >
          {tab.label}
          {tab.count !== undefined ? <span className="type-caption text-text-muted tabular-nums">{tab.count}</span> : null}
        </Tabs.Tab>
      ))}
    </Tabs.List>
  ) : null;
  const withPanel = tabs !== undefined && tabs.panel !== undefined;
  const header = (
    <header data-slot="page-header" className={cn("flex min-w-0 flex-col gap-4", className)}>
      <div className="flex min-w-0 items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h1
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className={cn("type-h1 text-text-primary", titleRef && "rounded-xs outline-hidden focus-visible:focus-ring")}
          >
            {title}
          </h1>
          {description ? <p className="type-body text-text-secondary">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {tabs && !withPanel ? (
        <Tabs.Root value={tabs.value} onValueChange={(value) => tabs.onValueChange(String(value))}>
          {list}
        </Tabs.Root>
      ) : (
        list
      )}
    </header>
  );
  if (!tabs || !withPanel) return header;
  return (
    <Tabs.Root value={tabs.value} onValueChange={(value) => tabs.onValueChange(String(value))} className="flex min-w-0 flex-col gap-6">
      {header}
      <Tabs.Panel value={tabs.value} data-slot="page-tab-panel" className={cn("min-w-0 rounded", FOCUS_RING)}>
        {tabs.panel}
      </Tabs.Panel>
    </Tabs.Root>
  );
}
