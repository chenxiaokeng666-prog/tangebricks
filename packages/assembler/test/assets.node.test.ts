import { describe, expect, test } from "vitest";
import { assemble } from "../src/index.ts";
import { catalog } from "../catalog.generated.ts";

// Story 3.1: a blueprint's static assets (a template's public/ folder). Written to public/, declared in wrangler.jsonc,
// deterministic, checked with the deploy tool's rules, and refused with the stub identity (they are served without the key).

const base = { project: "assets-app", identity: "core-auth", bricks: ["multi-workspace", { id: "core-auth", config: { authProfile: "paid" } }] };
const PAGE = { "index.html": "<!doctype html><h1>hi</h1>", "css/site.css": "body{}" };

describe("blueprint assets", () => {
  test("are written under public/ and declared in wrangler.jsonc, and assembling is deterministic", () => {
    const first = assemble({ ...base, assets: PAGE }, catalog);
    const second = assemble({ ...base, assets: { "css/site.css": "body{}", "index.html": "<!doctype html><h1>hi</h1>" } }, catalog);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.files["public/index.html"]).toBe(PAGE["index.html"]);
    expect(first.files["public/css/site.css"]).toBe(PAGE["css/site.css"]);
    expect(first.files).toEqual(second.files);
    const wrangler = JSON.parse(first.files["wrangler.jsonc"]!.replace(/^\/\/.*\n/, "")) as { assets?: Record<string, unknown> };
    expect(wrangler.assets).toEqual({
      directory: "public",
      binding: "ASSETS",
      html_handling: "auto-trailing-slash",
      not_found_handling: "none",
      run_worker_first: true,
    });
  });

  test("a project without assets assembles exactly as before: no public/ file, no assets in wrangler.jsonc", () => {
    const plain = assemble(base, catalog);
    const empty = assemble({ ...base, assets: {} }, catalog);
    expect(plain.ok && empty.ok).toBe(true);
    if (!plain.ok || !empty.ok) return;
    expect(Object.keys(plain.files).some((p) => p.startsWith("public/"))).toBe(false);
    expect(plain.files["wrangler.jsonc"]).not.toContain('"assets"');
    expect(empty.files).toEqual(plain.files);
  });

  test("are refused with the stub identity", () => {
    const res = assemble({ project: "stub-assets", bricks: ["multi-workspace"], assets: PAGE }, catalog);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.join("\n")).toMatch(/identity "stub" cannot ship them/);
  });

  test.each([
    ["a path that would shadow the API", { "api/x.json": "{}" }, /reserved/],
    ["a path that would shadow the health probe", { healthz: "ok" }, /reserved/],
    ["a path that would shadow the deploy's routes", { "__px/events": "x" }, /reserved/],
    ["a path that climbs out", { "../secret": "x" }, /must start with|segments/],
    ["a hidden file", { ".env": "x" }, /hidden/],
    ["a file over 25 MiB", { "big.txt": "x".repeat(25 * 1024 * 1024 + 1) }, /25 MiB/],
  ])("%s is refused", (_label, assets, pattern) => {
    const res = assemble({ ...base, assets }, catalog);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.join("\n")).toMatch(pattern);
  });
});
