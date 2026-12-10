import { useStudioStore } from "../store.ts";

// Story 11.23: the environment chip's Upgrades line and the brick inspector's Upgrades link open the Deploys page at its
// Upgrades section (`/p/$project/deploys?section=upgrades`), which scrolls to the list and focuses it. Reading the list
// needs no role; its Review (the deploy plan sheet at its Upgrades) asks for `deploy` there.

export function openDeploysUpgrades(): void {
  // The section first (no navigation of its own), then the page: one history entry. Already on Deploys, the page change
  // is a no-op and the navigation writes the section.
  useStudioStore.setState((state) => ({ view: { ...state.view, deploysSection: "upgrades" } }));
  useStudioStore.getState().setActiveNav("deploys");
}
