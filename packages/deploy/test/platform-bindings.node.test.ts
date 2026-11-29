// Story 3.5: the Workers AI binding goes through the deploy path generically (R11). The assembler writes
// `"ai": { "binding": "AI" }` into the wrangler.jsonc of any app with a brick that declares an "ai" binding (llm-gateway),
// and a real upload attaches it as { type: "ai", name: "AI" } (Studio reads it with platformBindingsFromProjectFiles).
// The reference AI SaaS template enables llm-gateway, charged to the wallet with its caps, and grants no free credits.
import { describe, expect, test } from "vitest";
import { assemble } from "@poc/assembler";
import { catalog } from "../../assembler/catalog.generated.ts";
import { TWO_BRICK_BLUEPRINT } from "../../../test/support/blueprints.ts";
import { platformBindingsFromProjectFiles } from "../src/provisioner/index.ts";
import referenceBlueprint from "../../../presets/reference-ai-saas.blueprint.json" with { type: "json" };

type PresetBrick = string | { id: string; config?: Record<string, unknown> };

function assembled(blueprint: unknown): Record<string, string> {
  const result = assemble(blueprint as Parameters<typeof assemble>[0], catalog);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.files;
}

describe("Workers AI binding on the deploy path (story 3.5)", () => {
  test("an app with llm-gateway asks for the AI binding; Studio's upload gets { type: ai, name: AI }", () => {
    const files = assembled({ ...TWO_BRICK_BLUEPRINT, project: "ai-binding-app", bricks: [...TWO_BRICK_BLUEPRINT.bricks, "llm-gateway"] });
    expect(JSON.parse(files["wrangler.jsonc"]!.replace(/^\/\/.*\n/, "")).ai).toEqual({ binding: "AI" });
    expect(platformBindingsFromProjectFiles(files)).toEqual([{ type: "ai", name: "AI" }]);
    // /readyz does not need it: without the binding, llm-gateway answers 503 NOT_CONFIGURED on its own.
    expect(files["src/index.ts"]!.match(/const REQUIRED_BINDINGS[^\n]*/)?.[0]).not.toContain('"AI"');
  });

  test("an app without such a brick gets no AI binding", () => {
    const files = assembled(TWO_BRICK_BLUEPRINT);
    expect(JSON.parse(files["wrangler.jsonc"]!.replace(/^\/\/.*\n/, "")).ai).toBeUndefined();
    expect(platformBindingsFromProjectFiles(files)).toEqual([]);
  });

  test("a malformed AI binding is refused rather than uploaded; no wrangler.jsonc means no platform binding", () => {
    for (const ai of [{ binding: "ai-binding" }, { binding: 42 }, "AI", { binding: "" }]) {
      expect(() => platformBindingsFromProjectFiles({ "wrangler.jsonc": `// x\n${JSON.stringify({ ai })}` }), JSON.stringify(ai)).toThrow(/Workers AI binding/);
    }
    expect(platformBindingsFromProjectFiles({})).toEqual([]);
    expect(platformBindingsFromProjectFiles({ "wrangler.jsonc": "not json" })).toEqual([]);
  });

  test("an AI binding named like a platform binding, or like another binding of the app, is refused", () => {
    const wrangler = (extra: Record<string, unknown>) => ({ "wrangler.jsonc": `// x\n${JSON.stringify({ ...extra })}` });
    for (const name of ["DB", "ASSETS", "GRAPH_RUNNER", "POC_ACCESS_KEY", "PX_ENVIRONMENT", "PX_ANYTHING", "BRICK_X"]) {
      expect(() => platformBindingsFromProjectFiles(wrangler({ ai: { binding: name } })), name).toThrow(/reserves/);
    }
    for (const extra of [
      { r2_buckets: [{ binding: "AI_STORE" }] },
      { services: [{ binding: "AI_STORE" }] },
      { queues: { producers: [{ binding: "AI_STORE" }] } },
      { vars: { AI_STORE: "" } },
    ]) {
      expect(() => platformBindingsFromProjectFiles(wrangler({ ai: { binding: "AI_STORE" }, ...extra })), JSON.stringify(extra)).toThrow(/already uses/);
    }
  });

  test("the assembler accepts an ai binding only from a first-party brick in the app's Worker, under a free name", () => {
    const withLlm = (manifest: Record<string, unknown>) => {
      const entry = catalog.bricks["llm-gateway"]!;
      return { bricks: { ...catalog.bricks, "llm-gateway": { ...entry, manifest: { ...entry.manifest, ...manifest } } } } as typeof catalog;
    };
    // Billing "none", so an isolated llm-gateway is not refused first for its wallet capability.
    const blueprint = {
      ...TWO_BRICK_BLUEPRINT,
      project: "ai-binding-app",
      bricks: [...TWO_BRICK_BLUEPRINT.bricks, { id: "llm-gateway", config: { billingMode: "none" } }],
    };
    const errorsWith = (manifest: Record<string, unknown>) => {
      const result = assemble(blueprint as Parameters<typeof assemble>[0], withLlm(manifest));
      return result.ok ? [] : result.errors;
    };
    expect(errorsWith({})).toEqual([]);
    // An isolated brick cannot take the wallet capability; without it, the ai binding is what is refused.
    const worker = catalog.bricks["llm-gateway"]!.manifest.worker;
    const noCharger = {
      ...worker,
      routes: worker.routes.map((r) => ({ ...r, options: Object.fromEntries(Object.entries(r.options).filter(([k]) => k !== "charger")) })),
    };
    expect(errorsWith({ trust: "untrusted", isolation: "dispatch", worker: noCharger }).join("\n")).toMatch(/only a first-party brick with isolation "none"/);
    expect(errorsWith({ isolation: "dispatch", worker: noCharger }).join("\n")).toMatch(/only a first-party brick with isolation "none"/);
    for (const name of ["DB", "ASSETS", "GRAPH_RUNNER", "PX_AI", "POC_ACCESS_KEY"]) {
      expect(errorsWith({ bindings: { [name]: "ai" } }).join("\n"), name).toMatch(/reserves/);
    }
    // A name another brick's binding already uses (credit-wallet's or a declared one) is refused too.
    expect(errorsWith({ bindings: { AI: "ai", AI_DUP: "r2" } }).join("\n")).toBe("");
    expect(errorsWith({ bindings: { AI: "ai" }, secrets: ["AI"] }).join("\n")).toMatch(/already used/);
  });
});

describe("the reference AI SaaS template (story 3.5)", () => {
  const bricks = referenceBlueprint.bricks as PresetBrick[];
  const llm = bricks.find((b): b is { id: string; config: Record<string, unknown> } => typeof b === "object" && b.id === "llm-gateway");

  test("enables llm-gateway on Workers AI, charged to the wallet, with a model rate and the cost caps", () => {
    expect(llm?.config).toEqual({
      billingMode: "wallet",
      dailyCallCap: 200,
      maxTokens: 256,
      models: "@cf/ibm-granite/granite-4.0-h-micro:0.1:0.5",
      workspaceDailyCallCap: 50,
    });
    expect(bricks).toContain("credit-wallet");
    const files = assembled(referenceBlueprint);
    expect(platformBindingsFromProjectFiles(files)).toEqual([{ type: "ai", name: "AI" }]);
    const routes = files["src/index.ts"]!.match(/createAiRoutes\(([^)]*)\)/)?.[1] ?? "";
    expect(routes).toContain('provider: "workers-ai"');
    expect(routes).toContain('billing: "wallet"');
    expect(routes).toContain("charger: walletCharger");
    expect(routes).toContain("dailyCallCap: 200");
    expect(routes).toContain("workspaceDailyCallCap: 50");
    expect(routes).toContain("maxTokens: 256");
  });

  test("grants no free credits to new sign-ups: no plan credits, and the only credit-granting graph needs the access key", () => {
    const plans = bricks.find((b) => (typeof b === "string" ? b : b.id) === "subscription-plans");
    const planCredits = typeof plans === "object" ? plans.config?.planCredits : undefined;
    expect(planCredits ?? "").toBe("");
    expect(catalog.bricks["subscription-plans"]!.manifest.settings.planCredits).toMatchObject({ default: "" });
    const files = assembled(referenceBlueprint);
    // No plan-credit sweep is scheduled at all.
    expect(files["src/index.ts"]).not.toMatch(/runPlanCreditSweep/);
    // credit_grant_flow is a graph run only through the signed, keyed Workflow trigger; no brick route grants credits on
    // sign-up (core-auth and multi-workspace never reach the wallet).
    const grantGraphs = (referenceBlueprint.workflows as Array<{ id: string; trigger?: { kind?: string } }>).map((w) => w.id);
    expect(grantGraphs).toEqual(["credit_grant_flow"]);
    for (const id of ["core-auth", "multi-workspace"]) {
      expect(JSON.stringify(catalog.bricks[id]!.manifest.worker.routes)).not.toContain("credit-wallet");
    }
  });
});
