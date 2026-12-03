// Story 7.3: the dev-only gallery at /_gallery shows the type ramp, Phosphor icons, every elevation level and the
// platinum material, all from tokens. The fonts are self-hosted, so no request leaves Studio's origin.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const tokensCss = readFileSync(resolve(import.meta.dirname, "../src/design/tokens.css"), "utf8");

function themeVar(name: string): string {
  const value = tokensCss.match(new RegExp(`\\n  --${name}: ([^;]+);`))?.[1];
  if (value === undefined) throw new Error(`tokens.css has no --${name}`);
  return value;
}

function utilityDecl(utility: string, property: string): string {
  const rule = tokensCss.match(new RegExp(`@utility ${utility} \\{\\n([^}]*)\\}`))?.[1];
  const value = rule?.match(new RegExp(`  ${property}: ([^;]+);`))?.[1];
  if (value === undefined) throw new Error(`tokens.css has no ${property} in @utility ${utility}`);
  return value;
}

// The font token each role uses, as tokens.css's type-<role> utility names it.
function roleFont(role: string): string {
  const family = utilityDecl(`type-${role}`, "font-family").match(/^var\(--(font-[a-z]+)\)$/)?.[1];
  if (!family) throw new Error(`type-${role} does not use a font token`);
  return family;
}

const ROLES = ["display", "h1", "h2", "lead", "body", "label", "caption", "micro", "mono", "mono-stat"];
const LEVELS = ["sunk", "1", "2", "3", "4"];

/** How the browser computes an authored value: applied to a probe element, so formats compare like for like. */
async function computedFor(page: Page, declarations: Record<string, string>, properties: string[]) {
  return page.evaluate(
    ({ declarations, properties }) => {
      const probe = document.createElement("div");
      for (const [property, value] of Object.entries(declarations)) probe.style.setProperty(property, value);
      document.body.append(probe);
      const cs = window.getComputedStyle(probe);
      const out = Object.fromEntries(properties.map((p) => [p, cs.getPropertyValue(p)]));
      probe.remove();
      return out;
    },
    { declarations, properties },
  );
}

test.describe("design gallery", () => {
  test("renders the type ramp, icons, elevation and platinum from tokens, same-origin only, and passes axe", async ({ page, baseURL }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));

    await page.goto("/_gallery");
    await expect(page.getByTestId("gallery")).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);

    // Type ramp: each role in its own family, features, optical size, size, tracking, weight and wrap.
    const optional = (name: string, fallback: string) => (tokensCss.includes(`\n  --${name}:`) ? themeVar(name) : fallback);
    for (const role of ROLES) {
      const sample = page.getByTestId(`gallery-type-${role}`);
      await expect(sample).toBeVisible();
      const font = roleFont(role);
      const declared: Record<string, string> = {
        "font-family": themeVar(font),
        "font-size": themeVar(`text-${role}`),
        "line-height": themeVar(`text-${role}--line-height`),
        "letter-spacing": optional(`text-${role}--letter-spacing`, "normal"),
        "font-weight": themeVar(`text-${role}--font-weight`),
        "font-feature-settings": optional(`${font}--font-feature-settings`, "normal"),
        "font-variation-settings": optional(`${font}--font-variation-settings`, "normal"),
        "text-wrap": /\n {2}text-wrap: /.test(tokensCss.match(new RegExp(`@utility type-${role} \\{\\n([^}]*)\\}`))?.[1] ?? "")
          ? utilityDecl(`type-${role}`, "text-wrap")
          : "wrap",
      };
      const properties = Object.keys(declared);
      const expected = await computedFor(page, declared, properties);
      const actual = await sample.evaluate((el, props) => {
        const cs = window.getComputedStyle(el);
        return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
      }, properties);
      expect(actual, role).toEqual(expected);
    }
    // Inter Display is Inter's optical size axis at its display end; h2 and body leave it to the browser.
    await expect(page.getByTestId("gallery-type-h1")).toHaveCSS("font-variation-settings", '"opsz" 32');
    await expect(page.getByTestId("gallery-type-body")).toHaveCSS("font-variation-settings", "normal");
    // Tracking, features and heading wrap actually reach the samples (not only equal to a default).
    await expect(page.getByTestId("gallery-type-h1")).not.toHaveCSS("letter-spacing", "normal");
    await expect(page.getByTestId("gallery-type-mono-stat")).not.toHaveCSS("letter-spacing", "normal");
    await expect(page.getByTestId("gallery-type-body")).toHaveCSS("font-feature-settings", '"cv11", "ss01", "tnum"'); // Chrome lists tags sorted
    await expect(page.getByTestId("gallery-type-mono")).toHaveCSS("font-feature-settings", '"tnum"');
    await expect(page.getByTestId("gallery-type-h2")).toHaveCSS("text-wrap", "balance");

    // The self-hosted fonts are loaded, not a fallback.
    const fontsLoaded = await page.evaluate(() => ({
      inter: document.fonts.check('600 24px "Inter Variable"'),
      geist: document.fonts.check('400 12.5px "Geist Mono Variable"'),
      faces: [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")),
    }));
    expect(fontsLoaded.inter).toBe(true);
    expect(fontsLoaded.geist).toBe(true);
    expect(fontsLoaded.faces).toEqual(expect.arrayContaining(["Inter Variable", "Geist Mono Variable"]));

    // Icons: Phosphor renders inline SVG.
    const icons = page.getByTestId("gallery-icons").locator("li > svg");
    expect(await icons.count()).toBeGreaterThanOrEqual(12);
    for (const svg of await icons.all()) {
      expect(await svg.evaluate((el) => el.namespaceURI === "http://www.w3.org/2000/svg" && el.querySelector("path") !== null)).toBe(true);
    }

    // Elevation: each sample's background and box-shadow are the generated elev-<level> utility's.
    for (const level of LEVELS) {
      const declared = { background: utilityDecl(`elev-${level}`, "background"), "box-shadow": utilityDecl(`elev-${level}`, "box-shadow") };
      const properties = ["background-color", "background-image", "box-shadow"];
      const expected = await computedFor(page, declared, properties);
      const actual = await page.getByTestId(`gallery-elev-${level}`).evaluate((el, props) => {
        const cs = window.getComputedStyle(el);
        return Object.fromEntries(props.map((p) => [p, cs.getPropertyValue(p)]));
      }, properties);
      expect(actual, `elev-${level}`).toEqual(expected);
      expect(actual["box-shadow"]).not.toBe("none");
    }

    // Platinum: the material's gradient.
    const platinumExpected = await computedFor(page, { background: utilityDecl("platinum", "background") }, ["background-image"]);
    const platinumActual = await page.getByTestId("gallery-platinum").evaluate((el) => window.getComputedStyle(el).backgroundImage);
    expect(platinumActual).toBe(platinumExpected["background-image"]);
    expect(platinumActual).toContain("linear-gradient");

    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);

    // Every request, fonts included, went to Studio's own origin.
    const origin = new URL(baseURL!).origin;
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter((url) => !url.startsWith("data:") && new URL(url).origin !== origin)).toEqual([]);
    expect(requests.some((url) => /inter-latin-opsz-normal\.woff2/.test(url))).toBe(true);
    expect(requests.some((url) => /geist-mono-latin-wght-normal\.woff2/.test(url))).toBe(true);
  });

  // The JetBrains Mono stack is pinned by test/legacy-colour-aliases.node.test.ts.
  test("legacy text keeps its Inter stack, and the legacy page stays same-origin", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto("/");
    await expect(page.getByTestId("auth-screen")).toBeVisible({ timeout: 15_000 });
    const legacy = await computedFor(page, { "font-family": "Inter, system-ui, -apple-system, sans-serif" }, ["font-family"]);
    expect(await page.locator("body").evaluate((el) => window.getComputedStyle(el).fontFamily)).toBe(legacy["font-family"]);
    const origin = new URL(page.url()).origin;
    expect(requests.filter((url) => !url.startsWith("data:") && new URL(url).origin !== origin)).toEqual([]);
  });
});
