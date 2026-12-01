import { env } from "cloudflare:workers";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigration, type D1Like } from "@tangebricks/sdk";
import { createWalletRoutes } from "@tangebricks/credit-wallet";
import { createCheckoutRoutes } from "@tangebricks/checkout-gateway";
import walletMigration from "../../../bricks/credit-wallet/migrations/0001_credit_wallet.sql?raw";
import walletMigration0002 from "../../../bricks/credit-wallet/migrations/0002_workspace_scoped_idempotency.sql?raw";
import walletMigration0003 from "../../../bricks/credit-wallet/migrations/0003_order_currency.sql?raw";
import walletMigration0004 from "../../../bricks/credit-wallet/migrations/0004_milli_credits.sql?raw";
import walletMigration0005 from "../../../bricks/credit-wallet/migrations/0005_paid_credits.sql?raw";
import checkoutMigration from "../../../bricks/checkout-gateway/migrations/0001_checkout_gateway.sql?raw";
import checkoutMigration0002 from "../../../bricks/checkout-gateway/migrations/0002_verified_payments.sql?raw";
import { PAYMENT_SECRET_NAMES, resolvePaymentGateway } from "../src/configured-payment-gateway.ts";
import type { PaymentGatewayRequest } from "../src/configured-payment-gateway.ts";
import { hmacSha256, toBase64, toHex } from "../src/webhook-signature.ts";
import cashfreeWebhookFixture from "./fixtures/cashfree/webhook.payment-success.json";
import stripeWebhookFixture from "./fixtures/stripe/payment_intent.succeeded.json";

// Story 3.6: the gateway chosen by configuration (a provider setting plus Worker secrets), wired into credit-wallet's
// routes exactly as the assembled app wires it, and the attack suite against it, for Cashfree and for Stripe. The
// providers are fakes behind the injected fetch: nothing here reaches Cashfree or Stripe, and the fake refuses any
// Cashfree host but sandbox.cashfree.com. Stripe's webhooks are the signed fixture in fixtures/stripe, signed with a
// test-only secret.

const db = env.DB as D1Like;
const NOW = Date.parse("2026-11-29T10:00:00Z");
const CASHFREE_KEY_ID = "TEST_cf_app_id_not_a_real_one";
const CASHFREE_SECRET = "cfsk_ma_test_not_a_real_secret_0001";
const STRIPE_KEY = "sk_test_not_a_real_key_0001";
const STRIPE_WHSEC = "whsec_test_not_a_real_secret_0001";
const ALL_SECRETS = [CASHFREE_KEY_ID, CASHFREE_SECRET, STRIPE_KEY, STRIPE_WHSEC];
const ORIGIN = "https://app.test";

type Provider = "cashfree" | "stripe";

interface FakeOrder {
  status: string;
  amount: number;
  currency: string;
  customerId: string;
  ref: string;
  /** Stripe only: what Stripe says it received (defaults to the whole amount once succeeded). */
  received?: number | undefined;
}

/** A provider behind the injected fetch: Cashfree's PG API on the sandbox host, or Stripe's payment intents. */
function providerWorld(name: Provider) {
  const orders = new Map<string, FakeOrder>();
  const requests: Array<{ host: string; method: string; path: string; body: string | null }> = [];
  let down = false;
  let intents = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    requests.push({ host: u.hostname, method, path: u.pathname, body });
    // The tests never reach a real provider, and never a Cashfree host but the sandbox.
    if (u.hostname !== (name === "cashfree" ? "sandbox.cashfree.com" : "api.stripe.com")) throw new Error(`refused: ${u.hostname} is not allowed in tests`);
    if (down) return json({ message: "unavailable" }, 503);
    if (name === "cashfree") {
      if (method === "POST" && u.pathname === "/pg/orders") {
        const sent = JSON.parse(body ?? "{}") as { order_id: string; order_amount: number; order_currency: string; customer_details: { customer_id: string } };
        orders.set(sent.order_id, {
          status: "ACTIVE",
          amount: sent.order_amount,
          currency: sent.order_currency,
          customerId: sent.customer_details.customer_id,
          ref: "cf_1",
        });
        return json({ payment_session_id: `session_${sent.order_id}`, cf_order_id: "cf_1", order_id: sent.order_id });
      }
      const m = /^\/pg\/orders\/([^/]+)$/.exec(u.pathname);
      const order = m ? orders.get(decodeURIComponent(m[1]!)) : undefined;
      if (method === "GET" && m && order)
        return json({
          order_id: decodeURIComponent(m[1]!),
          order_status: order.status,
          order_amount: order.amount,
          order_currency: order.currency,
          customer_details: { customer_id: order.customerId },
        });
      return json({ message: "not found" }, 404);
    }
    if (method === "POST" && u.pathname === "/v1/payment_intents") {
      const form = new URLSearchParams(body ?? "");
      const id = `pi_fake_${(intents += 1)}`;
      orders.set(form.get("metadata[order_id]")!, {
        status: "requires_payment_method",
        amount: Number(form.get("amount")),
        currency: form.get("currency")!,
        customerId: form.get("metadata[customer_id]")!,
        ref: id,
      });
      return json({ id, client_secret: `${id}_secret_x`, status: "requires_payment_method" });
    }
    const m = /^\/v1\/payment_intents\/([^/]+)$/.exec(u.pathname);
    const entry = m ? [...orders.entries()].find(([, o]) => o.ref === decodeURIComponent(m[1]!)) : undefined;
    if (method === "GET" && entry) {
      const [orderId, o] = entry;
      return json({
        id: o.ref,
        status: o.status,
        amount: o.amount,
        amount_received: o.received ?? (o.status === "succeeded" ? o.amount : 0),
        currency: o.currency,
        metadata: { order_id: orderId, customer_id: o.customerId },
      });
    }
    return json({ error: { message: "No such payment_intent" } }, 404);
  };

  const secrets: Record<string, string> =
    name === "cashfree"
      ? { [PAYMENT_SECRET_NAMES.keyId]: CASHFREE_KEY_ID, [PAYMENT_SECRET_NAMES.secretKey]: CASHFREE_SECRET }
      : { [PAYMENT_SECRET_NAMES.secretKey]: STRIPE_KEY, [PAYMENT_SECRET_NAMES.webhookSecret]: STRIPE_WHSEC };

  /** A provider webhook for the order, signed the way the provider signs (or with `secret`, or at `at`). */
  async function signed(orderId: string, options: { secret?: string; at?: number } = {}) {
    const at = options.at ?? NOW;
    if (name === "cashfree") {
      const body = JSON.stringify({
        ...cashfreeWebhookFixture,
        data: { ...cashfreeWebhookFixture.data, order: { ...cashfreeWebhookFixture.data.order, order_id: orderId } },
      });
      const timestamp = String(at);
      return {
        body,
        headers: {
          "content-type": "application/json",
          "x-webhook-timestamp": timestamp,
          "x-webhook-signature": toBase64(await hmacSha256(options.secret ?? CASHFREE_SECRET, timestamp + body)),
        } as Record<string, string>,
      };
    }
    const order = orders.get(orderId);
    const body = JSON.stringify({
      ...stripeWebhookFixture,
      data: {
        object: { ...stripeWebhookFixture.data.object, id: order?.ref ?? "pi_unknown", metadata: { order_id: orderId, customer_id: order?.customerId ?? "" } },
      },
    });
    const t = String(Math.floor(at / 1000));
    return {
      body,
      headers: {
        "content-type": "application/json",
        "stripe-signature": `t=${t},v1=${toHex(await hmacSha256(options.secret ?? STRIPE_WHSEC, `${t}.${body}`))}`,
      } as Record<string, string>,
    };
  }

  return {
    name,
    orders,
    requests,
    fetch: fetchImpl,
    secrets,
    signed,
    markPaid: (orderId: string) => orders.set(orderId, { ...orders.get(orderId)!, status: name === "cashfree" ? "PAID" : "succeeded" }),
    tamper: (orderId: string, patch: Partial<FakeOrder>) => orders.set(orderId, { ...orders.get(orderId)!, ...patch }),
    goDown: (value: boolean) => {
      down = value;
    },
  };
}

async function reset(): Promise<void> {
  for (const table of ["credit_ledger", "credit_orders", "credit_wallets", "credit_action_costs"]) await db.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  for (const sql of [walletMigration, walletMigration0002, walletMigration0003, walletMigration0004, walletMigration0005]) await applyMigration(db, sql);
}

// STUB IDENTITY AND WORKSPACE, test only: trusts two headers. The webhook route takes neither.
const stubContext: MiddlewareHandler = async (c, next) => {
  const uid = c.req.header("x-test-user");
  const ws = c.req.header("x-test-ws");
  if (uid) c.set("user", { uid });
  if (ws) {
    c.set("workspace", { id: ws, role: "owner", suspended: false });
    c.set("ctx" as never, Object.freeze({ workspaceId: ws, userId: uid, role: "owner" }) as never);
  }
  await next();
};

const CURRENCY: Record<Provider, string> = { cashfree: "INR", stripe: "USD" };

function setup(
  name: Provider,
  config: {
    provider?: string;
    environment?: string;
    secrets?: Record<string, string>;
    origin?: string;
    publicOrigin?: string;
    clientVerifyCredits?: boolean;
  } = {},
) {
  const origin = config.origin ?? ORIGIN;
  const world = providerWorld(name);
  const app = new Hono();
  app.use("/api/*", stubContext);
  app.route(
    "/api",
    createWalletRoutes({
      currency: CURRENCY[name],
      creditsPerUnit: 10,
      paymentProvider: config.provider ?? name,
      paymentEnvironment: config.environment ?? "sandbox",
      ...(config.publicOrigin !== undefined ? { publicOrigin: config.publicOrigin } : {}),
      ...(config.clientVerifyCredits !== undefined ? { clientVerifyCredits: config.clientVerifyCredits } : {}),
      // As the assembled app passes it, with the test's fake provider and clock injected.
      gatewayResolver: (request: PaymentGatewayRequest) => resolvePaymentGateway({ ...request, fetch: world.fetch, resolveHost: null, now: () => NOW }),
    }),
  );
  const bindings = { DB: db, ...(config.secrets ?? world.secrets) };
  const call = async (method: string, path: string, body?: unknown, who: { user?: string; ws?: string } = { user: "user-a", ws: "ws-a" }) =>
    app.fetch(
      new Request(`${origin}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(who.user ? { "x-test-user": who.user } : {}), ...(who.ws ? { "x-test-ws": who.ws } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      bindings,
    );
  const deliver = async (hook: { body: string; headers: Record<string, string> }) =>
    app.fetch(new Request(`${origin}/api/payments/webhook`, { method: "POST", headers: hook.headers, body: hook.body }), bindings);
  const newOrder = async (who = { user: "user-a", ws: "ws-a" }) => {
    const res = await call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" }, who);
    expect(res.status).toBe(200);
    return ((await res.json()) as { order_id: string }).order_id;
  };
  return { world, call, deliver, newOrder };
}

const balanceMilli = async (ws = "ws-a") =>
  (await db.prepare("SELECT balance_milli FROM credit_wallets WHERE workspace_id = ?").bind(ws).first<{ balance_milli: number }>())?.balance_milli ?? null;
const orderRows = async (orderId: string) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE idempotency_key = ?").bind(`order:${orderId}`).first<{ n: number }>())!.n;

let logged: string[] = [];
beforeEach(async () => {
  expect.hasAssertions();
  await reset();
  logged = [];
  for (const level of ["warn", "error", "log", "info"] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
});
afterEach(() => {
  // No log line, whatever the case, holds a key or a webhook secret.
  for (const line of logged) for (const secret of ALL_SECRETS) expect(line).not.toContain(secret);
  vi.restoreAllMocks();
});

describe.each(["cashfree", "stripe"] as const)("credit-wallet with the configured %s gateway (story 3.6)", (name) => {
  it("creates the provider order for the stored amount, told to notify this brick's own webhook; nothing is credited yet", async () => {
    const { world, newOrder, call } = setup(name);
    const orderId = await newOrder();
    const created = world.requests.find((r) => r.method === "POST")!;
    if (name === "cashfree") {
      expect(created.host).toBe("sandbox.cashfree.com");
      const sent = JSON.parse(created.body!) as { order_amount: number; order_meta: { notify_url: string }; customer_details: Record<string, string> };
      expect(created.body).toContain('"order_amount":150.00');
      expect(sent.order_meta.notify_url).toBe(`${ORIGIN}/api/payments/webhook`);
      expect(sent.customer_details).toMatchObject({ customer_id: "user-a", customer_phone: "9999999999" });
    } else {
      expect(created.host).toBe("api.stripe.com");
      expect(new URLSearchParams(created.body!).get("amount")).toBe("15000");
    }
    expect(world.orders.get(orderId)).toBeDefined();
    expect(await balanceMilli()).toBe(0);
    // The client's return path never credits, even for an order the provider says is paid.
    world.markPaid(orderId);
    const verify = await call("POST", "/api/payments/verify", { order_id: orderId });
    expect(await verify.json()).toEqual({ status: "pending", credited: false, processed: false });
    expect(await balanceMilli()).toBe(0);
  });

  it("story 3.11: clientVerifyCredits: true does not make a configured gateway credit on verify (it applies to a host's own gateway only)", async () => {
    const { world, newOrder, call } = setup(name, { clientVerifyCredits: true });
    const orderId = await newOrder();
    world.markPaid(orderId);
    const verify = await call("POST", "/api/payments/verify", { order_id: orderId });
    expect(await verify.json()).toEqual({ status: "pending", credited: false, processed: false });
    expect(await balanceMilli()).toBe(0);
    expect(await orderRows(orderId)).toBe(0);
  });

  it("a valid signed webhook for a paid order credits the wallet once, by the stored amount; the order is marked paid", async () => {
    const { world, newOrder, deliver, call } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    const res = await deliver(await world.signed(orderId));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "PAID", credited: true });
    expect(await balanceMilli()).toBe(1_500_000);
    expect(await orderRows(orderId)).toBe(1);
    const verify = await call("POST", "/api/payments/verify", { order_id: orderId });
    expect(await verify.json()).toEqual({ status: "PAID", credited: false, processed: true });
  });

  it("the same event delivered again (a replay inside the window) and five concurrent deliveries credit exactly once", async () => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    const hook = await world.signed(orderId);
    const answers = await Promise.all(Array.from({ length: 5 }, () => deliver(hook)));
    expect(answers.every((r) => r.status === 200)).toBe(true);
    const replay = await deliver(hook);
    expect(await replay.json()).toMatchObject({ status: "already_processed", credited: false });
    expect(await balanceMilli()).toBe(1_500_000);
    expect(await orderRows(orderId)).toBe(1);
  });

  it.each([
    ["a forged signature (another key)", { secret: "not-the-key" }],
    ["a stale timestamp (ten minutes old)", { at: NOW - 10 * 60 * 1000 }],
  ] as const)("%s is 401: no credit, and a log row without secrets", async (_what, options) => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    const res = await deliver(await world.signed(orderId, options));
    expect(res.status).toBe(401);
    expect(await balanceMilli()).toBe(0);
    expect(logged.some((l) => l.includes("payment webhook refused"))).toBe(true);
  });

  it("a missing signature is 401 and credits nothing", async () => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    const hook = await world.signed(orderId);
    const res = await deliver({ body: hook.body, headers: { "content-type": "application/json" } });
    expect(res.status).toBe(401);
    expect(await balanceMilli()).toBe(0);
  });

  it.each([
    ["a wrong amount", { amount: name === "cashfree" ? 151 : 15100 }, "amount"],
    ["a wrong currency", { currency: name === "cashfree" ? "USD" : "eur" }, "currency"],
  ] as const)("%s in the provider's order is refused (409), credits nothing and is flagged with the field only", async (_what, patch, field) => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    world.tamper(orderId, patch);
    const res = await deliver(await world.signed(orderId));
    expect(res.status).toBe(409);
    expect(await balanceMilli()).toBe(0);
    expect(await orderRows(orderId)).toBe(0);
    expect(logged.some((l) => l.includes(`mismatch on ${field}`))).toBe(true);
  });

  it("a signed webhook for an order the wallet never recorded is acknowledged, credits nothing and is logged", async () => {
    const { world, deliver } = setup(name);
    const res = await deliver(await world.signed("order_00000000deadbeef"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ignored", credited: false });
    expect(logged.some((l) => l.includes("unknown order"))).toBe(true);
  });

  it("an order from another workspace: the provider's customer must be the order's own, and a credit lands only in the order's workspace", async () => {
    const { world, newOrder, deliver } = setup(name);
    const other = await newOrder({ user: "user-b", ws: "ws-b" });
    const orderId = await newOrder();
    // The provider reports workspace B's user as this order's customer: refused.
    world.markPaid(orderId);
    world.tamper(orderId, { customerId: "user-b" });
    const res = await deliver(await world.signed(orderId));
    expect(res.status).toBe(409);
    expect(await balanceMilli("ws-a")).toBe(0);
    expect(await balanceMilli("ws-b")).toBe(0);
    // B's own paid order credits B only.
    world.markPaid(other);
    expect((await deliver(await world.signed(other))).status).toBe(200);
    expect(await balanceMilli("ws-b")).toBe(1_500_000);
    expect(await balanceMilli("ws-a")).toBe(0);
  });

  it("a provider outage while confirming is 502 (the provider retries) with no partial credit; the retry credits once", async () => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    world.markPaid(orderId);
    const hook = await world.signed(orderId);
    world.goDown(true);
    expect((await deliver(hook)).status).toBe(502);
    expect(await balanceMilli()).toBe(0);
    expect(await orderRows(orderId)).toBe(0);
    world.goDown(false);
    expect((await deliver(hook)).status).toBe(200);
    expect(await balanceMilli()).toBe(1_500_000);
  });

  it("an order the provider does not show paid yet is 409 (so the provider retries) and credits nothing; once paid, the retry credits it", async () => {
    const { world, newOrder, deliver } = setup(name);
    const orderId = await newOrder();
    const res = await deliver(await world.signed(orderId));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "PAYMENT_NOT_CONFIRMED", credited: false });
    expect(await balanceMilli()).toBe(0);
    world.markPaid(orderId);
    expect((await deliver(await world.signed(orderId))).status).toBe(200);
    expect(await balanceMilli()).toBe(1_500_000);
  });

  it("missing secrets are 503 NOT_CONFIGURED on every payment route, naming the secret and never a value", async () => {
    const { call, deliver, world } = setup(name, { secrets: {} });
    const created = await call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" });
    expect(created.status).toBe(503);
    expect(await created.json()).toMatchObject({ code: "NOT_CONFIGURED" });
    expect((await deliver(await world.signed("order_00000000deadbeef"))).status).toBe(503);
    expect(world.requests).toEqual([]);
  });

  it("no provider configured is 503 NOT_CONFIGURED (unchanged)", async () => {
    const { call, deliver, world } = setup(name, { provider: "" });
    expect((await call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" })).status).toBe(503);
    expect((await deliver(await world.signed("order_00000000deadbeef"))).status).toBe(503);
    expect(world.requests).toEqual([]);
  });

  it("an environment that is neither sandbox nor production is 503: production is never assumed", async () => {
    const { call, world } = setup(name, { environment: "" });
    expect((await call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" })).status).toBe(503);
    expect(world.requests).toEqual([]);
  });
});

describe("provider specifics (story 3.6)", () => {
  it("Cashfree: an order without the customer's phone is 400 CUSTOMER_DETAILS_REQUIRED and nothing is sent", async () => {
    const { call, world } = setup("cashfree");
    const res = await call("POST", "/api/payments/create-order", { amount: 150 });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "CUSTOMER_DETAILS_REQUIRED" });
    expect(world.requests).toEqual([]);
  });

  it("Cashfree production must be configured explicitly, and goes to the production host (which these tests refuse)", async () => {
    const { call, world } = setup("cashfree", { environment: "production" });
    const res = await call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" });
    expect(res.status).toBe(500);
    expect(world.requests.map((r) => r.host)).toEqual(["api.cashfree.com"]);
    expect(world.orders.size).toBe(0);
  });

  it("Stripe: a live key is refused for the sandbox environment (and a test key for production) before any request", async () => {
    for (const [environment, key] of [
      ["sandbox", "sk_live_not_a_real_key_0001"],
      ["production", STRIPE_KEY],
    ] as const) {
      const { call, world } = setup("stripe", {
        environment,
        secrets: { [PAYMENT_SECRET_NAMES.secretKey]: key, [PAYMENT_SECRET_NAMES.webhookSecret]: STRIPE_WHSEC },
      });
      const res = await call("POST", "/api/payments/create-order", { amount: 150 });
      expect(res.status).toBe(503);
      expect(world.requests).toEqual([]);
    }
  });

  it("an unknown provider is NOT_CONFIGURED", () => {
    expect(() => resolvePaymentGateway({ provider: "paypal", environment: "sandbox", env: {}, notifyUrl: `${ORIGIN}/hook` })).toThrow(/NOT_CONFIGURED/);
  });

  it("checkout-gateway takes the same configured gateway: its order notifies /checkout/webhook, and only the signed webhook completes it", async () => {
    await db.prepare("DROP TABLE IF EXISTS pay_invoices").run();
    await db.prepare("DROP TABLE IF EXISTS pay_checkout_sessions").run();
    await applyMigration(db, checkoutMigration);
    await applyMigration(db, checkoutMigration0002);
    const world = providerWorld("cashfree");
    const app = new Hono();
    app.use("/api/checkout/sessions", async (c, next) => {
      c.set("ctx" as never, Object.freeze({ workspaceId: "ws-a", userId: "user-a", role: "owner" }) as never);
      await next();
    });
    app.route(
      "/api",
      createCheckoutRoutes({
        currency: "INR",
        paymentProvider: "cashfree",
        paymentEnvironment: "sandbox",
        gatewayResolver: (request) => resolvePaymentGateway({ ...request, fetch: world.fetch, resolveHost: null, now: () => NOW }),
      }),
    );
    const res = await app.fetch(
      new Request(`${ORIGIN}/api/checkout/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lineItems: [{ description: "Plan", quantity: 1, unitAmountCents: 12345 }], customerPhone: "9999999999" }),
      }),
      { DB: db, ...world.secrets },
    );
    expect(res.status).toBe(201);
    const { session } = (await res.json()) as { session: { id: string } };
    const sent = JSON.parse(world.requests[0]!.body!) as { order_meta: { notify_url: string } };
    expect(sent.order_meta.notify_url).toBe(`${ORIGIN}/api/checkout/webhook`);
    world.markPaid(session.id);
    const hook = (path: string, h: { body: string; headers: Record<string, string> }) =>
      app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: h.headers, body: h.body }), { DB: db, ...world.secrets });
    expect((await hook("/api/checkout/webhook", await world.signed(session.id, { secret: "not-the-key" }))).status).toBe(401);
    const paid = await hook("/api/checkout/webhook", await world.signed(session.id));
    expect(await paid.json()).toMatchObject({ status: "PAID" });
    const again = await hook("/api/checkout/webhook", await world.signed(session.id));
    expect(await again.json()).toMatchObject({ status: "already_processed" });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM pay_invoices WHERE session_id = ?").bind(session.id).first<{ n: number }>())!.n).toBe(1);
  });
});

describe("review fixes (story 3.6)", () => {
  async function checkoutTables() {
    await db.prepare("DROP TABLE IF EXISTS pay_invoices").run();
    await db.prepare("DROP TABLE IF EXISTS pay_checkout_sessions").run();
    await applyMigration(db, checkoutMigration);
    await applyMigration(db, checkoutMigration0002);
  }

  it("both bricks on Stripe with two endpoints: each verifies only with its own signing secret", async () => {
    await checkoutTables();
    const WALLET_WHSEC = "whsec_test_wallet_endpoint_only_0001";
    const CHECKOUT_WHSEC = "whsec_test_checkout_endpoint_only_0001";
    const world = providerWorld("stripe");
    const app = new Hono();
    app.use("/api/*", stubContext);
    app.use("/api/checkout/sessions", async (c, next) => {
      c.set("ctx" as never, Object.freeze({ workspaceId: "ws-a", userId: "user-a", role: "owner" }) as never);
      await next();
    });
    const resolver = (request: PaymentGatewayRequest) => resolvePaymentGateway({ ...request, fetch: world.fetch, resolveHost: null, now: () => NOW });
    const config = { currency: "USD", paymentProvider: "stripe", paymentEnvironment: "sandbox", gatewayResolver: resolver };
    app.route("/api", createWalletRoutes({ ...config, creditsPerUnit: 10 }));
    app.route("/api", createCheckoutRoutes(config));
    // Each brick's own secret; the shared PX_PAYMENT_WEBHOOK_SECRET is not set.
    const bindings = { DB: db, PX_PAYMENT_SECRET_KEY: STRIPE_KEY, PX_WALLET_WEBHOOK_SECRET: WALLET_WHSEC, PX_CHECKOUT_WEBHOOK_SECRET: CHECKOUT_WHSEC };
    const post = async (path: string, body: unknown) =>
      app.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": "user-a", "x-test-ws": "ws-a" },
          body: JSON.stringify(body),
        }),
        bindings,
      );
    const hook = async (path: string, h: { body: string; headers: Record<string, string> }) =>
      app.fetch(new Request(`${ORIGIN}${path}`, { method: "POST", headers: h.headers, body: h.body }), bindings);

    const order = (await (await post("/api/payments/create-order", { amount: 150 })).json()) as { order_id: string };
    const created = await post("/api/checkout/sessions", { lineItems: [{ description: "Plan", quantity: 1, unitAmountCents: 500 }] });
    expect(created.status).toBe(201);
    const { session } = (await created.json()) as { session: { id: string } };
    world.markPaid(order.order_id);
    world.markPaid(session.id);

    // The wallet refuses an event signed with the checkout endpoint's secret, and the reverse.
    expect((await hook("/api/payments/webhook", await world.signed(order.order_id, { secret: CHECKOUT_WHSEC }))).status).toBe(401);
    expect((await hook("/api/checkout/webhook", await world.signed(session.id, { secret: WALLET_WHSEC }))).status).toBe(401);
    expect(await balanceMilli()).toBe(0);
    // Each accepts its own.
    expect((await hook("/api/payments/webhook", await world.signed(order.order_id, { secret: WALLET_WHSEC }))).status).toBe(200);
    expect(await balanceMilli()).toBe(1_500_000);
    const paid = await hook("/api/checkout/webhook", await world.signed(session.id, { secret: CHECKOUT_WHSEC }));
    expect(await paid.json()).toMatchObject({ status: "PAID" });
  });

  it("with only the shared PX_PAYMENT_WEBHOOK_SECRET, a brick falls back to it", async () => {
    const { world, newOrder, deliver } = setup("stripe");
    const orderId = await newOrder();
    world.markPaid(orderId);
    expect((await deliver(await world.signed(orderId))).status).toBe(200);
  });

  it("a client idempotency key starting with order: or plan-credits: is refused on deduct (body or header), charge and transfer", async () => {
    const { call } = setup("cashfree");
    const key = "order:0123456789abcdef";
    for (const [path, body] of [
      ["/api/wallet/deduct", { amount: 1, idempotencyKey: key }],
      ["/api/wallet/charge", { action: "email.send", idempotencyKey: "ORDER:x" }],
      ["/api/wallet/transfer", { toWorkspaceId: "ws-b", amount: 1, idempotencyKey: key }],
    ] as const) {
      const res = await call("POST", path, body);
      expect(res.status, path).toBe(400);
      expect(await res.json(), path).toMatchObject({ code: "IDEMPOTENCY_KEY_RESERVED" });
    }
    // Story 3.7: subscription-plans' grant keys (per period and per paid plan order) are reserved too.
    for (const [path, body] of [
      ["/api/wallet/deduct", { amount: 1, idempotencyKey: "plan-credits:free:0" }],
      ["/api/wallet/charge", { action: "email.send", idempotencyKey: "Plan-Credits:pro:order:plan_0123456789abcdef01234567" }],
      ["/api/wallet/transfer", { toWorkspaceId: "ws-b", amount: 1, idempotencyKey: "plan-credits:pro:0" }],
    ] as const) {
      const res = await call("POST", path, body);
      expect(res.status, path).toBe(400);
      expect(await res.json(), path).toMatchObject({ code: "IDEMPOTENCY_KEY_RESERVED" });
    }
  });

  it("an order's ledger key held by another operation is an error (500, the provider retries) with a log line, never already_processed", async () => {
    const { world, newOrder, deliver } = setup("cashfree");
    const orderId = await newOrder();
    world.markPaid(orderId);
    // A row under the order's key that is not its top-up (as a client deduct could once write).
    await db
      .prepare(
        "INSERT INTO credit_ledger (id, workspace_id, user_id, type, amount_milli, balance_after_milli, reason, metadata, idempotency_key) VALUES ('squat', 'ws-a', 'user-a', 'deduction', 0, 0, 'usage', ?, ?)",
      )
      .bind(JSON.stringify({ op: "deduct" }), `order:${orderId}`)
      .run();
    const res = await deliver(await world.signed(orderId));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "LEDGER_KEY_CONFLICT", credited: false });
    expect(await balanceMilli()).toBe(0);
    expect((await db.prepare("SELECT processed FROM credit_orders WHERE order_id = ?").bind(orderId).first<{ processed: number }>())!.processed).toBe(0);
    expect(logged.some((l) => l.includes("held by another operation"))).toBe(true);
  });

  it("notify_url: the configured publicOrigin wins; otherwise https on the request host; a host no provider can reach is 503 NOTIFY_URL_UNAVAILABLE", async () => {
    const configured = setup("cashfree", { publicOrigin: "https://pay.example.com" });
    await configured.newOrder();
    expect((JSON.parse(configured.world.requests[0]!.body!) as { order_meta: { notify_url: string } }).order_meta.notify_url).toBe(
      "https://pay.example.com/api/payments/webhook",
    );

    const plainHttp = setup("cashfree", { origin: "http://app.test" });
    await plainHttp.newOrder();
    expect((JSON.parse(plainHttp.world.requests[0]!.body!) as { order_meta: { notify_url: string } }).order_meta.notify_url).toBe(
      "https://app.test/api/payments/webhook",
    );

    for (const origin of ["http://localhost:8787", "http://127.0.0.1:8787"]) {
      const local = setup("cashfree", { origin });
      const res = await local.call("POST", "/api/payments/create-order", { amount: 150, customerPhone: "9999999999" });
      expect(res.status, origin).toBe(503);
      expect(await res.json(), origin).toMatchObject({ code: "NOTIFY_URL_UNAVAILABLE" });
      expect(local.world.requests).toEqual([]);
    }
    // A webhook on such a host still verifies (it sends no notify URL).
    const local = setup("cashfree", { origin: "http://localhost:8787", publicOrigin: "https://pay.example.com" });
    const orderId = await local.newOrder();
    local.world.markPaid(orderId);
    expect((await local.deliver(await local.world.signed(orderId))).status).toBe(200);
  });

  it("Stripe: a succeeded intent counts as paid only when amount_received equals amount", async () => {
    const { world, newOrder, deliver } = setup("stripe");
    const orderId = await newOrder();
    world.markPaid(orderId);
    world.tamper(orderId, { received: 14_999 });
    const short = await deliver(await world.signed(orderId));
    expect(short.status).toBe(409);
    expect(await short.json()).toMatchObject({ status: "AMOUNT_NOT_RECEIVED", credited: false });
    expect(await balanceMilli()).toBe(0);
    world.tamper(orderId, { received: undefined });
    expect((await deliver(await world.signed(orderId))).status).toBe(200);
    expect(await balanceMilli()).toBe(1_500_000);
  });
});

describe("resolvePaymentGateway directly: every refusal and odd provider answer (story 3.6)", () => {
  const answer = (status: number, body: string) => async () => new Response(body, { status, headers: { "content-type": "application/json" } });
  const stripeEnv = { PX_PAYMENT_SECRET_KEY: "rk_test_restricted_key_0001", PX_PAYMENT_WEBHOOK_SECRET: STRIPE_WHSEC };
  const stripe = (fetchImpl: (url: string | URL, init?: RequestInit) => Promise<Response>, extra: Partial<PaymentGatewayRequest> = {}) =>
    resolvePaymentGateway({
      provider: "stripe",
      environment: "sandbox",
      env: stripeEnv,
      notifyUrl: `${ORIGIN}/hook`,
      fetch: fetchImpl,
      resolveHost: null,
      ...extra,
    });
  const order = { orderId: "order_0123456789abcdef", amountMinor: 500, currency: "USD", customerId: "user-a" };
  const stripeSigned = async (body: string, header?: (sig: string, t: string) => string) => {
    const t = String(Math.floor(Date.now() / 1000));
    const sig = toHex(await hmacSha256(STRIPE_WHSEC, `${t}.${body}`));
    return new Headers({ "stripe-signature": header ? header(sig, t) : `t=${t},v1=${sig}` });
  };

  it("no provider, no environment, or an env that is not an object is NOT_CONFIGURED", () => {
    expect(() => resolvePaymentGateway({ provider: undefined, environment: "sandbox", env: {}, notifyUrl: `${ORIGIN}/h` })).toThrow(
      /paymentProvider setting is empty/,
    );
    expect(() => resolvePaymentGateway({ provider: "cashfree", environment: undefined, env: {}, notifyUrl: `${ORIGIN}/h` })).toThrow(/sandbox" or "production/);
    expect(() => resolvePaymentGateway({ provider: "cashfree", environment: "sandbox", env: null, notifyUrl: `${ORIGIN}/h` })).toThrow(
      /PX_PAYMENT_KEY_ID, PX_PAYMENT_SECRET_KEY/,
    );
  });

  it("a brick's own webhook secret name is used when set, else the shared one; a malformed name is ignored; a missing one is named", () => {
    const env = { PX_PAYMENT_SECRET_KEY: STRIPE_KEY };
    expect(() =>
      resolvePaymentGateway({ provider: "stripe", environment: "sandbox", env, notifyUrl: `${ORIGIN}/h`, webhookSecretName: "PX_OWN_WEBHOOK_SECRET" }),
    ).toThrow(/PX_OWN_WEBHOOK_SECRET \(or PX_PAYMENT_WEBHOOK_SECRET\)/);
    expect(() => resolvePaymentGateway({ provider: "stripe", environment: "sandbox", env, notifyUrl: `${ORIGIN}/h`, webhookSecretName: "not a name" })).toThrow(
      /Stripe needs the Worker secret\(s\) PX_PAYMENT_WEBHOOK_SECRET$/,
    );
    expect(() =>
      resolvePaymentGateway({
        provider: "stripe",
        environment: "sandbox",
        env: { ...env, PX_OWN: "whsec_x" },
        notifyUrl: `${ORIGIN}/h`,
        webhookSecretName: "PX_OWN",
      }),
    ).not.toThrow();
  });

  it("Stripe createOrder: a non-2xx, a 2xx without an intent id, a body that is not JSON and an unreachable API are PROVIDER_ERROR", async () => {
    await expect(stripe(answer(402, "{}")).createOrder(order)).rejects.toMatchObject({ code: "PROVIDER_ERROR", status: 402 });
    await expect(stripe(answer(200, "{}")).createOrder(order)).rejects.toThrow(/no payment intent id/);
    await expect(stripe(answer(200, "not json")).createOrder(order)).rejects.toThrow(/no payment intent id/);
    await expect(
      stripe(async () => {
        throw new TypeError("network down");
      }).createOrder(order),
    ).rejects.toThrow(/could not be reached/);
    await expect(stripe(answer(200, "{}")).createOrder({ ...order, currency: "HUF" })).rejects.toThrow(/NOT_SUPPORTED/);
  });

  it("Stripe createOrder without a client secret answers with the intent id; the restricted test key and the idempotency key are sent", async () => {
    const sent: Headers[] = [];
    const created = await stripe(async (_url, init) => {
      sent.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ id: "pi_only" }), { status: 200 });
    }).createOrder(order);
    expect(created).toEqual({ paymentSessionId: "pi_only", orderId: order.orderId, providerRef: "pi_only" });
    expect(sent[0]!.get("idempotency-key")).toBe(`order:${order.orderId}`);
    expect(sent[0]!.get("authorization")).toBe("Bearer rk_test_restricted_key_0001");
  });

  it("Stripe fetchOrder: odd answers never read as a match; an error answer or no stored intent id fails", async () => {
    const odd = await stripe(answer(200, JSON.stringify({ amount: "500", currency: 7 }))).fetchOrder(order.orderId, "pi_1");
    expect(odd).toEqual({ orderId: "", status: "", amountMinor: Number.NaN, currency: "", customerId: "" });
    await expect(stripe(answer(404, "{}")).fetchOrder(order.orderId, "pi_1")).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
    await expect(stripe(answer(200, "{}")).fetchOrder(order.orderId, undefined)).rejects.toThrow(/no Stripe payment intent id/);
  });

  it("Stripe webhooks: malformed signature headers are invalid; signed bodies that are not an order event are ignored", async () => {
    const gw = stripe(answer(200, "{}"));
    const body = JSON.stringify({ type: "payment_intent.succeeded", data: { object: { metadata: { order_id: "order_0123456789abcdef" } } } });
    expect(await gw.verifyWebhook(body, await stripeSigned(body, (sig, t) => `junk,t=${t},v0=abc,v1=${sig}`))).toEqual({
      kind: "order",
      orderId: "order_0123456789abcdef",
    });
    expect(await gw.verifyWebhook(body, await stripeSigned(body, (_sig, t) => `t=${t}`))).toEqual({ kind: "invalid" });
    expect(await gw.verifyWebhook(body, new Headers())).toEqual({ kind: "invalid" });
    for (const other of ["not json", JSON.stringify({ type: "payment_intent.succeeded", data: { object: {} } }), JSON.stringify({ type: "charge.refunded" })])
      expect(await gw.verifyWebhook(other, await stripeSigned(other)), other).toEqual({ kind: "ignored" });
  });

  it("Cashfree: odd create, fetch and webhook answers are refused or ignored, never matched", async () => {
    const cashfree = (fetchImpl: (url: string | URL, init?: RequestInit) => Promise<Response>) =>
      resolvePaymentGateway({
        provider: "cashfree",
        environment: "sandbox",
        env: { PX_PAYMENT_KEY_ID: CASHFREE_KEY_ID, PX_PAYMENT_SECRET_KEY: CASHFREE_SECRET },
        notifyUrl: `${ORIGIN}/hook`,
        customerPhone: "9999999999",
        fetch: fetchImpl,
        resolveHost: null,
      });
    const inr = { ...order, currency: "INR" };
    await expect(cashfree(answer(200, "[1]")).createOrder(inr)).rejects.toThrow(/returned no JSON object/);
    expect(await cashfree(answer(200, JSON.stringify({ payment_session_id: "s", cf_order_id: 42 }))).createOrder(inr)).toMatchObject({ providerRef: "42" });
    expect(await cashfree(answer(200, JSON.stringify({ payment_session_id: "s" }))).createOrder(inr)).toMatchObject({ providerRef: inr.orderId });
    expect(await cashfree(answer(200, JSON.stringify({ order_status: 3, order_amount: "1e3" }))).fetchOrder(inr.orderId, undefined)).toEqual({
      orderId: "",
      status: "",
      amountMinor: Number.NaN,
      currency: "",
      customerId: "",
    });
    const gw = cashfree(answer(200, "{}"));
    const sign = async (body: string, ts = String(Date.now())) =>
      new Headers({ "x-webhook-timestamp": ts, "x-webhook-signature": toBase64(await hmacSha256(CASHFREE_SECRET, ts + body)) });
    const named = JSON.stringify({ data: { order: { order_id: "order_0123456789abcdef" } } });
    expect(await gw.verifyWebhook(named, await sign(named))).toEqual({ kind: "order", orderId: "order_0123456789abcdef" });
    expect(await gw.verifyWebhook("not json", await sign("not json"))).toEqual({ kind: "ignored" });
    expect(await gw.verifyWebhook(named, await sign(named, "12:00"))).toEqual({ kind: "invalid" });
  });
});
