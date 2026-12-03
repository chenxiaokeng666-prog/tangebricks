import { describe, expect, it } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import { createEmptyBlueprint } from "@tangebricks/blueprint";
import { TOOLS } from "../src/index.ts";
import type { BlueprintClient } from "../src/index.ts";

// Story 1.35: validate_blueprint nudges an app that stores data but has no path for another agent or program
// (no public-api-keys, no audit-trail). A warning only: `ready` and the blocking lists are unchanged.

const validate = TOOLS.find((t) => t.name === "validate_blueprint")!;
const tasks = { name: "tasks", fields: [{ name: "title", type: "text", required: true }] };

type Body = { ready: boolean; needs: unknown[]; issues: unknown[]; assemblerErrors: unknown[]; warnings?: Array<{ code: string; message: string }> };

async function validateState(overrides: Record<string, unknown>): Promise<Body> {
  const state = { ...createEmptyBlueprint("p1"), ...overrides };
  const blueprint = { getProject: async () => ({ project: "p1", revision: 1, state }) } as unknown as BlueprintClient;
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } as never;
  const res = await validate.run({ catalog, blueprint, db }, { project: "p1" } as never);
  return JSON.parse(res.text) as Body;
}

const brick = (id: string) => ({ id, config: {} });
const BASE_BRICKS = ["workspace-context", "multi-workspace", "dynamic-entities"].filter((id) => id in catalog.bricks).map(brick);

describe("validate_blueprint: no agent access path (story 1.35)", () => {
  it("warns when the app has entities but neither public-api-keys nor audit-trail", async () => {
    const body = await validateState({ bricks: BASE_BRICKS, entities: [tasks] });
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings![0]!.code).toBe("NO_AGENT_ACCESS");
    expect(body.warnings![0]!.message).toContain("public-api-keys");
    expect(body.warnings![0]!.message).toContain("audit-trail");
  });

  it("does not warn when public-api-keys and audit-trail are enabled", async () => {
    const body = await validateState({ bricks: [...BASE_BRICKS, brick("public-api-keys"), brick("audit-trail")], entities: [tasks] });
    expect(body.warnings).toBeUndefined();
  });

  it("does not warn when the app has no entities", async () => {
    const body = await validateState({ bricks: BASE_BRICKS });
    expect(body.warnings).toBeUndefined();
  });

  it("does not warn when exactly one of the two bricks is enabled (the trigger is neither, not both)", async () => {
    for (const id of ["public-api-keys", "audit-trail"]) {
      const body = await validateState({ bricks: [...BASE_BRICKS, brick(id)], entities: [tasks] });
      expect(body.warnings, id).toBeUndefined();
    }
  });

  it("is a warning, never a blocker: in every case ready follows only the blocking lists, which never carry it", async () => {
    const cases = [
      { bricks: BASE_BRICKS, entities: [tasks] },
      { bricks: [...BASE_BRICKS, brick("public-api-keys"), brick("audit-trail")], entities: [tasks] },
      { bricks: BASE_BRICKS },
    ];
    for (const state of cases) {
      const body = await validateState(state);
      const blocking = [...body.needs, ...body.issues, ...body.assemblerErrors];
      expect(JSON.stringify(blocking)).not.toContain("NO_AGENT_ACCESS");
      expect(body.ready).toBe(blocking.length === 0);
    }
  });
});
