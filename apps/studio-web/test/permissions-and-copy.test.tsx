// Story 7.10 (AD-13, AD-10): the role helper and the copy module. Every role against every action; an unloaded role;
// a known and an unknown API error; readiness copy with its fix action.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { describeError, errorCopy, errorText, GENERIC_ERROR } from "../src/copy/errors.ts";
import { readinessCopy, subjectFromPath, subjectOfNeed } from "../src/copy/readiness.ts";
import { can, PERMISSIONS, ROLE_NOT_LOADED, STUDIO_ACTIONS, STUDIO_ROLES, useCan } from "../src/data/permissions.ts";
import { useStudioStore } from "../src/store.ts";
import type { StudioOrgRole } from "../src/types.ts";

// The expected matrix, written out separately from PERMISSIONS so a slip in either shows.
const BUILDER_ACTIONS = new Set(STUDIO_ACTIONS.filter((a) => a !== "manage_members"));
function expected(role: StudioOrgRole, action: (typeof STUDIO_ACTIONS)[number]): boolean {
  if (role === "viewer") return false;
  if (action === "manage_members") return role === "owner" || role === "admin";
  return BUILDER_ACTIONS.has(action);
}

const ROLE_WORD: Record<StudioOrgRole, string> = { owner: "Owners", admin: "Admins", builder: "Builders", viewer: "Viewers" };

describe("Story 7.10: can(action, role)", () => {
  for (const role of STUDIO_ROLES) {
    for (const action of STUDIO_ACTIONS) {
      test(`${role} × ${action}`, () => {
        const result = can(action, role);
        expect(result.allowed).toBe(expected(role, action));
        if (result.allowed) {
          expect(result.reason).toBeNull();
        } else {
          // A denial names the role and who to ask, as a plain sentence.
          expect(result.reason).toMatch(new RegExp(`^${ROLE_WORD[role]} can't .+\\. Ask an .+\\.$`));
          for (const allowedRole of PERMISSIONS[action]) expect(result.reason).toContain(allowedRole);
        }
      });
    }
  }

  test("the viewer's deploy reason reads as the plan says", () => {
    expect(can("deploy", "viewer").reason).toBe("Viewers can't deploy. Ask an owner, admin or builder.");
    expect(can("manage_members", "builder").reason).toBe("Builders can't manage members. Ask an owner or admin.");
  });

  test("an unknown or absent role may do nothing until it loads", () => {
    for (const action of STUDIO_ACTIONS) {
      expect(can(action, undefined)).toEqual({ allowed: false, reason: ROLE_NOT_LOADED });
      expect(can(action, null)).toEqual({ allowed: false, reason: ROLE_NOT_LOADED });
      expect(can(action, "editor" as StudioOrgRole)).toEqual({ allowed: false, reason: ROLE_NOT_LOADED });
    }
    expect(ROLE_NOT_LOADED).toBe("Your role in this organization hasn't loaded yet.");
  });
});

describe("Story 7.10: useCan reads the active org's role", () => {
  afterEach(() => act(() => useStudioStore.setState({ orgs: [], activeOrgId: null })));

  test("follows the active org and its role", () => {
    const { result } = renderHook(() => useCan("deploy"));
    expect(result.current).toEqual({ allowed: false, reason: ROLE_NOT_LOADED });
    act(() =>
      useStudioStore.setState({
        orgs: [
          { id: "o1", slug: "o1", name: "One", role: "builder" },
          { id: "o2", slug: "o2", name: "Two", role: "viewer" },
        ],
        activeOrgId: "o1",
      }),
    );
    expect(result.current.allowed).toBe(true);
    act(() => useStudioStore.setState({ activeOrgId: "o2" }));
    expect(result.current).toEqual({ allowed: false, reason: "Viewers can't deploy. Ask an owner, admin or builder." });
  });
});

describe("Story 7.10: API error copy", () => {
  test("a known code gets its sentence and fix", () => {
    const copy = errorCopy("FORBIDDEN_ROLE");
    expect(copy.known).toBe(true);
    expect(copy.sentence).toBe("Your role can't make this change.");
    expect(errorText("IMPORT_SPEC_TOO_LARGE")).toBe("The spec is larger than 2 MiB. Trim it to the operations you need and upload that.");
  });

  test("an unknown code gets the generic sentence, keeping the code for Details", () => {
    const copy = errorCopy("SOMETHING_NEW_42");
    expect(copy).toMatchObject({ ...GENERIC_ERROR, known: false, code: "SOMETHING_NEW_42" });
    expect(describeError({ error: { code: "SOMETHING_NEW_42", message: "boom" } })).toEqual({ text: errorText(null), details: "SOMETHING_NEW_42" });
    const thrown = Object.assign(new Error("Caller lacks mutate permission"), { code: "FORBIDDEN_ROLE" });
    expect(describeError(thrown)).toEqual({ text: errorText("FORBIDDEN_ROLE"), details: "FORBIDDEN_ROLE: Caller lacks mutate permission" });
  });

  test("an error with no code keeps the client's own sentence", () => {
    expect(describeError(new Error("Name is required."))).toEqual({ text: "Name is required.", details: null });
  });
});

describe("Story 7.10: readiness copy", () => {
  test("a missing secret reads as a sentence with the fix that jumps to the field", () => {
    const need = {
      code: "UNBOUND_BRICK_SECRET",
      path: "bricks.checkout-gateway.secrets.STRIPE_SECRET_KEY",
      message: 'brick "checkout-gateway" requires secret',
    };
    const copy = readinessCopy(need.code, subjectOfNeed(need));
    expect(copy.sentence).toBe("The checkout-gateway brick needs the secret STRIPE_SECRET_KEY.");
    expect(copy.fix).toBe("Add the key in the brick's settings.");
    expect(copy.action).toBe("Add the key");
  });

  test("a generated secret says Studio makes it", () => {
    const need = { code: "UNBOUND_BRICK_SECRET", path: "bricks.core-auth.secrets.JWT_SECRET", message: "Studio generates it on an approved preview deploy" };
    expect(readinessCopy(need.code, subjectOfNeed(need)).sentence).toContain("which Studio makes for you");
  });

  test("paths name the step and field", () => {
    expect(subjectFromPath("workflows.wf_1.nodes.n_2.data.amount")).toEqual({ workflow: "wf_1", step: "n_2", field: "amount" });
  });

  test("an unknown code gets a generic sentence and keeps the code", () => {
    const copy = readinessCopy("BRAND_NEW_NEED");
    expect(copy.known).toBe(false);
    expect(copy.code).toBe("BRAND_NEW_NEED");
    expect(copy.sentence).toBe("Something in the project needs attention.");
  });
});
