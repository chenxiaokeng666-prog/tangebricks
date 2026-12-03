// Story 7.1 (AD-1): src/routeTree.gen.ts is generated from src/routes only; a stale or hand-edited tree fails here.
import { describe, expect, it } from "vitest";
import { generateRouteTree, readCommittedRouteTree } from "../scripts/check-route-tree.ts";

describe("route tree", () => {
  it("routeTree.gen.ts is what the generator makes from src/routes", async () => {
    expect(readCommittedRouteTree()).toBe(await generateRouteTree());
  });

  it("serves the Overview at /p/$project/overview and keeps a splat for the legacy app", () => {
    const tree = readCommittedRouteTree();
    expect(tree).toContain('fullPaths: "/" | "/$" | "/p/$project/overview";');
  });

  it("a hand edit to routeTree.gen.ts no longer matches", async () => {
    const edited = readCommittedRouteTree().replace('path: "/p/$project/overview"', 'path: "/p/$project/home"');
    expect(edited).not.toBe(await generateRouteTree());
  });
});
