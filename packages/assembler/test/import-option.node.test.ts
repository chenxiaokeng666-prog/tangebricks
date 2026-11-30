// Story 3.6: the `$import` route option. A brick names an export of a first-party package it must not depend on itself
// (a payment provider adapter), and the assembler imports it into the entry and adds the package to the app's
// dependencies, only while the option's requiredWhen holds. credit-wallet and checkout-gateway use it for the
// configured payment gateway: with no provider set, the assembled entry has no trace of it.
import { describe, expect, test } from "vitest";
import { IMPORTABLE_MODULES, ManifestSchema, assemble } from "../src/index.ts";
import { normalizeImportSpecifier } from "../src/schemas.ts";
import type { Catalog } from "../src/index.ts";
import { catalog } from "../catalog.generated.ts";

const filesOf = (input: unknown, c: Catalog = catalog) => {
  const result = assemble(input, c);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.files;
};

describe("the $import route option (story 3.6)", () => {
  test("with paymentProvider set, the wallet routes get resolvePaymentGateway, imported from the configured subpath, and the app depends on the package", () => {
    const files = filesOf({
      project: "pay-app",
      bricks: ["multi-workspace", { id: "credit-wallet", config: { paymentProvider: "cashfree", paymentEnvironment: "sandbox", paymentCurrency: "INR" } }],
    });
    const entry = files["src/index.ts"]!;
    expect(entry).toContain('import { resolvePaymentGateway } from "@tangebricks/gateway-adapters/configured";');
    const wallet = /createWalletRoutes\(\{([^)]*)\}\)/.exec(entry)![1]!;
    expect(wallet).toContain('paymentProvider: "cashfree"');
    expect(wallet).toContain('paymentEnvironment: "sandbox"');
    expect(wallet).toContain("gatewayResolver: resolvePaymentGateway");
    expect(wallet).toContain('currency: "INR"');
    expect(JSON.parse(files["package.json"]!).dependencies["@tangebricks/gateway-adapters"]).toBe("workspace:*");
  });

  test("with no provider (the default), nothing of it is wired: no option, no import, no dependency", () => {
    const files = filesOf({ project: "plain-app", bricks: ["multi-workspace", "credit-wallet", "checkout-gateway"] });
    const entry = files["src/index.ts"]!;
    expect(entry).not.toContain("gateway-adapters");
    expect(entry).not.toContain("gatewayResolver");
    expect(entry).not.toContain("paymentProvider");
    expect(JSON.parse(files["package.json"]!).dependencies["@tangebricks/gateway-adapters"]).toBeUndefined();
  });

  test("two bricks importing the same export share one import", () => {
    const config = { paymentProvider: "stripe", paymentEnvironment: "sandbox", paymentCurrency: "USD" };
    const entry = filesOf({
      project: "both",
      bricks: ["multi-workspace", { id: "credit-wallet", config }, { id: "checkout-gateway", config }],
    })["src/index.ts"]!;
    expect(entry.match(/import \{ resolvePaymentGateway \} from "@tangebricks\/gateway-adapters\/configured";/g)).toHaveLength(1);
    expect(/createCheckoutRoutes\(\{([^)]*)\}\)/.exec(entry)![1]).toContain("gatewayResolver: resolvePaymentGateway");
  });

  test("an unknown provider or environment is refused by the settings' patterns", () => {
    for (const config of [{ paymentProvider: "paypal" }, { paymentEnvironment: "live" }]) {
      const result = assemble({ project: "bad", bricks: ["multi-workspace", { id: "credit-wallet", config }] }, catalog);
      expect(result.ok, JSON.stringify(config)).toBe(false);
    }
  });

  type Editable = { trust?: string; isolation?: string; worker: { routes: Array<{ options: Record<string, unknown> }> } };
  const parseWith = (edit: (m: Editable) => void) => {
    const manifest = structuredClone(catalog.bricks["credit-wallet"]!.manifest) as unknown as Editable;
    edit(manifest);
    const parsed = ManifestSchema.safeParse(manifest);
    return { ok: parsed.success, issues: JSON.stringify(parsed.error?.issues ?? []) };
  };

  test("the schema takes only the allowlisted importable modules", () => {
    expect(IMPORTABLE_MODULES).toEqual(["@tangebricks/gateway-adapters/configured"]);
    const parse = (spec: string) => parseWith((m) => (m.worker.routes[0]!.options.gatewayResolver = { $import: spec, export: "resolvePaymentGateway" }));
    expect(parse("@tangebricks/gateway-adapters/configured").ok).toBe(true);
    // A well-formed first-party specifier that is not on the allowlist is refused too.
    expect(parse("@tangebricks/gateway-adapters").issues).toContain("is not an importable module");
    expect(parse("@tangebricks/sdk").ok).toBe(false);
    for (const bad of ["left-pad", "@evil/pkg", "@tangebricks/../x", "@tangebricks/a/b/c", "./local"]) expect(parse(bad).ok, bad).toBe(false);
  });

  test("story 6.15: a pre-rename manifest's @poc/* $import is read as the renamed module; nothing else is rewritten", () => {
    const parsedWith = (spec: string) => {
      const manifest = structuredClone(catalog.bricks["credit-wallet"]!.manifest) as unknown as Editable;
      manifest.worker.routes[0]!.options.gatewayResolver = { $import: spec, export: "resolvePaymentGateway" };
      return ManifestSchema.safeParse(manifest);
    };
    const legacy = parsedWith("@poc/gateway-adapters/configured");
    expect(legacy.success).toBe(true);
    // what build-catalog writes is the parsed manifest, so the catalog carries the new name
    expect((legacy.data!.worker.routes[0]!.options as Record<string, { $import?: string }>).gatewayResolver!.$import).toBe(
      "@tangebricks/gateway-adapters/configured",
    );
    expect(normalizeImportSpecifier("@poc/gateway-adapters/configured")).toBe("@tangebricks/gateway-adapters/configured");
    for (const other of ["@tangebricks/gateway-adapters/configured", "@evil/gateway-adapters/configured", "poc/x", "@pocx/y"])
      expect(normalizeImportSpecifier(other), other).toBe(other);
    // the old name of a module that is not importable is still refused
    expect(parsedWith("@poc/sdk").success).toBe(false);
  });

  test("story 6.15: a catalog whose manifests still say @poc/* (a pre-rename release tree's, unparsed) assembles the renamed import", () => {
    const toLegacy = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(toLegacy)
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v).map(([k, x]) => [k, k === "$import" && typeof x === "string" ? x.replace("@tangebricks/", "@poc/") : toLegacy(x)]),
            )
          : v;
    const wallet = catalog.bricks["credit-wallet"]!;
    const manifest = toLegacy(wallet.manifest) as typeof wallet.manifest;
    expect(JSON.stringify(manifest)).toContain('"$import":"@poc/gateway-adapters/configured"');
    const c = { ...catalog, bricks: { ...catalog.bricks, "credit-wallet": { ...wallet, manifest } } } as Catalog;
    const files = filesOf(
      {
        project: "pay-app",
        bricks: ["multi-workspace", { id: "credit-wallet", config: { paymentProvider: "cashfree", paymentEnvironment: "sandbox", paymentCurrency: "INR" } }],
      },
      c,
    );
    expect(files["src/index.ts"]).toContain('import { resolvePaymentGateway } from "@tangebricks/gateway-adapters/configured";');
    expect(files["src/index.ts"]).not.toContain("@poc/");
    expect(JSON.parse(files["package.json"]!).dependencies["@tangebricks/gateway-adapters"]).toBe("workspace:*");
  });

  test("an $import option whose requiredWhen names an unknown setting is refused", () => {
    const result = parseWith(
      (m) =>
        (m.worker.routes[0]!.options.gatewayResolver = {
          $import: "@tangebricks/gateway-adapters/configured",
          export: "resolvePaymentGateway",
          requiredWhen: { setting: "noSuchSetting", notEquals: "" },
        }),
    );
    expect(result.ok).toBe(false);
    expect(result.issues).toContain('is required when unknown setting \\"noSuchSetting\\" is set');
  });

  test("a manifest that is not first-party or is isolated may not declare an $import option at all, whatever its settings", () => {
    for (const patch of [{ isolation: "dispatch" }, { trust: "untrusted", isolation: "dispatch" }]) {
      const result = parseWith((m) => Object.assign(m, patch));
      expect(result.ok, JSON.stringify(patch)).toBe(false);
      expect(result.issues, JSON.stringify(patch)).toContain("which only a first-party, non-isolated brick may do");
    }
  });

  test("an isolated or third-party brick may not take an $import option", () => {
    const wallet = catalog.bricks["credit-wallet"]!;
    for (const patch of [{ trust: "third-party" }, { isolation: "dispatch" }]) {
      const manifest = { ...structuredClone(wallet.manifest), ...patch };
      const c = { ...catalog, bricks: { ...catalog.bricks, "credit-wallet": { ...wallet, manifest } } } as Catalog;
      const result = assemble({ project: "x", bricks: ["multi-workspace", { id: "credit-wallet", config: { paymentProvider: "cashfree" } }] }, c);
      expect(result.ok, JSON.stringify(patch)).toBe(false);
      if (!result.ok)
        expect(result.errors.join("\n")).toMatch(
          /imports resolvePaymentGateway from @tangebricks\/gateway-adapters\/configured, which only a first-party, non-isolated brick may take/,
        );
    }
  });
});
