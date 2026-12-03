// Story 7.4: Tooltip, Menu and Popover open by keyboard, close on Esc and return focus to the trigger; Link goes
// through the router inside Studio and opens a new tab, safely, outside it.
import { CopyIcon, DotsThreeIcon, PencilSimpleIcon, TrashIcon } from "@phosphor-icons/react";
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/ui/button.tsx";
import { ExternalLink, Link } from "../../src/ui/link.tsx";
import { Menu } from "../../src/ui/menu.tsx";
import { Popover } from "../../src/ui/popover.tsx";
import { Tooltip, TooltipProvider } from "../../src/ui/tooltip.tsx";

afterEach(cleanup);

describe("Tooltip", () => {
  it("opens on keyboard focus and on hover, Esc closes it, and focus stays on the trigger", async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider delay={0}>
        <Tooltip content="Copies rev_0042 to the clipboard">
          <Button icon={CopyIcon}>Copy revision</Button>
        </Tooltip>
      </TooltipProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Copy revision" });
    await user.tab();
    await waitFor(() => expect(screen.getByText("Copies rev_0042 to the clipboard")).toBeTruthy());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Copies rev_0042 to the clipboard")).toBeNull());
    expect(document.activeElement).toBe(trigger);
    await user.tab();
    await user.hover(trigger);
    await waitFor(() => expect(screen.getByText("Copies rev_0042 to the clipboard")).toBeTruthy());
  });
});

describe("Menu", () => {
  const setup = () => {
    const rename = vi.fn();
    const remove = vi.fn();
    const exportCsv = vi.fn();
    render(
      <Menu
        trigger={<Button iconOnly variant="ghost" icon={DotsThreeIcon} aria-label="More actions" />}
        items={[
          { label: "Rename", icon: PencilSimpleIcon, kbd: "F2", onSelect: rename },
          { label: "Export as CSV", disabledReason: "The table is empty.", onSelect: exportCsv },
          { separator: true, key: "danger" },
          { label: "Delete table", icon: TrashIcon, danger: true, onSelect: remove },
        ]}
      />,
    );
    return { rename, remove, exportCsv, trigger: screen.getByRole("button", { name: "More actions" }) };
  };

  it("opens from the keyboard on the first item, runs an item with Enter, and returns focus", async () => {
    const user = userEvent.setup();
    const { rename, trigger } = setup();
    trigger.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole("menuitem", { name: /Rename/ })));
    await user.keyboard("{Enter}");
    expect(rename).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("Esc closes it and focus returns to the trigger; a disabled item says why and does not run", async () => {
    const user = userEvent.setup();
    const { exportCsv, remove, trigger } = setup();
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    const menu = await screen.findByRole("menu");
    // The reason is shown and is the item's description; the name stays the label.
    const exportItem = within(menu).getByRole("menuitem", { name: "Export as CSV" });
    expect(exportItem.getAttribute("aria-disabled")).toBe("true");
    expect(exportItem.textContent).toContain("The table is empty.");
    expect(document.getElementById(exportItem.getAttribute("aria-describedby")!)?.textContent).toBe("The table is empty.");
    await user.click(exportItem);
    expect(exportCsv).not.toHaveBeenCalled();
    const deleteItem = within(menu).getByRole("menuitem", { name: /Delete table/ });
    expect(deleteItem.dataset.danger).toBe("true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("Popover", () => {
  it("opens from the keyboard with focus inside, Esc and the close button close it, and focus returns", async () => {
    const user = userEvent.setup();
    render(
      <Popover trigger={<Button>Show what changes</Button>} title="What this deploy changes" description="Two workflows move to production.">
        <Button variant="primary" size="dense">
          Review changes
        </Button>
      </Popover>,
    );
    const trigger = screen.getByRole("button", { name: "Show what changes" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "What this deploy changes" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    await user.click(trigger);
    const again = await screen.findByRole("dialog", { name: "What this deploy changes" });
    await user.click(within(again).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("Link", () => {
  it("an external link opens a new tab with rel noopener noreferrer, an icon, and says so", () => {
    render(<ExternalLink href="https://developers.cloudflare.com/workers/">Cloudflare Workers docs</ExternalLink>);
    const link = screen.getByRole("link", { name: /Cloudflare Workers docs/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(link.textContent).toContain("(opens in a new tab)");
    expect(link.className).toContain("focus-visible:focus-ring");
  });

  it("an internal link navigates through the router", async () => {
    const user = userEvent.setup();
    // A small router whose paths are Studio's own, so the typed `to` checks against the registered route tree.
    const rootRoute = createRootRoute();
    const home = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <Link to="/_gallery">Open the next page</Link> });
    const next = createRoute({ getParentRoute: () => rootRoute, path: "/_gallery", component: () => <p>Next page</p> });
    const router = createRouter({ routeTree: rootRoute.addChildren([home, next]), history: createMemoryHistory({ initialEntries: ["/"] }) });
    render(<RouterProvider router={router} />);
    const link = await screen.findByRole("link", { name: "Open the next page" });
    expect(link.getAttribute("href")).toBe("/_gallery");
    expect(link.getAttribute("target")).toBeNull();
    await user.click(link);
    expect(await screen.findByText("Next page")).toBeTruthy();
  });

  it("an internal link is reached with Tab and followed with Enter", async () => {
    const user = userEvent.setup();
    const rootRoute = createRootRoute();
    const home = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <Link to="/_gallery">Open the next page</Link> });
    const next = createRoute({ getParentRoute: () => rootRoute, path: "/_gallery", component: () => <p>Next page</p> });
    const router = createRouter({ routeTree: rootRoute.addChildren([home, next]), history: createMemoryHistory({ initialEntries: ["/"] }) });
    render(<RouterProvider router={router} />);
    const link = await screen.findByRole("link", { name: "Open the next page" });
    await user.tab();
    expect(document.activeElement).toBe(link);
    await user.keyboard("{Enter}");
    expect(await screen.findByText("Next page")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/_gallery");
  });

  it("an external link is reached with Tab, and Enter activates it", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
    render(
      <ExternalLink href="https://developers.cloudflare.com/workers/" onClick={onClick}>
        Cloudflare Workers docs
      </ExternalLink>,
    );
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: /Cloudflare Workers docs/ }));
    await user.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
