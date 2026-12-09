import { createEmptyBlueprint } from "@tangebricks/blueprint";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioShell } from "../src/components/StudioShell.tsx";
import { useStudioStore } from "../src/store.ts";
import { DEFAULT_CATALOG, applyStudioOps } from "../src/types.ts";

// Story 11.10: the Connections page's own tests (secrets, app connections, the viewer) are test/connections-page.test.tsx;
// this file keeps the inspector's inline secret creation, which seals through the same store action.
describe("Connections & Secrets Center UI & Inline Inspector Secret Creation", () => {
  beforeEach(() => {
    const initialBp = applyStudioOps(
      createEmptyBlueprint("vault-ui-proj"),
      [
        {
          opId: "op-auth",
          type: "enable_brick",
          brickId: "core-auth",
          config: {},
        },
        {
          opId: "op-wh",
          type: "enable_brick",
          brickId: "webhook-gateway",
          config: {},
        },
        {
          opId: "op-wf",
          type: "add_workflow",
          workflow: {
            id: "wf-billing",
            name: "Billing Flow",
            trigger: { kind: "webhook", path: "/webhooks/stripe" },
            nodes: [
              {
                id: "node_trig_1",
                type: "core.webhook",
                label: "Webhook Trigger",
                data: { method: "post" },
              },
              {
                id: "node_http_1",
                type: "core.http_request",
                label: "Charge Customer API",
                data: { method: "post", timeoutMs: 5000 },
              },
            ],
            edges: [
              {
                id: "e-1",
                source: "node_trig_1",
                sourceHandle: "out",
                target: "node_http_1",
                targetHandle: "in",
              },
            ],
          },
        },
        {
          opId: "op-bind-wh",
          type: "bind_secret_ref",
          targetKind: "brick",
          targetId: "webhook-gateway",
          secretName: "WEBHOOK_SIGNING_SECRET",
          ref: "sec_stripe_wh",
        },
        {
          opId: "op-bind-http",
          type: "bind_secret_ref",
          targetKind: "connection",
          targetId: "node_http_1",
          secretName: "AUTHORIZATION_BEARER",
          ref: "sec_billing_api",
        },
      ],
      DEFAULT_CATALOG,
    );

    useStudioStore.getState().resetStore({
      user: { id: "u_owner", email: "owner@studio.dev", name: "Owner" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme Org", role: "owner" }],
      activeOrgId: "org_1",
      projects: [
        {
          project: "vault-ui-proj",
          orgId: "org_1",
          revision: 1,
          semanticHash: "h1",
          updatedAt: "2026-04-18T00:00:00Z",
        },
      ],
      activeProjectId: "vault-ui-proj",
      currentRevision: 1,
      projectState: initialBp,
      activeNav: "connections",
      secrets: [
        {
          id: "vault_vault-ui-proj_sec_stripe_wh",
          ref: "sec_stripe_wh",
          kind: "webhook_secret",
          label: "Stripe Webhook Signing Secret",
          appOrBrick: "webhook-gateway",
          envScope: "all",
          keyHint: "••••9182",
          status: "valid",
          usedBy: [
            {
              targetKind: "brick",
              targetId: "webhook-gateway",
              secretName: "WEBHOOK_SIGNING_SECRET",
            },
          ],
          updatedAt: "2026-04-18T00:00:00Z",
        },
        {
          id: "vault_vault-ui-proj_sec_billing_api",
          ref: "sec_billing_api",
          kind: "api_key",
          label: "Billing HTTP Bearer Key",
          appOrBrick: "core.http_request",
          envScope: "all",
          keyHint: "••••7341",
          status: "valid",
          usedBy: [
            {
              targetKind: "node",
              targetId: "node_http_1",
              secretName: "AUTHORIZATION_BEARER",
            },
          ],
          updatedAt: "2026-04-18T00:00:00Z",
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("supports inline secret creation and existing secret selection directly from the RightDock Inspector", async () => {
    // Story 10.4: the brick inspector (it replaced RightDock's) seals a new value under a fresh handle of the brick and
    // binds it in the same Save; a saved secret is picked from the same field.
    const sealed: Array<{ ref: string; bindTarget?: unknown }> = [];
    const committed: Array<Array<Record<string, unknown>>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/secrets") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { ref: string; kind: string; label: string; appOrBrick: string; value: string; bindTarget?: unknown };
        sealed.push(body);
        return new Response(
          JSON.stringify({
            secret: {
              id: `vault_vault-ui-proj_${body.ref}`,
              ref: body.ref,
              kind: body.kind,
              label: body.label,
              appOrBrick: body.appOrBrick,
              envScope: "all",
              keyHint: `••••${body.value.slice(-4)}`,
              status: "valid",
              usedBy: [],
              updatedAt: "2026-04-18T02:00:00Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/ops") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { ops: Array<Record<string, unknown>> };
        committed.push(body.ops);
        const state = applyStudioOps(useStudioStore.getState().projectState!, body.ops, DEFAULT_CATALOG);
        return new Response(
          JSON.stringify({
            revision: 2 + committed.length,
            semanticHash: `h${committed.length}`,
            state,
            readiness: { state: "Ready", ready: true, bricksCount: state.bricks.length, entitiesCount: 0, workflowsCount: 0, needs: [] },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ secrets: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Select brick `core-auth` in Inspector (which declares BETTER_AUTH_SECRET)
    useStudioStore.getState().selectItem({ kind: "brick", id: "core-auth" }, "bricks");

    render(<StudioShell />);

    const box = () => screen.getByTestId("inspector-secret-BETTER_AUTH_SECRET");
    const inspector = () => document.querySelector<HTMLElement>("[data-slot=inspector]")!;
    fireEvent.click(within(box()).getByRole("radio", { name: "Add new" }));
    fireEvent.change(within(box()).getByLabelText("Secret value"), { target: { value: "whsec_inline_secret_4455" } });
    fireEvent.click(within(inspector()).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(useStudioStore.getState().secrets.some((s) => s.ref === "sec_core_auth_better_auth_secret_key")).toBe(true);
    });
    await waitFor(() => expect(committed).toHaveLength(1));
    // Sealed without a binding of its own; the binding rides in the Save's one commit.
    expect(sealed[0]?.bindTarget).toBeUndefined();
    expect(committed[0]).toEqual([
      expect.objectContaining({
        type: "bind_secret_ref",
        targetKind: "brick",
        targetId: "core-auth",
        secretName: "BETTER_AUTH_SECRET",
        ref: "sec_core_auth_better_auth_secret_key",
      }),
    ]);
    expect(document.body.innerHTML).not.toContain("whsec_inline_secret_4455");
  });
});
