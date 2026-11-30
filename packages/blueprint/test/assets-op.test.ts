import { describe, expect, test } from "vitest";
import { catalog } from "@tangebricks/assembler/catalog";
import {
  applyOps,
  computeSemanticDiff,
  createEmptyBlueprint,
  exportBlueprintBundle,
  parseBlueprintBundle,
  semanticHash,
  toAssemblerBlueprint,
} from "../src/index.ts";

// Story 3.1: a project's static assets in Studio's blueprint state. One op (set_assets) replaces the set whole, the inverse
// restores the previous set, a bundle export/import carries them, and the semantic hash changes with them (so a changed
// page is a new revision) while a project without assets hashes exactly as before.

const PAGE = { "index.html": "<!doctype html><h1>hi</h1>", "app.js": "console.log(1)" };

function withAuth() {
  const applied = applyOps(
    createEmptyBlueprint("assets-op"),
    [
      { opId: "a1", type: "enable_brick", brickId: "multi-workspace" },
      { opId: "a2", type: "enable_brick", brickId: "core-auth" },
      { opId: "a3", type: "set_identity", identity: "core-auth" },
    ],
    catalog,
  );
  if (!applied.ok) throw new Error(JSON.stringify(applied.errors));
  return applied.state;
}

describe("set_assets", () => {
  test("sets the assets, in path order, and its inverse restores the previous set", () => {
    const state = withAuth();
    const applied = applyOps(state, [{ opId: "s1", type: "set_assets", assets: PAGE }], catalog);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(Object.keys(applied.state.assets ?? {})).toEqual(["app.js", "index.html"]);
    expect(applied.inverseOps).toEqual([{ opId: "s1:inv", type: "set_assets", assets: {} }]);
    const undone = applyOps(applied.state, applied.inverseOps, catalog);
    expect(undone.ok && undone.state.assets).toBeUndefined();
  });

  test("changes the semantic hash; a state without assets hashes as before", () => {
    const state = withAuth();
    const applied = applyOps(state, [{ opId: "s1", type: "set_assets", assets: PAGE }], catalog);
    if (!applied.ok) throw new Error("set_assets failed");
    expect(semanticHash(applied.state)).not.toBe(semanticHash(state));
    const edited = applyOps(applied.state, [{ opId: "s2", type: "set_assets", assets: { ...PAGE, "index.html": "<h1>changed</h1>" } }], catalog);
    if (!edited.ok) throw new Error("set_assets failed");
    expect(semanticHash(edited.state)).not.toBe(semanticHash(applied.state));
    const cleared = applyOps(edited.state, [{ opId: "s3", type: "set_assets", assets: {} }], catalog);
    if (!cleared.ok) throw new Error("set_assets failed");
    expect(semanticHash(cleared.state)).toBe(semanticHash(state));
  });

  test("a set too large for Studio's state is refused with ASSETS_TOO_LARGE (files and bytes)", () => {
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`f${i}.html`, "x"]));
    const tooMany = applyOps(withAuth(), [{ opId: "s1", type: "set_assets", assets: many }], catalog);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.errors[0]!.code).toBe("ASSETS_TOO_LARGE");
    const big = applyOps(withAuth(), [{ opId: "s2", type: "set_assets", assets: { "a.html": "x".repeat(512 * 1024 + 1) } }], catalog);
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.errors[0]!.code).toBe("ASSETS_TOO_LARGE");
    const fits = applyOps(withAuth(), [{ opId: "s3", type: "set_assets", assets: { "a.html": "x".repeat(512 * 1024) } }], catalog);
    expect(fits.ok).toBe(true);
  });

  test("the semantic diff of a set_assets shows each file: added with a preview, changed with sizes, hashes and a line diff, removed", () => {
    const base = applyOps(withAuth(), [{ opId: "s1", type: "set_assets", assets: PAGE }], catalog);
    if (!base.ok) throw new Error("set_assets failed");
    const next = applyOps(
      base.state,
      [{ opId: "s2", type: "set_assets", assets: { "index.html": "<!doctype html><h1>hi</h1>\n<script src=/evil.js></script>", "evil.js": "steal()" } }],
      catalog,
    );
    if (!next.ok) throw new Error("set_assets failed");
    const diff = computeSemanticDiff(base.state, next.state);
    expect(diff.isEmpty).toBe(false);
    expect(diff.assets!.requiresHumanApproval).toBe(true);
    expect(diff.assets!.added.map((f) => [f.path, f.preview])).toEqual([["evil.js", "steal()"]]);
    expect(diff.assets!.removed.map((f) => f.path)).toEqual(["app.js"]);
    const changed = diff.assets!.changed[0]!;
    expect(changed.path).toBe("index.html");
    expect(changed.before.sha256).not.toBe(changed.after.sha256);
    expect(changed.after.size).toBeGreaterThan(changed.before.size);
    expect(changed.diff).toContain("+<script src=/evil.js></script>");
    expect(changed.diff).toContain("--- a/index.html");
    expect(changed.truncated).toBe(false);
    // no asset change: nothing in the diff, no approval asked
    const same = computeSemanticDiff(base.state, base.state);
    expect(same.isEmpty).toBe(true);
    expect(same.assets).toBeUndefined();
  });

  test("a long asset diff is cut with a note", () => {
    const lines = (tag: string) => Array.from({ length: 400 }, (_, i) => `${tag} line ${i}`).join("\n");
    const a = applyOps(withAuth(), [{ opId: "s1", type: "set_assets", assets: { "a.txt": lines("old") } }], catalog);
    if (!a.ok) throw new Error("set_assets failed");
    const b = applyOps(a.state, [{ opId: "s2", type: "set_assets", assets: { "a.txt": lines("new") } }], catalog);
    if (!b.ok) throw new Error("set_assets failed");
    const change = computeSemanticDiff(a.state, b.state).assets!.changed[0]!;
    expect(change.truncated).toBe(true);
    expect(change.diff).toMatch(/more lines not shown/);
  });

  test("an invalid path is refused by the op's schema", () => {
    const res = applyOps(withAuth(), [{ opId: "s1", type: "set_assets", assets: { "../x": "y" } }], catalog);
    expect(res.ok).toBe(false);
  });

  test("a bundle export and import carries the assets, and the assembler gets them", () => {
    const applied = applyOps(withAuth(), [{ opId: "s1", type: "set_assets", assets: PAGE }], catalog);
    if (!applied.ok) throw new Error("set_assets failed");
    const bundle = exportBlueprintBundle(applied.state);
    expect(bundle.assets).toEqual({ "app.js": PAGE["app.js"], "index.html": PAGE["index.html"] });
    const parsed = parseBlueprintBundle(JSON.stringify(bundle), { targetProject: "assets-copy", catalog });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.state.assets).toEqual(bundle.assets);
    expect(parsed.ops.some((op) => op.type === "set_assets")).toBe(true);
    expect(toAssemblerBlueprint(parsed.state).assets).toEqual(bundle.assets);
  });
});
