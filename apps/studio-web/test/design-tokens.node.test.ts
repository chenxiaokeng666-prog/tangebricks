// Story 7.1 (AD-4): src/design/tokens.json is the only source of design values; src/design/tokens.css is generated
// from it by scripts/build-tokens.ts and fails this suite when stale or hand-edited.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOKENS_CSS_PATH, buildTokensCss, readTokens } from "../scripts/build-tokens.ts";

const committed = () => readFileSync(TOKENS_CSS_PATH, "utf8").replace(/\r\n/g, "\n");

describe("design tokens", () => {
  it("tokens.css is what tokens.json generates (not stale, not hand-edited)", () => {
    expect(committed()).toBe(buildTokensCss(readTokens()));
  });

  it("a hand edit to tokens.css no longer matches", () => {
    const edited = committed().replace("--color-surface-0: #000000;", "--color-surface-0: #010101;");
    expect(edited).not.toBe(committed());
    expect(edited).not.toBe(buildTokensCss(readTokens()));
  });

  it("changing one colour in tokens.json changes tokens.css", () => {
    const tokens = readTokens() as { colors: Record<string, { $value: { components: number[]; hex: string } }> };
    tokens.colors["surface-0"]!.$value = { ...tokens.colors["surface-0"]!.$value, components: [0.0627, 0, 0], hex: "#100000" };
    const css = buildTokensCss(tokens);
    expect(css).toContain("--color-surface-0: #100000;");
    expect(css).not.toBe(committed());
  });

  it("has every DESIGN.md colour role, the radius tiers and the elevation classes", () => {
    const css = committed();
    for (const role of [
      "surface-0",
      "surface-1",
      "surface-2",
      "surface-3",
      "surface-4",
      "surface-sunk",
      "border-1",
      "border-2",
      "border-3",
      "border-4",
      "text-primary",
      "text-secondary",
      "text-muted",
      "platinum-high",
      "platinum",
      "platinum-low",
      "on-platinum",
      "status-ok",
      "status-warn",
      "status-danger",
      "status-info",
    ]) {
      expect(css).toMatch(new RegExp(`--color-${role}: [^;]+;`));
    }
    for (const radius of ["--radius-xs: 2px;", "--radius-sm: 3px;", "--radius: 4px;", "--radius-md: 6px;", "--radius-full: 9999px;"]) {
      expect(css).toContain(radius);
    }
    for (const level of ["sunk", "1", "2", "3", "4"]) {
      expect(css).toMatch(new RegExp(String.raw`@utility elev-${level} \{\n  background: [^;]+;\n  box-shadow: [^;]+;\n\}`));
    }
    expect(css).toContain("--text-body: 14px;");
    expect(css).toContain("--spacing-control-height: 32px;");
    expect(css).toContain("--duration-fast: 110ms;");
  });

  it("refuses a reference to a token that does not exist", () => {
    const tokens = readTokens() as { elevation: { sunk: { background: { $value: string } } } };
    tokens.elevation.sunk.background.$value = "{colors.no-such-role}";
    expect(() => buildTokensCss(tokens)).toThrow(/unresolved token reference/);
  });
});
