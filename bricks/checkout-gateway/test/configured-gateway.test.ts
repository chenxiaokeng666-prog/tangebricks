import { env } from "cloudflare:workers";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotConfiguredError, applyMigration } from "@tangebricks/sdk";
import type { D1Like, PaymentGateway } from "@tangebricks/sdk";
import migration from "../migrations/0001_checkout_gateway.sql?raw";
import migration0002 from "../migrations/0002_verified_payments.sql?raw";
import { createCheckoutRoutes } from "../src/index.ts";
import type { CheckoutEnv, CheckoutRoutesOptions } from "../src/index.ts";
// Test only: the wallet brick's fake gateway (the same provider-neutral PaymentGateway). Nothing in src imports it.
import { createFakeGateway } from "@tangebricks/credit-wallet";

// Story 3.6: the configured gateway path (a resolver the assembler passes when paymentProvider is set), with a stub
// resolver standing in for @tangebricks/gateway-adapters/configured: what checkout hands it, and every refusal on the way.

const db = env.DB as D1Like;
const WS = "ws_checkout_configured";
const USER = "user-buyer";
const ORIGIN = "https://shop.example";

// STUB WORKSPACE CONTEXT, test only: the verified ctx the workspace guard sets, from two headers.
const stubContext: MiddlewareHandler<CheckoutEnv> = async (c, next) => {
  const ws = c.req.header("x-test-ws");
  if (ws) c.set("ctx" as never, Object.freeze({ workspaceId: ws, userId: c.req.header("x-test-user") ?? USER, role: "owner" }) as never);
  await next();
};

beforeEach(async () => {
  expect.hasAssertions();
  await db.prepare("DROP TABLE IF EXISTS pay_invoices").run();
  await db.prepare("DROP TABLE IF EXISTS pay_checkout_sessions").run();
  await applyMigration(db, migration);
  await applyMigration(db, migration0002);
});
afterEach(() => vi.restoreAllMocks());

type Seen = Parameters<NonNullable<CheckoutRoutesOptions["gatewayResolver"]>>[0];

function appWith(resolve: (request: Seen) => PaymentGateway, options: Partial<CheckoutRoutesOptions> = {}) {
  const seen: Seen[] = [];
  const app = new Hono<CheckoutEnv>();
  app.use("/api/*", stubContext);
  app.route(
    "/api",
    createCheckoutRoutes({
      currency: "INR",
      paymentProvider: "cashfree",
      paymentEnvironment: "sandbox",
      gatewayResolver: (request) => {
        seen.push(request);
        return resolve(request);
      },
      ...options,
    }),
  );
  const create = (body: unknown = { lineItems: [{ description: "Plan", quantity: 1, unitAmountCents: 500 }] }, origin = ORIGIN) =>
    app.request(
      `${origin}/api/checkout/sessions`,
      { method: "POST", headers: { "content-type": "application/json", "x-test-ws": WS }, body: typeof body === "string" ? body : JSON.stringify(body) },
      { DB: db, PX_SOME_SECRET: "x" },
    );
  const webhook = (headers: Headers, body: string) => app.request(`${ORIGIN}/api/checkout/webhook`, { method: "POST", headers, body }, { DB: db });
  return { app, seen, create, webhook };
}

describe("checkout-gateway with a configured gateway resolver (story 3.6)", () => {
  it("hands the resolver its settings, the Worker env, its own webhook URL, its own webhook secret name and the phone", async () => {
    const fake = createFakeGateway();
    const { seen, create } = appWith(() => fake);
    const res = await create({ lineItems: [{ description: "Plan", quantity: 1, unitAmountCents: 500 }], customerPhone: "+919999999999" });
    expect(res.status).toBe(201);
    expect(seen[0]).toMatchObject({
      provider: "cashfree",
      environment: "sandbox",
      notifyUrl: `${ORIGIN}/api/checkout/webhook`,
      webhookSecretName: "PX_CHECKOUT_WEBHOOK_SECRET",
      customerPhone: "+919999999999",
      env: { PX_SOME_SECRET: "x" },
    });
  });

  it("uses publicOrigin when it is set, and refuses a host no provider can reach with 503 NOTIFY_URL_UNAVAILABLE", async () => {
    const fake = createFakeGateway();
    const configured = appWith(() => fake, { publicOrigin: "https://pay.example.com" });
    expect((await configured.create(undefined, "http://localhost:8787")).status).toBe(201);
    expect(configured.seen[0]!.notifyUrl).toBe("https://pay.example.com/api/checkout/webhook");

    const local = appWith(() => fake);
    const res = await local.create(undefined, "http://127.0.0.1:8787");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "NOTIFY_URL_UNAVAILABLE" });
    expect(local.seen).toEqual([]);
  });

  it("a resolver that is NOT_CONFIGURED answers 503 on session creation and on the webhook", async () => {
    const { create, webhook } = appWith(() => {
      throw new NotConfiguredError("Cashfree needs the Worker secret(s) PX_PAYMENT_KEY_ID");
    });
    const res = await create();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "NOT_CONFIGURED" });
    expect((await webhook(new Headers({ "content-type": "application/json" }), "{}")).status).toBe(503);
  });

  it("any other resolver failure is a 500, on the webhook without the error's text", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { create, webhook } = appWith(() => {
      throw new TypeError("boom with detail");
    });
    // Session creation rethrows to the host (Hono's own error handler answers 500).
    expect((await create()).status).toBe(500);
    errors.mockClear();
    const hook = await webhook(new Headers({ "content-type": "application/json" }), "{}");
    expect(hook.status).toBe(500);
    expect(await hook.json()).toEqual({ error: "Webhook verification failed" });
    expect(errors.mock.calls.flat().join(" ")).not.toContain("boom with detail");
  });

  it("a provider that needs the customer's phone answers 400 CUSTOMER_DETAILS_REQUIRED and records nothing", async () => {
    const fake = createFakeGateway();
    const { create } = appWith(() => ({
      ...fake,
      createOrder: () => Promise.reject(Object.assign(new Error("CUSTOMER_DETAILS_REQUIRED: no phone"), { code: "CUSTOMER_DETAILS_REQUIRED" })),
    }));
    const res = await create();
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "CUSTOMER_DETAILS_REQUIRED" });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM pay_checkout_sessions").first<{ n: number }>())!.n).toBe(0);
  });

  it("with a resolver but no provider set, nothing is configured: placeholder sessions, and the webhook answers 503", async () => {
    const { create, webhook, seen } = appWith(() => createFakeGateway(), { paymentProvider: "" });
    const res = await create();
    expect(res.status).toBe(201);
    expect(((await res.json()) as { session: { checkout_url: string } }).session.checkout_url).toBeTruthy();
    expect((await webhook(new Headers(), "{}")).status).toBe(503);
    expect(seen).toEqual([]);
  });

  it("a refused (forged) webhook is 401 with a log line that holds no header or body", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = createFakeGateway();
    const { webhook } = appWith(() => fake);
    const res = await webhook(new Headers({ "x-fake-signature": "forged-signature-value" }), JSON.stringify({ order_id: "cs_secretbody" }));
    expect(res.status).toBe(401);
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("payment webhook refused");
    expect(logged).not.toContain("forged-signature-value");
    expect(logged).not.toContain("cs_secretbody");
  });

  it("a signed webhook for a session that is no longer pending changes nothing", async () => {
    const fake = createFakeGateway();
    const { create, webhook } = appWith(() => fake);
    const { session } = (await (await create()).json()) as { session: { id: string } };
    await db.prepare("UPDATE pay_checkout_sessions SET status = 'expired' WHERE id = ?").bind(session.id).run();
    fake.setOrder(session.id, { status: "PAID" });
    const hook = await fake.signWebhook(session.id);
    const res = await webhook(hook.headers, hook.body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "expired" });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM pay_invoices").first<{ n: number }>())!.n).toBe(0);
  });

  it("requests without a workspace context or with a bad body are refused before anything else", async () => {
    const { app, create } = appWith(() => createFakeGateway());
    for (const path of ["/api/checkout/sessions/cs_x", "/api/checkout/invoices", "/api/checkout/invoices/inv_x"]) {
      expect((await app.request(`${ORIGIN}${path}`, {}, { DB: db })).status, path).toBe(400);
    }
    expect((await app.request(`${ORIGIN}/api/checkout/sessions`, { method: "POST", body: "{}" }, { DB: db })).status).toBe(400);
    expect((await create("not json")).status).toBe(400);
    const items = Array.from({ length: 50 }, (_, i) => ({ description: `${"x".repeat(200)} ${i}`, quantity: 1, unitAmountCents: 1 }));
    expect((await create({ lineItems: items })).status).toBe(400);
  });
});
