// Story 3.4: the manifest's permission fields and the permission-resolver capability. A brick declares the permissions
// its routes check (`permissions`) and the mutating routes that check none (`permissionExempt`, each with a reason);
// rbac-policy provides `permission-resolver`, and the assembler mounts its middleware on every API route.
import { describe, expect, test } from "vitest";
import { ManifestSchema, assemble } from "../src/index.ts";
import { catalog } from "../catalog.generated.ts";

const entryOf = (bricks: string[]) => {
  const result = assemble({ project: "perm-app", bricks }, catalog);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.files["src/index.ts"]!;
};

const base = {
  manifestVersion: 2,
  kind: "brick",
  id: "perm-brick",
  version: "1.0.0",
  trust: "first-party",
  provides: [],
  requires: [],
  worker: { package: "@x/perm-brick", routes: [] },
};
const issues = (patch: Record<string, unknown>) => {
  const parsed = ManifestSchema.safeParse({ ...base, ...patch });
  return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
};

describe("manifest permission fields (story 3.4)", () => {
  test("accepts permissions with one of the three default role sets, and exemptions with reasons", () => {
    expect(
      issues({
        permissions: [
          { id: "things.write", description: "Write things", defaultRoles: ["owner", "admin"] },
          { id: "things.delete", description: "Delete things", defaultRoles: ["owner"] },
          { id: "things.create", description: "Create things", defaultRoles: ["owner", "admin", "member"] },
        ],
        permissionExempt: [
          { method: "POST", path: "/things/webhook", reason: "signed webhook: verified by its signature", guard: "verifySignature", kind: "webhook" },
        ],
        permissionHelpers: [{ name: "thingGuard", reason: "checks the thing permission for every route" }],
      }),
    ).toEqual([]);
  });

  test("refuses a malformed id, a role set that is not one of the three, a repeated id, and an exemption without a reason", () => {
    const perm = (over: Record<string, unknown>) => ({ id: "things.write", description: "Write things", defaultRoles: ["owner"], ...over });
    expect(issues({ permissions: [perm({ id: "things" })] }).length).toBeGreaterThan(0);
    expect(issues({ permissions: [perm({ id: "Things.Write" })] }).length).toBeGreaterThan(0);
    expect(issues({ permissions: [perm({ defaultRoles: ["admin"] })] }).join()).toContain("defaultRoles must be");
    expect(issues({ permissions: [perm({ defaultRoles: ["owner", "member"] })] }).join()).toContain("defaultRoles must be");
    expect(issues({ permissions: [perm({ defaultRoles: ["owner", "superuser"] })] }).length).toBeGreaterThan(0);
    expect(issues({ permissions: [perm({}), perm({})] }).join()).toContain('permission "things.write" is declared more than once');
    expect(issues({ permissionExempt: [{ method: "POST", path: "/x", reason: "" }] }).length).toBeGreaterThan(0);
    expect(issues({ permissionExempt: [{ method: "POST", path: "/x" }] }).length).toBeGreaterThan(0);
    expect(issues({ permissionExempt: [{ method: "POST", path: "/x", reason: "a reason that is long enough" }] }).length).toBeGreaterThan(0);
    expect(issues({ permissions: [perm({ delegable: true })] }).length).toBeGreaterThan(0);
    expect(issues({ permissions: [perm({ defaultRoles: ["owner", "admin"], delegable: false })] })).toEqual([]);
    expect(issues({ permissionExempt: [{ method: "GET", path: "/x", reason: "reads are never mutating" }] }).length).toBeGreaterThan(0);
    // Story 3.8: every exemption says what kind of route it is, from a fixed list.
    const exempt = { method: "POST", path: "/x", reason: "operators only, by the operator check", guard: "platformOperatorRefusal" };
    expect(issues({ permissionExempt: [exempt] }).length).toBeGreaterThan(0);
    expect(issues({ permissionExempt: [{ ...exempt, kind: "admin-ish" }] }).length).toBeGreaterThan(0);
    expect(issues({ permissionExempt: [{ ...exempt, kind: "operator" }] })).toEqual([]);
  });

  test("worker.permissionResolver names a capability this brick provides", () => {
    const worker = { ...base.worker, permissionResolver: { export: "resolverMiddleware", capability: "permission-resolver" } };
    expect(issues({ worker }).join()).toContain('worker.permissionResolver capability "permission-resolver" is not listed in provides');
    expect(issues({ worker, provides: ["permission-resolver"] })).toEqual([]);
    expect(
      issues({ worker: { ...base.worker, permissionResolver: { export: "resolverMiddleware" } }, provides: ["permission-resolver"] }).length,
    ).toBeGreaterThan(0);
  });

  test("an app with two enabled bricks that declare a permission resolver is refused", () => {
    const rbac = catalog.bricks["rbac-policy"]!;
    const other = structuredClone(rbac);
    other.manifest.id = "other-resolver";
    other.manifest.worker.package = "@x/other-resolver";
    other.manifest.provides = ["other-permissions"];
    other.manifest.routePrefixes = [];
    other.manifest.worker.routes = [];
    other.manifest.worker.permissionResolver = { export: "otherResolver", capability: "other-permissions" };
    const c = { ...catalog, bricks: { ...catalog.bricks, "other-resolver": other } };
    const result = assemble({ project: "two-resolvers", bricks: ["multi-workspace", "rbac-policy", "other-resolver"] }, c);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("both provide a permission resolver; enable only one");
  });

  test("the catalog lists each production brick's permissions; rbac-policy provides the resolver", () => {
    const rbac = catalog.bricks["rbac-policy"]!.manifest;
    expect(rbac.provides).toContain("permission-resolver");
    expect(rbac.worker.permissionResolver).toEqual({ export: "permissionResolverMiddleware", capability: "permission-resolver" });
    expect(catalog.bricks["subscription-plans"]!.manifest.permissions?.map((p) => p.id)).toEqual(["subscriptions.change", "subscriptions.cancel"]);
    expect(catalog.bricks["multi-workspace"]!.manifest.permissions?.find((p) => p.id === "workspace.delete")?.defaultRoles).toEqual(["owner"]);
  });
});

describe("$permissions and qualified ids (story 3.4)", () => {
  test("rbac-policy's routes receive every enabled brick's declared permissions", () => {
    const entry = entryOf(["multi-workspace", "rbac-policy", "audit-trail"]);
    const rbac = entry.match(/createRbacRoutes\(\{(.*)\}\)/);
    expect(rbac).not.toBeNull();
    expect(rbac![1]).toContain('"brick":"audit-trail","id":"audit_events.record"');
    expect(rbac![1]).toContain('"brick":"multi-workspace","id":"members.set_role","defaultRoles":["owner","admin"],"delegable":false');
    expect(rbac![1]).toContain('"brick":"rbac-policy","id":"roles.write"');
  });

  test("two enabled bricks may not declare the same qualified permission", () => {
    const audit = catalog.bricks["audit-trail"]!;
    const twin = structuredClone(audit);
    twin.manifest.permissions = [...(twin.manifest.permissions ?? []), ...(twin.manifest.permissions ?? [])];
    const c = { ...catalog, bricks: { ...catalog.bricks, "audit-trail": twin } };
    const result = assemble({ project: "dup", bricks: ["multi-workspace", "audit-trail"] }, c);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join()).toContain("permission audit-trail/audit_events.record is declared more than once");
  });
});

describe("permission resolver mount (story 3.4)", () => {
  test("with rbac-policy, its resolver middleware is imported and mounted on every API route, before any brick's routes", () => {
    const entry = entryOf(["multi-workspace", "rbac-policy", "audit-trail"]);
    expect(entry).toMatch(/import \{[^}]*\bpermissionResolverMiddleware\b[^}]*\} from "@tangebricks\/rbac-policy";/);
    const mount = entry.indexOf('app.use("/api/*", permissionResolverMiddleware);');
    expect(mount).toBeGreaterThan(-1);
    expect(mount).toBeLessThan(entry.indexOf("app.route("));
  });

  test("without rbac-policy, nothing is mounted: the declared default roles decide", () => {
    const entry = entryOf(["multi-workspace", "audit-trail"]);
    expect(entry).not.toContain("permissionResolver");
  });
});
