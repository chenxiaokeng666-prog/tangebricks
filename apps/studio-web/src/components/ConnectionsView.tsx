import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { ENVIRONMENTS_UPDATED_EVENT, environmentsKey } from "../data/environments.ts";
import { activeRoleOf, can } from "../data/permissions.ts";
import { useStudioStore } from "../store.ts";
import { ConnectCloudflareModal } from "./ConnectCloudflareModal.tsx";

// Story 11.10: what is left of the legacy Connections view: the host of the legacy Connect Cloudflare wizard, until story
// 11.11 replaces it with a sheet. The Connections page (src/pages/connections) renders it; Connect Cloudflare and Replace
// token there, and the shell's "Connect my Cloudflare account" choice, open it through `openConnectCloudflare`. The open
// site asks the role helper again (AD-13), and a connected account sends the environments-updated event, so the page's
// summary, the top bar and the deploy state load again.

/** The event that opens the wizard; its detail may name the token being replaced. */
const OPEN_CF_WIZARD_EVENT = "studio:open-cf-wizard";

/** Opens the Connect Cloudflare wizard, or its Replace token step when `replaceTokenRef` is given. */
export function openConnectCloudflare(replaceTokenRef?: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_CF_WIZARD_EVENT, replaceTokenRef ? { detail: { replaceTokenRef } } : {}));
}

export function ConnectionsView() {
  const activeProjectId = useStudioStore((s) => s.activeProjectId);
  const activeOrgId = useStudioStore((s) => s.activeOrgId);
  const client = useContext(QueryClientContext);
  const [open, setOpen] = useState(false);
  const [replaceTokenRef, setReplaceTokenRef] = useState<string | null>(null);

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (!can("manage_connections", activeRoleOf(useStudioStore.getState())).allowed) return;
      const detail = (event as CustomEvent<{ replaceTokenRef?: string } | null>).detail;
      setReplaceTokenRef(detail?.replaceTokenRef ?? null);
      setOpen(true);
    };
    window.addEventListener(OPEN_CF_WIZARD_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_CF_WIZARD_EVENT, onOpen);
  }, []);

  // A wizard opened for one project never stays open on another.
  useEffect(() => setOpen(false), [activeProjectId]);

  return (
    <ConnectCloudflareModal
      open={open}
      orgId={activeOrgId ?? "org_default"}
      projectSlug={activeProjectId ?? ""}
      replaceTokenRef={replaceTokenRef}
      onClose={() => setOpen(false)}
      onConnected={() => {
        if (client && activeProjectId) void client.invalidateQueries({ queryKey: environmentsKey(activeProjectId) });
        window.dispatchEvent(new CustomEvent(ENVIRONMENTS_UPDATED_EVENT));
      }}
    />
  );
}
