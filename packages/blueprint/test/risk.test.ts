import { describe, expect, test } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import {
  applyOps,
  classifyApplyRisk,
  classifyApprovalRisk,
  classifyOpsSafety,
  classifyProposalRisk,
  computeReadiness,
  computeSemanticDiff,
  createEmptyBlueprint,
  describeProposal,
  withProposalDescription,
} from "../src/index.ts";
import type { BlueprintState, Op, ProposalRecord } from "../src/index.ts";

const moneyState: BlueprintState = {
  ...createEmptyBlueprint("risk-money"),
  workflows: [
    {
      id: "wf-pay",
      name: "Charge Customer",
      nodes: [
        { id: "t1", type: "trigger.manual", data: {} },
        { id: "d1", type: "credit-wallet.debit", label: "Debit Credits", data: {} },
      ],
      edges: [],
    },
    { id: "wf-plain", name: "Invoice Billing Flow", nodes: [{ id: "p1", type: "transform.pick", label: "Pick Invoice Title", data: {} }], edges: [] },
  ],
};

describe("Story 8.2: the shared risk module (AD-9)", () => {
  test("the gate's machine reasons are unchanged", () => {
    expect(classifyApplyRisk([{ type: "add_entity", entity: { name: "x" } }])).toEqual({ risky: false, reasons: [] });
    expect(classifyApplyRisk([{ opId: "c1", type: "configure_brick", brickId: "subscription-plans", config: { planCredits: "free:100" } }]).reasons).toEqual([
      "money setting: configure_brick:subscription-plans",
    ]);
    expect(classifyApplyRisk([{ opId: "r1", type: "remove_entity", name: "invoices" }]).reasons).toEqual(["destructive: remove_entity:r1"]);
    expect(classifyApplyRisk([{ type: "update_node", workflowId: "wf-pay", nodeId: "d1" }], { currentState: moneyState }).reasons).toEqual([
      "money setting: update_node:wf-pay (holds a money node)",
    ]);
    expect(classifyApplyRisk([{ type: "set_metadata", metadata: { displayName: "x" } }], { liveProduction: true }).reasons).toEqual([
      "production: the project has a live production deployment, so a direct edit would reach it",
    ]);
    expect(classifyOpsSafety([{ opId: "a", type: "add_node", workflowId: "w", node: { type: "checkout-gateway.charge" } }])).toEqual({
      destructiveHint: false,
      moneyAffectingHint: true,
      destructiveOps: [],
      moneyAffectingOps: ["add_node:checkout-gateway.charge"],
    });
  });

  test("a money setting is risky and named in plain words", () => {
    const risk = classifyProposalRisk([{ opId: "c1", type: "configure_brick", brickId: "subscription-plans", config: { planCredits: "free:100" } }]);
    expect(risk).toEqual({ level: "risky", reasons: ["Changes a money setting: plan credits in Subscription plans"] });
  });

  test("a plain edit is normal with no reasons", () => {
    expect(
      classifyProposalRisk([{ opId: "u1", type: "update_node", workflowId: "wf-plain", nodeId: "p1", label: "Pick Title" }], { currentState: moneyState }),
    ).toEqual({
      level: "normal",
      reasons: [],
    });
  });

  test("destructive, money-workflow, upgrade and production reasons", () => {
    expect(classifyProposalRisk([{ opId: "r1", type: "remove_entity", name: "invoices" }]).reasons).toEqual(["Deletes the table Invoices"]);
    expect(classifyProposalRisk([{ opId: "r2", type: "remove_node", workflowId: "wf-plain", nodeId: "p1" }], { currentState: moneyState }).reasons).toEqual([
      "Deletes the step Pick Invoice Title from Invoice Billing Flow",
    ]);
    expect(classifyProposalRisk([{ opId: "r3", type: "remove_workflow", workflowId: "wf-plain" }], { currentState: moneyState }).reasons).toEqual([
      "Deletes the workflow Invoice Billing Flow",
    ]);
    expect(classifyProposalRisk([{ opId: "e1", type: "connect_edges", workflowId: "wf-pay", edges: [] }], { currentState: moneyState }).reasons).toEqual([
      "Changes a workflow that moves money: Charge Customer",
    ]);
    expect(classifyProposalRisk([{ opId: "m1", type: "set_metadata", metadata: { catalogVersion: "2.0.0" } }]).reasons).toEqual([
      "Upgrades the bricks to another catalog version",
    ]);
    expect(classifyProposalRisk([{ opId: "i1", type: "set_integration", app: "petstore", integration: null }]).reasons).toEqual([
      "Removes the imported API Petstore",
    ]);
    expect(classifyProposalRisk([{ opId: "s1", type: "set_assets", assets: { "index.html": "x" } }]).reasons).toEqual([
      "Replaces the public files of your app",
    ]);
    expect(classifyProposalRisk([{ opId: "x", type: "add_entity", entity: {} }], { liveProduction: true }).reasons).toEqual([
      "Your app is live in production, so this change reaches it",
    ]);
  });

  test("reasons never carry op types or ids", () => {
    const risk = classifyProposalRisk(
      [
        { opId: "op-1", type: "remove_brick", brickId: "credit-wallet" },
        { opId: "op-2", type: "add_node", workflowId: "wf-plain", node: { id: "n", type: "credit-wallet.debit", data: {} } },
        { opId: "op-3", type: "bind_secret_ref", targetId: "checkout-gateway", secretName: "KEY", ref: "sec_x", targetKind: "brick" },
      ],
      { currentState: moneyState },
    );
    expect(risk.level).toBe("risky");
    expect(risk.reasons).toEqual([
      "Removes a money brick: Credit wallet",
      "Adds a money step to Invoice Billing Flow: Credit wallet debit",
      "Changes the keys of a money brick: Checkout gateway",
      "Removes the brick Credit wallet",
    ]);
    for (const reason of risk.reasons) expect(reason).not.toMatch(/_|op-|wf-/);
  });

  test("an approval is risky for a production deploy or a destructive migration", () => {
    expect(classifyApprovalRisk({ action: "deploy", env: "production", summary: {} })).toEqual({ level: "risky", reasons: ["Deploys to production"] });
    expect(classifyApprovalRisk({ action: "promote", env: "production" }).reasons).toEqual(["Deploys to production"]);
    expect(classifyApprovalRisk({ action: "rollback", env: "production" }).reasons).toEqual(["Rolls back production"]);
    expect(classifyApprovalRisk({ action: "sandbox_deploy", env: "preview" })).toEqual({ level: "normal", reasons: [] });
    expect(classifyApprovalRisk({ action: "deploy", env: "preview", summary: { migrations: [{ name: "0002_drop_notes", destructive: false }] } })).toEqual({
      level: "normal",
      reasons: [],
    });
    expect(
      classifyApprovalRisk({ action: "deploy", env: "preview", summary: { migrations: [{ name: "0003_drop_invoices", destructive: true }] } }).reasons,
    ).toEqual(["Runs a migration that can delete data: 0003_drop_invoices"]);
    expect(classifyApprovalRisk({ action: "deploy", env: "preview", summary: { destructiveWarnings: 2 } }).reasons).toEqual([
      "Runs a migration that can delete data",
    ]);
    expect(classifyApprovalRisk({ action: "revert", env: null, summary: null })).toEqual({ level: "normal", reasons: [] });
  });

  test("describeProposal and an old proposal described on read", () => {
    const base = createEmptyBlueprint("risk-describe");
    const ops: Op[] = [{ opId: "c1", type: "enable_brick", brickId: "credit-wallet" }];
    const applied = applyOps(base, ops, catalog);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const diff = computeSemanticDiff(base, applied.state);
    const described = describeProposal(ops, diff, { currentState: base });
    expect(described).toEqual({
      plainSummary: "Adds the brick Credit wallet",
      plainSummaryDetails: [],
      risk: { level: "risky", reasons: ["Turns on a money brick: Credit wallet"] },
    });

    const old: ProposalRecord = {
      proposalId: "prop_old",
      project: "risk-describe",
      baseRev: 0,
      actor: { type: "agent", id: "agent:mcp" },
      ops,
      summary: "Enable brick credit-wallet",
      status: "pending",
      diff,
      proposedState: applied.state,
      proposedReadiness: computeReadiness(applied.state, catalog),
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const read = withProposalDescription(old);
    expect(read.summary).toBe("Enable brick credit-wallet");
    expect(read.plainSummary).toBe("Adds the brick Credit wallet");
    expect(read.risk).toEqual(described.risk);
    // A stored description is kept as it is.
    const stored = { ...old, plainSummary: "Stored", plainSummaryDetails: [], risk: { level: "normal" as const, reasons: [] } };
    expect(withProposalDescription(stored)).toBe(stored);
    // A broken old row never throws.
    const broken = withProposalDescription({ ...old, diff: null as never });
    expect(broken.plainSummary).toBe("Enable brick credit-wallet");
    expect(broken.risk?.level).toBe("risky");
  });
});
