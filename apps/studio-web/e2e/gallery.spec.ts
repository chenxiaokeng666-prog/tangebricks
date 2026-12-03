// Story 7.3: the dev-only gallery at /_gallery shows the type ramp, Phosphor icons, every elevation level and the
// platinum material, all from tokens. The fonts are self-hosted, so no request leaves Studio's origin. Story 7.4 adds
// the form controls and popups of src/ui, each in every state.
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

// Every state the gallery shows for each control of story 7.4 (component-specs 1-4, and the popups).
const CONTROL_STATES: Record<string, string[]> = {
  button: [
    "primary",
    "secondary",
    "ghost",
    "danger",
    "icon-only",
    "dense",
    "loading",
    "loading-demo",
    "disabled-primary",
    "disabled",
    "disabled-danger",
    "long-label",
  ],
  link: ["internal", "external", "in-text"],
  input: ["default", "helper", "error", "disabled", "search", "long-value", "error-timing"],
  textarea: ["default", "error", "disabled"],
  select: ["default", "chosen", "long-value", "error", "disabled", "loading", "dense"],
  combobox: ["default", "chosen", "error", "disabled", "loading"],
  expression: ["pills", "mixed", "raw", "error", "disabled", "loading"],
  secret: ["saved", "new", "none-saved", "error", "disabled", "loading"],
  checkbox: ["unchecked", "checked", "indeterminate", "description", "disabled", "error"],
  switch: ["off", "on", "disabled", "error"],
  radio: ["vertical", "horizontal", "disabled", "error"],
  slider: ["default", "step", "disabled", "error"],
  tooltip: ["default"],
  menu: ["default"],
  popover: ["default"],
};

// Every field's error cell, and the error it shows: the text is visible and the control is marked invalid.
const ERROR_CELLS: Record<string, string> = {
  input: "Use a whole number from 0 to 10.",
  textarea: "Close the quote after 'paid'.",
  select: "Choose where this deploy goes.",
  combobox: "Choose a table this step can read.",
  expression: "Pick a number field, such as amount.",
  secret: "Choose a saved secret or add a new one.",
  checkbox: "Tick this to confirm the delete.",
  switch: "Live sync needs a webhook URL. Add one above.",
  radio: "Choose what happens when a run fails.",
  slider: "A timeout of 0 stops every run. Use 1 or more.",
};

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

  // Story 7.4: the form controls and popups of src/ui, each in every state its spec names (component-specs 1-4).
  test("shows every form control and popup in every state, with the focus ring, sizes and keyboard popups, and passes axe", async ({ page }) => {
    await page.goto("/_gallery");
    await expect(page.getByTestId("gallery")).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);

    for (const [control, states] of Object.entries(CONTROL_STATES)) {
      for (const state of states) await expect(page.getByTestId(`gallery-state-${control}-${state}`), `${control} ${state}`).toBeVisible();
    }
    // No cell the list above does not name: a new state joins the list, so this test keeps covering it.
    const cells = await page.locator('[data-testid^="gallery-state-"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(cells.sort()).toEqual(
      Object.entries(CONTROL_STATES)
        .flatMap(([c, ss]) => ss.map((s) => `gallery-state-${c}-${s}`))
        .sort(),
    );

    // Every field's error cell shows its error and marks its control invalid.
    for (const [control, text] of Object.entries(ERROR_CELLS)) {
      const cell = page.getByTestId(`gallery-state-${control}-error`);
      await expect(cell.locator("[data-slot=field-error]"), control).toHaveText(text);
      await expect(cell.locator('[aria-invalid="true"]').first(), control).toBeVisible();
    }

    // Loading: busy, a spinner, the label kept, and the list does not open.
    const loadingSelect = page.getByTestId("gallery-state-select-loading").getByRole("combobox", { name: "Environment" });
    await expect(loadingSelect).toHaveAttribute("aria-busy", "true");
    await expect(page.getByTestId("gallery-state-select-loading").locator("[data-slot=spinner]")).toBeVisible();
    await loadingSelect.focus();
    await page.keyboard.press("Enter");
    await loadingSelect.click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    const loadingCombobox = page.getByTestId("gallery-state-combobox-loading").getByRole("combobox", { name: "Data table" });
    await expect(loadingCombobox).toHaveAttribute("aria-busy", "true");
    await loadingCombobox.click();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    const loadingPicker = page.getByTestId("gallery-state-expression-loading").getByRole("button", { name: "Data from earlier steps" });
    await expect(loadingPicker).toHaveAttribute("aria-busy", "true");
    await loadingPicker.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("gallery-state-secret-loading").getByRole("combobox", { name: "Saved secret" })).toHaveAttribute("aria-busy", "true");

    // Sizes: controls 32px, dense 28px; the primary button is the platinum material.
    const height = (testId: string, selector: string) =>
      page
        .getByTestId(testId)
        .locator(selector)
        .first()
        .evaluate((el) => el.getBoundingClientRect().height);
    expect(await height("gallery-state-button-primary", "button")).toBe(32);
    expect(await height("gallery-state-button-dense", "button")).toBe(28);
    expect(await height("gallery-state-input-default", "input")).toBe(32);
    expect(await height("gallery-state-select-default", "[data-slot=select-trigger]")).toBe(32);
    expect(await height("gallery-state-select-dense", "[data-slot=select-trigger]")).toBe(28);
    const platinum = await computedFor(page, { background: utilityDecl("platinum", "background") }, ["background-image"]);
    const primary = page.getByTestId("gallery-state-button-primary").getByRole("button");
    expect(await primary.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe(platinum["background-image"]);

    // The focus ring: 2px platinum, offset 2px, from the keyboard.
    const secondary = page.getByTestId("gallery-state-button-secondary").getByRole("button");
    await secondary.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(secondary).toBeFocused();
    const ring = await secondary.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, color: cs.outlineColor };
    });
    const platinumColour = await computedFor(page, { color: themeVar("color-platinum") }, ["color"]);
    expect(ring).toEqual({ style: "solid", width: "2px", offset: "2px", color: platinumColour.color });

    // Disabled main action: the reason is visible text the button is described by.
    const deployCell = page.getByTestId("gallery-state-button-disabled-primary");
    const deploy = deployCell.getByRole("button", { name: "Deploy" });
    await expect(deploy).toHaveAttribute("aria-disabled", "true");
    await expect(deploy).toHaveAccessibleDescription("Add a Stripe key to deploy");
    await expect(deployCell.getByText("Add a Stripe key to deploy")).toBeVisible();

    // Disabled with the reason in a tooltip: keyboard focus shows it.
    const addStep = page.getByTestId("gallery-state-button-disabled").getByRole("button", { name: "Add step" });
    await addStep.focus();
    await expect(page.locator("[data-slot=tooltip]", { hasText: "Viewers can't add steps" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-slot=tooltip]")).toHaveCount(0);

    // Long label: one line, cut off with an ellipsis, the full text in a tooltip.
    const long = page.getByTestId("gallery-state-button-long-label").getByRole("button");
    const cut = await long
      .locator("span")
      .first()
      .evaluate((el) => ({ overflow: getComputedStyle(el).textOverflow, cut: el.scrollWidth > el.clientWidth }));
    expect(cut).toEqual({ overflow: "ellipsis", cut: true });
    expect(await long.evaluate((el) => el.getBoundingClientRect().height)).toBe(32);
    await long.focus();
    await expect(page.locator("[data-slot=tooltip]", { hasText: "Open the invoices received from the billing provider" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Popups open by keyboard, Esc closes them, and focus returns to the trigger.
    const menuTrigger = page.getByRole("button", { name: "More actions for invoices" });
    await menuTrigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Rename/ })).toBeFocused();
    // A disabled item's reason is its description; its name stays the label.
    const exportItem = page.getByRole("menuitem", { name: "Export as CSV", exact: true });
    await expect(exportItem).toHaveAccessibleDescription("The table is empty.");
    await expect(exportItem).toContainText("The table is empty.");
    const axeMenu = await new AxeBuilder({ page }).include("[data-slot=menu]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axeMenu.violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(menuTrigger).toBeFocused();

    const popoverTrigger = page.getByRole("button", { name: "Show what changes" });
    await popoverTrigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "What this deploy changes" });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    const axePopover = await new AxeBuilder({ page }).include("[data-slot=popover]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axePopover.violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(popoverTrigger).toBeFocused();

    const environment = page.getByTestId("gallery-state-select-chosen").getByRole("combobox", { name: "Environment" });
    await environment.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(environment).toBeFocused();

    const copy = page.getByRole("button", { name: "Copy revision" });
    await copy.focus();
    await expect(page.locator("[data-slot=tooltip]", { hasText: "Copies rev_0042 to the clipboard" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-slot=tooltip]")).toHaveCount(0);
    await expect(copy).toBeFocused();

    // Expression field: the picker is a tree of upstream fields the arrow keys walk; inserting makes a pill, and the raw
    // view shows the text and comes back unchanged.
    const expression = page.getByTestId("gallery-state-expression-pills");
    await expression.getByRole("button", { name: "Data from earlier steps" }).click();
    const tree = page.getByRole("tree", { name: "Upstream fields" });
    await expect(tree.getByRole("treeitem", { name: "Webhook received" })).toBeFocused();
    await page.keyboard.press("End");
    const lookupStep = tree.getByRole("treeitem", { name: "Find customer" });
    await expect(lookupStep).toBeFocused();
    await expect(lookupStep).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowRight");
    await expect(lookupStep).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("ArrowRight");
    await expect(tree.getByRole("treeitem", { name: "name" })).toBeFocused();
    const axeTree = await new AxeBuilder({ page }).include("[data-slot=popover]").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axeTree.violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(tree).toHaveCount(0);
    await expect(expression.locator("[data-slot=expression-pill]")).toHaveText(["email", "name"]);
    await expression.getByRole("button", { name: "Edit as text" }).click();
    await expect(expression.getByRole("textbox", { name: "Send to" })).toHaveValue("{{steps.trigger.body.email}}{{steps.lookup.row.name}}");
    await expression.getByRole("button", { name: "Show as pills" }).click();
    await expect(expression.locator("[data-slot=expression-pill]")).toHaveText(["email", "name"]);

    // Slider and number field stay equal and clamp.
    const slider = page.getByTestId("gallery-state-slider-default");
    const number = slider.getByRole("textbox", { name: "Retry delay, seconds" });
    await number.fill("500");
    await number.press("Tab");
    await expect(number).toHaveValue("120");
    await expect(slider.getByRole("slider")).toHaveAttribute("aria-valuenow", "120");
    await slider.getByRole("slider").focus();
    await page.keyboard.press("Home");
    await expect(number).toHaveValue("0");

    // Reduced motion: the loading spinner stops turning.
    const spinner = page.getByTestId("gallery-state-button-loading").locator("[data-slot=spinner]").first();
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).not.toBe("none");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await spinner.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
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
