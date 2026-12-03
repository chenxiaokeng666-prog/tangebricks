// Story 7.12: Studio moved to Tailwind 4, and tailwind.config.ts became the @theme block in src/styles.css. Every
// name the old config defined, and every default-palette shade Studio uses, stays there as a legacy alias with its
// Tailwind 3 value, so pages render as before until their epic redesigns them (AD-3).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const studioWebRoot = resolve(import.meta.dirname, "..");
const css = readFileSync(resolve(studioWebRoot, "src/styles.css"), "utf8");
const theme = css.match(/@theme\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

function themeValue(name: string): string | undefined {
  return theme.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]?.trim();
}

function hexToRgb(hex: string): string {
  const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

// The names and values tailwind.config.ts held (STUDIO_DESIGN_TOKENS).
const LEGACY_TOKENS: Record<string, string> = {
  "color-surface-base": "#020617",
  "color-surface-canvas": "#090d16",
  "color-surface-raised": "#0f172a",
  "color-surface-control": "#1e293b",
  "color-border": "#1e293b",
  "color-border-strong": "#334155",
  "color-text-primary": "#f1f5f9",
  "color-text-secondary": "#cbd5e1",
  "color-text-muted": "#94a3b8",
  "color-text-on-accent": "#020617",
  "color-accent": "#f59e0b",
  "color-accent-hover": "#fbbf24",
  "color-success": "#10b981",
  "color-success-text": "#34d399",
  "color-info": "#38bdf8",
  "spacing-base": "4px",
  "spacing-topbar-height": "56px",
  "spacing-left-panel-width": "256px",
  "spacing-canvas-grid": "22px",
  "radius-sm": "4px",
  "radius-md": "6px",
  "radius-lg": "8px",
  "radius-xl": "12px",
  "radius-full": "9999px",
  "font-sans": "Inter, system-ui, -apple-system, sans-serif",
  "font-mono": "JetBrains Mono, ui-monospace, SFMono-Regular, monospace",
};

// Default-palette shades the e2e suite reads through getComputedStyle; Tailwind 4 would give them as oklch().
const PALETTE_IN_E2E: Record<string, string> = {
  "color-slate-900": "#0f172a",
  "color-slate-950": "#020617",
  "color-amber-200": "#fde68a",
};

describe("legacy colour aliases in styles.css", () => {
  it("imports Tailwind 4 and has no Tailwind 3 directives", () => {
    expect(css).toContain('@import "tailwindcss";');
    expect(css).not.toMatch(/@tailwind\s/);
    expect(theme).not.toBe("");
  });

  it.each(Object.entries(LEGACY_TOKENS))("keeps --%s at its Tailwind 3 value", (name, value) => {
    expect(themeValue(name)).toBe(value);
  });

  it.each(Object.entries(PALETTE_IN_E2E))("keeps --%s as Tailwind 3 hex, not OKLCH", (name, value) => {
    expect(themeValue(name)).toBe(value);
  });

  it("defines no palette colour in OKLCH", () => {
    expect(theme).not.toMatch(/oklch\(/i);
  });

  it("gives the three colours the e2e suite asserts", () => {
    const rgbs = [...theme.matchAll(/--color-[a-z0-9-]+:\s*(#[0-9a-f]{3,6});/gi)].map((m) => hexToRgb(m[1]!.toLowerCase()));
    for (const expected of ["rgb(15, 23, 42)", "rgb(2, 6, 23)", "rgb(253, 230, 138)"]) {
      expect(rgbs).toContain(expected);
    }
    expect(hexToRgb(themeValue("color-surface-raised")!)).toBe("rgb(15, 23, 42)");
    expect(hexToRgb(themeValue("color-surface-base")!)).toBe("rgb(2, 6, 23)");
    expect(hexToRgb(themeValue("color-amber-200")!)).toBe("rgb(253, 230, 138)");
  });

  it("keeps Tailwind 3's default border and ring colours and hover on every device", () => {
    expect(css).toMatch(/::file-selector-button\s*\{\s*border-color:\s*#e5e7eb;/);
    expect(themeValue("default-ring-color")).toBe("rgb(59 130 246 / 0.5)");
    expect(css).toContain("@custom-variant hover (&:hover);");
  });

  it("uses no Tailwind 3 class names that changed meaning in Tailwind 4", () => {
    const sources = readdirSync(resolve(studioWebRoot, "src"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx"))
      .map((f) => readFileSync(resolve(studioWebRoot, "src", f), "utf8"));
    for (const text of sources) {
      expect(text).not.toMatch(/\boutline-none\b/);
      // A bare `rounded` inside a class string (4px in Tailwind 3; now `rounded-sm`).
      expect(text).not.toMatch(/["'`]([^"'`\n]* )?rounded( [^"'`\n]*)?["'`]/);
    }
  });

  it("is the only Tailwind configuration: tailwind.config.ts is gone", () => {
    expect(() => readFileSync(resolve(studioWebRoot, "tailwind.config.ts"))).toThrow();
  });
});
