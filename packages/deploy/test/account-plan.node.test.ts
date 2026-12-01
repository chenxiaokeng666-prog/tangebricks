import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { Catalog, ProjectLock } from "@tangebricks/assembler";
import { catalog } from "../../assembler/catalog.generated.ts";
import {
  AccountPlanTokenUnavailable,
  accountPlanCheck,
  checkAccountPlan,
  classifySubscriptions,
  createAccountPlanProbeCache,
  describeAccountPlanCheck,
  pendingPlanHints,
  probeAccountPlan,
} from "../src/account-plan.ts";
import { createClient, deploy, isWriteCall, memoryStore, openLedger, resourceNames } from "../src/provisioner/index.ts";
import type { DeployInput } from "../src/provisioner/index.ts";
import { formatPlan, planDeploy } from "../src/provisioner/plan.ts";
import { CloudflareApiError, CloudflareMalformedError, SUBSCRIPTIONS_MAX_BYTES } from "../src/provisioner/cloudflare.ts";
import { createFakeCloudflare } from "./support/fake-cloudflare.ts";

// Story 6.18: the deploy plan reads the account's plan (GET /accounts/{id}/subscriptions with the deploy token) only when
// a manifest's planHints apply, and shows the hint's suggestion on that plan. Never applied, never blocking. The Cloudflare
// API is mocked: Workers Paid, Free, a 403 (no Billing Read), an unknown shape, and a network failure.

const PAID = { result: [{ id: "s1", state: "Paid", rate_plan: { id: "workers_paid", public_name: "Workers Paid" }, price: 5, currency: "USD" }] };
const FREE = { result: [{ id: "z1", state: "Paid", rate_plan: { id: "free", public_name: "Free Website" }, price: 0 }] };

/** A toy catalog: one brick with a plan hint on an enum setting that has an upgradeDefault, one without hints. */
const TOY: Catalog = {
  bricks: {
    gate: {
      manifest: {
        ...catalog.bricks["core-auth"]!.manifest,
        id: "gate",
        settings: { tier: { type: "enum", values: ["low", "high"], default: "low", upgradeDefault: "high" } },
        settingRules: [],
        planHints: [{ setting: "tier", plan: "workers-paid", suggest: "high", message: "This account is on Workers Paid; you can set tier: high" }],
      },
      files: {},
    },
    other: { manifest: { ...catalog.bricks["core-auth"]!.manifest, id: "other", planHints: undefined }, files: {} },
  },
} as unknown as Catalog;
const lockWith = (tier: string, extra: ProjectLock["bricks"] = []): ProjectLock => ({
  project: "p",
  bricks: [{ id: "gate", version: "1.0.0", settings: { tier } }, ...extra],
});

describe("classifying the subscriptions answer", () => {
  test("Workers Paid (by rate plan id, or its public name), Free, and shapes this code does not know", () => {
    expect(classifySubscriptions(PAID)).toEqual({ plan: "workers-paid" });
    expect(classifySubscriptions({ result: [{ state: "Paid", rate_plan: { id: "WORKERS-PAID" } }] })).toEqual({ plan: "workers-paid" });
    expect(classifySubscriptions({ result: [{ state: "Paid", rate_plan: { id: "x", public_name: "Workers Paid" } }] })).toEqual({ plan: "workers-paid" });
    expect(classifySubscriptions(FREE)).toEqual({ plan: "not-workers-paid" });
    expect(classifySubscriptions({ result: [] })).toEqual({ plan: "not-workers-paid" });
    // A Workers Paid subscription that is not paid (cancelled, awaiting payment) is not Workers Paid.
    expect(classifySubscriptions({ result: [{ state: "Cancelled", rate_plan: { id: "workers_paid" } }] })).toEqual({ plan: "not-workers-paid" });
    for (const result of [null, {}, "paid", [1, 2], [null], [[]]]) {
      expect(classifySubscriptions({ result })).toEqual({ plan: "unknown", reason: "unexpected-answer" });
    }
    // Only part of the list was read: unknown, not "not Workers Paid".
    expect(classifySubscriptions({ result: FREE.result, totalCount: 40 })).toEqual({ plan: "unknown", reason: "unexpected-answer" });
  });

  test("probeAccountPlan never throws: 403/401 is no Billing Read, other refusals and malformed answers are unexpected, a network failure unreachable", async () => {
    const refusal = (status: number) => async () => {
      throw new CloudflareApiError("GET", "/accounts/{account}/subscriptions", status, [9109], ["Unauthorized"], "");
    };
    expect(await probeAccountPlan(refusal(403))).toEqual({ plan: "unknown", reason: "no-billing-read" });
    expect(await probeAccountPlan(refusal(401))).toEqual({ plan: "unknown", reason: "no-billing-read" });
    expect(await probeAccountPlan(refusal(500))).toEqual({ plan: "unknown", reason: "unexpected-answer" });
    expect(
      await probeAccountPlan(async () => {
        throw new CloudflareMalformedError("GET", "/subscriptions", 200, "the body is not JSON");
      }),
    ).toEqual({ plan: "unknown", reason: "unexpected-answer" });
    expect(
      await probeAccountPlan(async () => {
        throw new TypeError("fetch failed");
      }),
    ).toEqual({ plan: "unknown", reason: "unreachable" });
    expect(await probeAccountPlan(async () => PAID)).toEqual({ plan: "workers-paid" });
  });
});

describe("which hints apply", () => {
  test("a setting the blueprint leaves unset on a new app gets the hint; set, fixed by an earlier lock, or already the suggestion does not", () => {
    const unset = pendingPlanHints({ catalog: TOY, lock: lockWith("low"), blueprintBricks: ["gate"] });
    expect(unset).toEqual([
      { brick: "gate", setting: "tier", plan: "workers-paid", suggest: "high", message: "This account is on Workers Paid; you can set tier: high" },
    ]);
    // Set explicitly in the blueprint (even to the default): no hint.
    expect(pendingPlanHints({ catalog: TOY, lock: lockWith("low"), blueprintBricks: [{ id: "gate", config: { tier: "low" } }] })).toEqual([]);
    // The app ran the brick before: the setting's upgradeDefault and the earlier lock decide it, so no hint.
    expect(pendingPlanHints({ catalog: TOY, lock: lockWith("low"), previousLock: lockWith("low"), blueprintBricks: ["gate"] })).toEqual([]);
    // Already the suggested value.
    expect(pendingPlanHints({ catalog: TOY, lock: lockWith("high"), blueprintBricks: ["gate"] })).toEqual([]);
    // Without the blueprint, the lock's value must be the setting's default.
    expect(pendingPlanHints({ catalog: TOY, lock: lockWith("low") })).toHaveLength(1);
    expect(pendingPlanHints({ catalog: TOY, lock: { project: "p", bricks: [{ id: "other", version: "1.0.0", settings: {} }] } })).toEqual([]);
  });

  test("core-auth's own hint: authProfile left unset on a new app, on Workers Paid, suggests paid; the reference template sets it, so no hint", () => {
    const lock: ProjectLock = {
      project: "p",
      bricks: [{ id: "core-auth", version: catalog.bricks["core-auth"]!.manifest.version, settings: { authProfile: "free" } }],
    };
    const hints = pendingPlanHints({ catalog, lock, blueprintBricks: ["core-auth"] });
    expect(hints).toEqual([
      {
        brick: "core-auth",
        setting: "authProfile",
        plan: "workers-paid",
        suggest: "paid",
        message: "This account is on Workers Paid; you can set authProfile: paid to allow passwords",
      },
    ]);
    expect(pendingPlanHints({ catalog, lock, blueprintBricks: [{ id: "core-auth", config: { authProfile: "free" } }] })).toEqual([]);
  });

  test("the check: shown on Workers Paid, a plain line otherwise, nothing read when no hint applies", async () => {
    const hints = pendingPlanHints({ catalog: TOY, lock: lockWith("low"), blueprintBricks: ["gate"] });
    expect(accountPlanCheck(hints, { plan: "workers-paid" })).toEqual({
      plan: "workers-paid",
      summary: "This account is on Workers Paid.",
      suggestions: [{ brick: "gate", setting: "tier", suggest: "high", message: "This account is on Workers Paid; you can set tier: high" }],
    });
    expect(accountPlanCheck(hints, { plan: "not-workers-paid" })).toMatchObject({ suggestions: [] });
    expect(accountPlanCheck(hints, { plan: "unknown", reason: "no-billing-read" })).toEqual({
      plan: "unknown",
      reason: "no-billing-read",
      summary: "plan unknown: the deploy token has no Billing Read (nothing is blocked)",
      suggestions: [],
    });
    let reads = 0;
    expect(
      await checkAccountPlan([], async () => {
        reads += 1;
        return PAID;
      }),
    ).toBeNull();
    expect(reads).toBe(0);
    expect(describeAccountPlanCheck(accountPlanCheck(hints, { plan: "workers-paid" }))).toEqual([
      "account    This account is on Workers Paid.",
      'suggest    gate.tier: "high" (This account is on Workers Paid; you can set tier: high)',
    ]);
  });

  test("R11: the deploy code names no brick and no setting (the words come from the manifest)", () => {
    const source = readFileSync(new URL("../src/account-plan.ts", import.meta.url), "utf8")
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    for (const id of Object.keys(catalog.bricks)) expect(source, id).not.toContain(id);
    expect(source).not.toMatch(/authProfile|passwords/);
  });
});

describe("the CLI provisioner plan (planDeploy) with a mocked subscriptions API", () => {
  const TOKEN = "cfut_Zq8rLm3VxN2pTb7YkWd4HsJc9GaE5uRo6QiXf1BvPn0AyMt";
  const ACCOUNT = "0123456789abcdef0123456789abcdef";
  const KEY = "9f".repeat(32);

  function setup(subscriptions: { status: number; body: unknown } | "unreachable") {
    const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT });
    const seen: string[] = [];
    const fetch = async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith(`/accounts/${ACCOUNT}/subscriptions`)) {
        seen.push(request.method);
        if (subscriptions === "unreachable") throw new TypeError("fetch failed");
        return new Response(JSON.stringify(subscriptions.body), { status: subscriptions.status, headers: { "content-type": "application/json" } });
      }
      return fake.fetch(request);
    };
    const client = createClient({ credentials: { token: TOKEN, accountId: ACCOUNT }, fetch, alsoHide: [KEY], sleep: async () => undefined });
    let timeMs = Date.parse("2026-12-01T00:00:00.000Z");
    const nextTime = () => new Date((timeMs += 1000));
    const ledger = openLedger(memoryStore(), () => "0a1b2c3d", nextTime);
    const input = (over: Partial<DeployInput> = {}): DeployInput => ({
      client,
      ledger,
      names: resourceNames("0a1b2c3d"),
      accessKey: KEY,
      bundle: { code: "export default { fetch() { return new Response('ok'); } };", sha256: "s".repeat(64) },
      migrations: [],
      compatibilityDate: "2026-10-01",
      nowIso: () => nextTime().toISOString(),
      ...over,
    });
    return { client, input, seen };
  }

  const cases: Array<[string, { status: number; body: unknown } | "unreachable", Record<string, unknown>]> = [
    [
      "Workers Paid",
      { status: 200, body: { success: true, errors: [], result: PAID.result } },
      { plan: "workers-paid", suggestions: [{ brick: "gate", setting: "tier", suggest: "high" }] },
    ],
    ["Free", { status: 200, body: { success: true, errors: [], result: FREE.result } }, { plan: "not-workers-paid", suggestions: [] }],
    [
      "403",
      { status: 403, body: { success: false, errors: [{ code: 9109, message: "Unauthorized to access requested resource" }] } },
      { plan: "unknown", reason: "no-billing-read" },
    ],
    ["unknown shape", { status: 200, body: { success: true, errors: [], result: { plans: "paid" } } }, { plan: "unknown", reason: "unexpected-answer" }],
    ["unreachable", "unreachable", { plan: "unknown", reason: "unreachable" }],
  ];
  for (const [name, answer, expected] of cases) {
    test(`${name}: the plan shows it, reads the account once with a GET, and blocks nothing`, async () => {
      const { client, input, seen } = setup(answer);
      const before = client.calls.length;
      const plan = await planDeploy({ ...input(), lock: lockWith("low"), catalog: TOY, blueprintBricks: ["gate"] });
      expect(plan.accountPlan).toMatchObject(expected);
      expect(plan.blocking).toEqual([]);
      expect(seen.every((m) => m === "GET")).toBe(true);
      expect(seen.length).toBeGreaterThanOrEqual(1);
      expect(client.calls.slice(before).filter(isWriteCall)).toEqual([]);
      expect(formatPlan(plan)).toContain(`account    ${plan.accountPlan!.summary}`);
    });
  }

  test("no hint applies (the setting is set, or no catalog): the account is not read and the plan has no accountPlan", async () => {
    const { input, seen } = setup({ status: 200, body: { success: true, result: PAID.result } });
    const set = await planDeploy({ ...input(), lock: lockWith("low"), catalog: TOY, blueprintBricks: [{ id: "gate", config: { tier: "low" } }] });
    const noCatalog = await planDeploy({ ...input(), lock: lockWith("low") });
    expect(set.accountPlan).toBeUndefined();
    expect(noCatalog.accountPlan).toBeUndefined();
    expect(seen).toEqual([]);
  });

  test("deploy() plans without the account read: the suggestion belongs to the plan shown beforehand", async () => {
    const { input, seen } = setup({ status: 200, body: { success: true, result: PAID.result } });
    await deploy({ ...input(), lock: { ...lockWith("low"), identity: "stub" }, catalog: TOY });
    expect(seen).toEqual([]);
  });
});

// Story 6.18 security review (LOW-5): token failures named as such, probes kept per account for 5 minutes, and a byte cap
// on the subscriptions answer.
describe("probe cache, token failures and the answer's size (story 6.18 review)", () => {
  test("a token that cannot be read is 'token unavailable', not 'unreachable'", async () => {
    expect(
      await probeAccountPlan(async () => {
        throw new AccountPlanTokenUnavailable();
      }),
    ).toEqual({ plan: "unknown", reason: "token-unavailable" });
    expect(accountPlanCheck([], { plan: "unknown", reason: "token-unavailable" }).summary).toBe(
      "plan unknown: the deploy token could not be read (nothing is blocked)",
    );
  });

  test("the cache keeps an answer per key for its TTL, and retries failures that are not answers", async () => {
    let clock = 0;
    const cache = createAccountPlanProbeCache({ ttlMs: 1000, now: () => clock });
    let calls = 0;
    const probe = (answer: Awaited<ReturnType<typeof probeAccountPlan>>) => async () => {
      calls += 1;
      return answer;
    };
    expect(await cache.get("a", probe({ plan: "workers-paid" }))).toEqual({ plan: "workers-paid" });
    expect(await cache.get("a", probe({ plan: "not-workers-paid" }))).toEqual({ plan: "workers-paid" });
    expect(calls).toBe(1);
    expect(await cache.get("b", probe({ plan: "not-workers-paid" }))).toEqual({ plan: "not-workers-paid" });
    clock = 1001;
    expect(await cache.get("a", probe({ plan: "not-workers-paid" }))).toEqual({ plan: "not-workers-paid" });
    expect(await cache.get("c", probe({ plan: "unknown", reason: "unreachable" }))).toMatchObject({ reason: "unreachable" });
    expect(await cache.get("c", probe({ plan: "workers-paid" }))).toEqual({ plan: "workers-paid" });
    expect(calls).toBe(5);
    // checkAccountPlan uses it; with no hint nothing is read or kept.
    let reads = 0;
    const read = async () => {
      reads += 1;
      return PAID;
    };
    const hints = pendingPlanHints({ catalog: TOY, lock: lockWith("low"), blueprintBricks: ["gate"] });
    const store = createAccountPlanProbeCache();
    await checkAccountPlan(hints, read, { key: "acct", store });
    await checkAccountPlan(hints, read, { key: "acct", store });
    expect(reads).toBe(1);
    expect(await checkAccountPlan([], read, { key: "other", store })).toBeNull();
    expect(reads).toBe(1);
  });

  test(`a subscriptions answer over ${SUBSCRIPTIONS_MAX_BYTES} bytes is refused as malformed (plan unknown), whether or not it declares its length`, async () => {
    const ACCOUNT = "0123456789abcdef0123456789abcdef";
    const huge = JSON.stringify({
      success: true,
      errors: [],
      result: [{ id: "x".repeat(SUBSCRIPTIONS_MAX_BYTES), state: "Paid", rate_plan: { id: "workers_paid" } }],
    });
    for (const declared of [true, false]) {
      const client = createClient({
        credentials: { token: "cfut_Zq8rLm3VxN2pTb7YkWd4HsJc9GaE5uRo6QiXf1BvPn0AyMt", accountId: ACCOUNT },
        sleep: async () => undefined,
        fetch: async () => {
          const body = declared ? huge : new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(huge)), c.close()) });
          return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
        },
      });
      expect(await probeAccountPlan(() => client.getAccountSubscriptions())).toEqual({ plan: "unknown", reason: "unexpected-answer" });
    }
  });
});
