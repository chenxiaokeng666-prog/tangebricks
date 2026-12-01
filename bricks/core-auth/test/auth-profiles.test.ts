import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PX_RATE_LIMITS_DDL, applyMigration, rateLimit } from "@tangebricks/sdk";
import type { D1Like, RateLimitKey, TransactionalEmailSender } from "@tangebricks/sdk";
import { createMessageRoutes, transactionalEmail } from "@tangebricks/omnichannel-outbound";
import outbox1 from "../../omnichannel-outbound/migrations/0001_omnichannel_outbound.sql?raw";
import outbox2 from "../../omnichannel-outbound/migrations/0002_sender_verification_and_credentials.sql?raw";
import outbox3 from "../../omnichannel-outbound/migrations/0003_outbox.sql?raw";
import authMigrationSql from "../migrations/0001_core_auth.sql?raw";
import {
  EMAIL_OTP_ATTEMPTS,
  EMAIL_OTP_TTL_SECONDS,
  PASSWORD_PATHS,
  TURNSTILE_ACTION,
  TURNSTILE_ENDPOINTS,
  turnstileEndpoints,
  blockedAuthPath,
  createAuthRoutes,
  resolveAuthProfile,
  sessionMiddleware,
} from "../src/index.ts";
import type { AuthEnv } from "../src/index.ts";
import manifest from "../brick.manifest.json";

// Story 6.17: auth profiles. "free" (the default): passwordless (emailed codes, sign-in links, GitHub/Google), every
// password route refused with 403 PASSWORDS_DISABLED. "paid": passwords too. Mocked providers only: no real OAuth call,
// no real Turnstile call, mail only to the outbox.

const db = env.DB as unknown as D1Like;
const ORIGIN = "https://app.example.test";
const ACCESS_KEY = "auth-profiles-access-key-0123456789";

type TestEnv = AuthEnv & { POC_ACCESS_KEY?: string; PX_RATE_LIMITS?: string };
const TEST_ENV: TestEnv = {
  DB: db,
  BETTER_AUTH_SECRET: "test-better-auth-secret-key-0123456789abcdef",
  POC_ACCESS_KEY: ACCESS_KEY,
  PX_ALLOWED_ORIGINS: ORIGIN,
};

async function resetDb(): Promise<void> {
  for (const table of [
    "verification",
    "account",
    "session",
    "user",
    "msg_outbox",
    "msg_transactional_outbox",
    "msg_dispatches",
    "msg_channels",
    "px_rate_limits",
    "app_notes",
  ]) {
    await db.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  }
  await applyMigration(db, authMigrationSql);
  await applyMigration(db, outbox1);
  await applyMigration(db, outbox2);
  await applyMigration(db, outbox3);
  await applyMigration(db, PX_RATE_LIMITS_DDL);
}

beforeEach(async () => {
  expect.hasAssertions();
  await resetDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function buildApp(options: { authProfile?: string; mailer?: TransactionalEmailSender | null; rateLimits?: boolean; turnstileSiteKey?: string } = {}) {
  const app = new Hono<{ Bindings: TestEnv }>();
  app.use("/api/*", sessionMiddleware);
  if (options.rateLimits) {
    for (const rule of manifest.rateLimits) app.on(rule.method, `/api${rule.path}`, rateLimit({ ...rule, key: rule.key as RateLimitKey }));
  }
  const mailer = options.mailer === null ? undefined : (options.mailer ?? transactionalEmail);
  app.route(
    "/api",
    createAuthRoutes({
      sessionDuration: 86400,
      ...(options.authProfile !== undefined ? { authProfile: options.authProfile } : {}),
      ...(options.turnstileSiteKey ? { turnstileSiteKey: options.turnstileSiteKey } : {}),
      ...(mailer ? { mailer } : {}),
    }),
  );
  app.route("/api", createMessageRoutes());
  return app;
}
type App = ReturnType<typeof buildApp>;

async function call(
  app: App,
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; headers?: Record<string, string>; env?: TestEnv } = {},
) {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set("cookie", options.cookie);
  if (method !== "GET" && !headers.has("origin")) headers.set("origin", ORIGIN);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const res = await app.fetch(
    new Request(`${ORIGIN}${path}`, { method, headers, redirect: "manual", ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}) }),
    options.env ?? TEST_ENV,
  );
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { status: res.status, text, json, headers: res.headers };
}

const cookieOf = (headers: Headers) =>
  (headers.getSetCookie?.() ?? [])
    .map((line) => line.split(";")[0]!)
    .filter((pair) => pair.includes("session_token=") && !pair.endsWith("="))
    .join("; ");

async function outboxFor(app: App, recipient: string) {
  const res = await call(app, "GET", `/api/message-outbox?recipient=${encodeURIComponent(recipient)}`, { headers: { "x-poc-key": ACCESS_KEY } });
  expect(res.status).toBe(200);
  return (res.json.messages as Array<{ kind: string; subject: string; body: string }>) ?? [];
}

/** The code in the newest email-code mail to `email`, read from the outbox as the live drill reads it. */
async function latestCode(app: App, email: string): Promise<string> {
  const mails = (await outboxFor(app, email)).filter((m) => m.kind === "email-otp");
  const code = /\b(\d{6})\b/.exec(mails[0]?.body ?? "")?.[1];
  expect(code).toMatch(/^\d{6}$/);
  return code!;
}

const sendCode = (app: App, email: string, extra: { headers?: Record<string, string>; env?: TestEnv; type?: string } = {}) =>
  call(app, "POST", "/api/auth/email-otp/send-verification-otp", {
    body: { email, type: extra.type ?? "sign-in" },
    ...(extra.headers ? { headers: extra.headers } : {}),
    ...(extra.env ? { env: extra.env } : {}),
  });
const signInWithCode = (app: App, email: string, otp: string, name?: string) =>
  call(app, "POST", "/api/auth/sign-in/email-otp", { body: { email, otp, ...(name ? { name } : {}) } });

async function signUpByCode(app: App, email: string) {
  expect((await sendCode(app, email)).status).toBe(200);
  const res = await signInWithCode(app, email, await latestCode(app, email), "Code User");
  expect(res.status).toBe(200);
  return { cookie: cookieOf(res.headers), userId: (res.json.user as { id: string }).id };
}

describe("the profile setting (story 6.17)", () => {
  test('exactly "paid" is paid; unset or anything else is free (fail closed)', () => {
    expect(resolveAuthProfile("paid")).toBe("paid");
    for (const value of [undefined, "free", "PAID", "paid ", "", 1, null]) expect(resolveAuthProfile(value)).toBe("free");
  });

  test("the manifest: authProfile defaults to free (paid for an app upgraded from an older core-auth), passwords to false, and the refusals are declared", () => {
    expect(manifest.settings.authProfile).toEqual({ type: "enum", values: ["free", "paid"], default: "free", upgradeDefault: "paid", since: "2.4.0" });
    expect(manifest.settings.passwords.default).toBe(false);
    expect(manifest.settingRules[0]!.when).toEqual([
      { setting: "authProfile", equals: "free" },
      { setting: "passwords", equals: true },
    ]);
    expect(manifest.settingRules[1]!.when).toEqual([
      { setting: "authProfile", equals: "free" },
      { capabilityProvided: "transactional-email", equals: false },
    ]);
    // No CPU limit is declared: Workers Paid's default (30 s per request) already covers a password hash.
    expect("cpuLimits" in manifest).toBe(false);
    expect(manifest.rateLimits.find((r) => r.bucket === "auth-otp-sign-in-account-day")).toMatchObject({ limit: 30, windowSeconds: 86400, key: "field:email" });
    expect(manifest.worker.routes[0]!.options.authProfile).toEqual({ $setting: "authProfile" });
  });

  test("passwords: true with the free profile is refused when the routes are built (the assembler refuses it first)", () => {
    expect(() => createAuthRoutes({ passwords: true })).toThrow(/needs authProfile "paid"/);
    expect(() => createAuthRoutes({ authProfile: "free", passwords: true })).toThrow(/needs authProfile "paid"/);
    expect(() => createAuthRoutes({ authProfile: "paid", passwords: true })).not.toThrow();
  });

  test("blockedAuthPath: every password path on free, none on paid; the email-code reset and email change on neither", () => {
    for (const sub of PASSWORD_PATHS) {
      expect(blockedAuthPath(`/api/auth${sub}`, false)).toBe("passwords");
      expect(blockedAuthPath(`/api/auth${sub}/`, false)).toBe("passwords");
      expect(blockedAuthPath(`/api/auth${sub}`, true)).toBeNull();
    }
    expect(blockedAuthPath("/api/auth/reset-password/some-token", false)).toBe("passwords");
    expect(blockedAuthPath("/api/auth//sign-in//email", false)).toBe("passwords");
    for (const path of ["/api/auth/email-otp/reset-password", "/api/auth/forget-password/email-otp", "/api/auth/email-otp/change-email"]) {
      expect(blockedAuthPath(path, true)).toBe("not-offered");
      expect(blockedAuthPath(path, false)).toBe("not-offered");
    }
    for (const path of ["/api/auth/sign-in/email-otp", "/api/auth/email-otp/send-verification-otp", "/api/auth/get-session", "/api/auth/sign-in/magic-link"]) {
      expect(blockedAuthPath(path, false)).toBeNull();
    }
  });
});

describe("free profile: passwords off (story 6.17)", () => {
  test("every password route answers 403 PASSWORDS_DISABLED with a pointer to the passwordless methods, and writes nothing", async () => {
    for (const app of [buildApp(), buildApp({ authProfile: "free" }), buildApp({ authProfile: "typo" })]) {
      const attempts = [
        call(app, "POST", "/api/auth/signup", { body: { email: "ada@example.com", password: "correct-horse-battery" } }),
        call(app, "POST", "/api/auth/login", { body: { email: "ada@example.com", password: "correct-horse-battery" } }),
        call(app, "POST", "/api/auth/sign-up/email", { body: { email: "ada@example.com", password: "correct-horse-battery", name: "Ada" } }),
        call(app, "POST", "/api/auth/sign-in/email", { body: { email: "ada@example.com", password: "correct-horse-battery" } }),
        call(app, "POST", "/api/auth/request-password-reset", { body: { email: "ada@example.com" } }),
        call(app, "POST", "/api/auth/reset-password", { body: { token: "x", newPassword: "another-long-password" } }),
        call(app, "GET", "/api/auth/reset-password/some-token?callbackURL=/"),
        call(app, "POST", "/api/auth/change-password", { body: { currentPassword: "a", newPassword: "b-long-password" } }),
      ];
      for (const res of await Promise.all(attempts)) {
        expect(res.status).toBe(403);
        expect(res.json).toEqual({
          error: { code: "PASSWORDS_DISABLED", message: expect.stringContaining("/api/auth/email-otp/send-verification-otp"), methods: "/api/auth/methods" },
        });
      }
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())!.n).toBe(0);
  });

  test("GET /auth/methods says what the page may offer", async () => {
    const free = await call(buildApp({ turnstileSiteKey: "0x4AAAAAAAtest" }), "GET", "/api/auth/methods");
    expect(free.status).toBe(200);
    expect(free.json).toEqual({
      profile: "free",
      passwords: false,
      emailOtp: true,
      magicLink: true,
      passkeys: false,
      social: [],
      turnstileSiteKey: "0x4AAAAAAAtest",
    });
    const social = await call(buildApp({ authProfile: "paid", mailer: null }), "GET", "/api/auth/methods", {
      env: { ...TEST_ENV, GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret", GOOGLE_CLIENT_ID: "g-id", GOOGLE_CLIENT_SECRET: " " },
    });
    // Google has no secret (blank), so only GitHub is configured.
    expect(social.json).toEqual({
      profile: "paid",
      passwords: true,
      emailOtp: false,
      magicLink: false,
      passkeys: false,
      social: ["github"],
      turnstileSiteKey: null,
    });
  });

  test("paid: password sign-up and sign-in work as before (story 6.10's hash), and email codes work too", async () => {
    const app = buildApp({ authProfile: "paid" });
    const up = await call(app, "POST", "/api/auth/sign-up/email", { body: { email: "ada@example.com", password: "correct-horse-battery", name: "Ada" } });
    expect(up.status).toBe(200);
    const row = await db.prepare('SELECT "password" FROM "account" WHERE "providerId" = ?').bind("credential").first<{ password: string }>();
    expect(row!.password.startsWith("v2$scrypt$")).toBe(true);
    expect((await call(app, "POST", "/api/auth/sign-in/email", { body: { email: "ada@example.com", password: "correct-horse-battery" } })).status).toBe(200);
    expect((await sendCode(app, "ada@example.com")).status).toBe(200);
    const signIn = await signInWithCode(app, "ada@example.com", await latestCode(app, "ada@example.com"));
    expect(signIn.status).toBe(200);
    expect((signIn.json.user as { email: string }).email).toBe("ada@example.com");
  });
});

describe("email codes (story 6.17)", () => {
  test("sign-up by code: a new email gets a 6-digit code in the outbox; signing in with it creates the account and a session", async () => {
    const app = buildApp();
    const sent = await sendCode(app, "new@example.com");
    expect(sent.status).toBe(200);
    expect(sent.json).toEqual({ success: true });
    const mails = await outboxFor(app, "new@example.com");
    expect(mails).toHaveLength(1);
    expect(mails[0]!.kind).toBe("email-otp");
    const code = await latestCode(app, "new@example.com");
    expect(sent.text).not.toContain(code);

    // Stored encrypted with the auth secret, never in plain text; expires within 5 minutes.
    const stored = await db.prepare('SELECT "value", "expiresAt" FROM "verification"').all<{ value: string; expiresAt: string }>();
    expect(stored.results).toHaveLength(1);
    expect(stored.results[0]!.value).not.toContain(code);
    expect(Date.parse(stored.results[0]!.expiresAt) - Date.now()).toBeLessThanOrEqual(EMAIL_OTP_TTL_SECONDS * 1000);
    expect(EMAIL_OTP_TTL_SECONDS).toBeLessThanOrEqual(300);

    const signIn = await signInWithCode(app, "new@example.com", code, "New User");
    expect(signIn.status).toBe(200);
    const cookie = cookieOf(signIn.headers);
    expect(cookie).toContain("session_token=");
    const me = await call(app, "GET", "/api/auth/me", { cookie });
    expect(me.status).toBe(200);
    expect((me.json.user as { email: string }).email).toBe("new@example.com");
    const user = await db.prepare('SELECT "emailVerified" FROM "user" WHERE email = ?').bind("new@example.com").first<{ emailVerified: number }>();
    expect(user!.emailVerified).toBe(1);
    // No password anywhere.
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "account" WHERE "password" IS NOT NULL').first<{ n: number }>())!.n).toBe(0);

    // A code works once.
    expect((await signInWithCode(app, "new@example.com", code)).status).toBe(400);
  });

  test(`a code allows ${EMAIL_OTP_ATTEMPTS} wrong guesses, then even the right code is refused`, async () => {
    const app = buildApp();
    await sendCode(app, "ada@example.com");
    const code = await latestCode(app, "ada@example.com");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < EMAIL_OTP_ATTEMPTS; i++) expect((await signInWithCode(app, "ada@example.com", wrong)).status).toBe(400);
    const right = await signInWithCode(app, "ada@example.com", code);
    expect(right.status).toBe(403);
    expect(right.json.code).toBe("TOO_MANY_ATTEMPTS");
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())!.n).toBe(0);
  });

  test("an expired code is refused", async () => {
    const app = buildApp();
    await sendCode(app, "ada@example.com");
    const code = await latestCode(app, "ada@example.com");
    await db
      .prepare('UPDATE "verification" SET "expiresAt" = ?')
      .bind(new Date(Date.now() - 1000).toISOString())
      .run();
    const res = await signInWithCode(app, "ada@example.com", code);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("OTP_EXPIRED");
  });

  test("a known and an unknown email get the same answer", async () => {
    const app = buildApp();
    await signUpByCode(app, "ada@example.com");
    const known = await sendCode(app, "ada@example.com");
    const unknown = await sendCode(app, "nobody@example.com");
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(known.status);
    expect(unknown.text).toBe(known.text);
  });

  test("a code can be asked for only to sign in; the code reset, email change and email verification are not offered", async () => {
    const app = buildApp({ authProfile: "paid" });
    for (const type of ["email-verification", "forget-password", "change-email", "anything", undefined]) {
      const res = await call(app, "POST", "/api/auth/email-otp/send-verification-otp", { body: { email: "ada@example.com", ...(type ? { type } : {}) } });
      expect(res.status).toBe(400);
      expect((res.json.error as { code: string }).code).toBe("OTP_TYPE_REFUSED");
    }
    // the same check however the path is written (a trailing or doubled slash)
    for (const path of ["/api/auth/email-otp/send-verification-otp/", "/api/auth//email-otp/send-verification-otp"]) {
      const res = await call(app, "POST", path, { body: { email: "ada@example.com", type: "forget-password" } });
      expect(res.status).not.toBe(200);
    }
    for (const path of [
      "/api/auth/email-otp/request-password-reset",
      "/api/auth/forget-password/email-otp",
      "/api/auth/email-otp/reset-password",
      "/api/auth/email-otp/change-email",
      "/api/auth/email-otp/verify-email",
    ]) {
      const res = await call(app, "POST", path, { body: { email: "ada@example.com", otp: "123456", password: "long-enough-password" } });
      expect(res.status).toBe(404);
    }
    expect(await outboxFor(app, "ada@example.com")).toHaveLength(0);
  });

  test("without an email sender there are no email codes (and the free profile then signs in only with GitHub/Google)", async () => {
    const app = buildApp({ mailer: null });
    expect((await sendCode(app, "ada@example.com")).status).toBe(404);
  });

  test("rate limits (manifest, failing closed): 5 code emails per address per hour, 10 per IP", async () => {
    const app = buildApp({ rateLimits: true });
    const limitedEnv = { ...TEST_ENV, PX_RATE_LIMITS: JSON.stringify({}) };
    for (let i = 0; i < 5; i++) expect((await sendCode(app, "ada@example.com", { env: limitedEnv })).status).toBe(200);
    const sixth = await sendCode(app, "ADA@example.com", { env: limitedEnv });
    expect(sixth.status).toBe(429);
    // The refused sixth counted against the IP too (6 of 10): four more addresses pass, the next is refused.
    for (let i = 0; i < 4; i++) expect((await sendCode(app, `other${i}@example.com`, { env: limitedEnv })).status).toBe(200);
    expect((await sendCode(app, "eleventh@example.com", { env: limitedEnv })).status).toBe(429);
    const rules = manifest.rateLimits.filter((r) => r.path === "/auth/email-otp/send-verification-otp" || r.path === "/auth/sign-in/email-otp");
    expect(rules.every((r) => r.failClosed)).toBe(true);
    expect(rules.map((r) => r.key).sort()).toEqual(["field:email", "field:email", "field:email", "ip", "ip"]);
  });
});

describe("Turnstile on sending (story 6.17)", () => {
  const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
  const withSecret: TestEnv = { ...TEST_ENV, TURNSTILE_SECRET_KEY: "test-turnstile-secret" };

  test("unset: no Turnstile check at all (fails open by configuration); no call to Cloudflare", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect((await sendCode(buildApp(), "ada@example.com")).status).toBe(200);
    expect(fetchSpy.mock.calls.some(([input]) => String(input instanceof Request ? input.url : input).startsWith(siteverify))).toBe(false);
  });

  test("set: no token is refused, a rejected token is refused, a good token sends; nothing is mailed on a refusal", async () => {
    const app = buildApp();
    let verdict = true;
    let siteHost = "app.example.test";
    let siteAction = TURNSTILE_ACTION;
    const seen: Array<{ secret: string; response: string }> = [];
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === siteverify) {
        seen.push(JSON.parse(String(init?.body)) as { secret: string; response: string });
        return new Response(JSON.stringify({ success: verdict, hostname: siteHost, action: siteAction }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return original(input, init);
    });
    const missing = await sendCode(app, "ada@example.com", { env: withSecret });
    expect(missing.status).toBe(400);
    verdict = false;
    const rejected = await sendCode(app, "ada@example.com", { env: withSecret, headers: { "x-captcha-response": "bad-token" } });
    expect(rejected.status).toBe(403);
    expect(await outboxFor(app, "ada@example.com")).toHaveLength(0);
    verdict = true;
    const accepted = await sendCode(app, "ada@example.com", { env: withSecret, headers: { "x-captcha-response": "good-token" } });
    expect(accepted.status).toBe(200);
    expect(await outboxFor(app, "ada@example.com")).toHaveLength(1);
    // A token for another host, or for another action, is refused.
    siteHost = "evil.example";
    expect((await sendCode(app, "ada@example.com", { env: withSecret, headers: { "x-captcha-response": "other-host" } })).status).toBe(403);
    siteHost = "app.example.test";
    siteAction = "something-else";
    expect((await sendCode(app, "ada@example.com", { env: withSecret, headers: { "x-captcha-response": "other-action" } })).status).toBe(403);
    siteAction = TURNSTILE_ACTION;
    expect(await outboxFor(app, "ada@example.com")).toHaveLength(1);
    expect(seen.map((s) => s.response)).toEqual(["bad-token", "good-token", "other-host", "other-action"]);
    expect(seen.every((s) => s.secret === "test-turnstile-secret")).toBe(true);
    // The sign-in link request is guarded the same way.
    expect(TURNSTILE_ENDPOINTS).toContain("/sign-in/magic-link");
    expect((await call(app, "POST", "/api/auth/sign-in/magic-link", { body: { email: "ada@example.com" }, env: withSecret })).status).toBe(400);
    // On paid, the password-reset request is guarded as well (free refuses it outright).
    expect(turnstileEndpoints(true)).toContain("/request-password-reset");
    expect(turnstileEndpoints(false)).not.toContain("/request-password-reset");
    const paid = buildApp({ authProfile: "paid" });
    expect((await call(paid, "POST", "/api/auth/request-password-reset", { body: { email: "ada@example.com" }, env: withSecret })).status).toBe(400);
  });

  test("set but Turnstile unreachable: refused (fails closed)", async () => {
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === siteverify) throw new TypeError("network down");
      return original(input, init);
    });
    const res = await sendCode(buildApp(), "ada@example.com", { env: withSecret, headers: { "x-captcha-response": "token" } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await outboxFor(buildApp(), "ada@example.com")).toHaveLength(0);
  });
});

describe("existing password users on the free profile (story 6.17 migration)", () => {
  async function passwordUser(emailVerified: boolean) {
    const paid = buildApp({ authProfile: "paid" });
    const up = await call(paid, "POST", "/api/auth/sign-up/email", { body: { email: "ada@example.com", password: "correct-horse-battery", name: "Ada" } });
    expect(up.status).toBe(200);
    const userId = (up.json.user as { id: string }).id;
    if (emailVerified) await db.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?').bind(userId).run();
    // The user's data in the app (another brick's table keyed by the user id).
    await db.prepare("CREATE TABLE app_notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, body TEXT NOT NULL)").run();
    await db.prepare("INSERT INTO app_notes (id, user_id, body) VALUES ('n1', ?, 'kept')").bind(userId).run();
    return userId;
  }

  for (const verified of [false, true]) {
    test(`an existing password user (email ${verified ? "verified" : "never verified"}) signs in by email code to the same account and keeps their data`, async () => {
      const userId = await passwordUser(verified);
      const free = buildApp({ authProfile: "free" });
      // The password no longer works on this app...
      const refused = await call(free, "POST", "/api/auth/sign-in/email", { body: { email: "ada@example.com", password: "correct-horse-battery" } });
      expect(refused.status).toBe(403);
      expect((refused.json.error as { code: string }).code).toBe("PASSWORDS_DISABLED");
      // ...an emailed code does, for the same account (matched by the email the code proves), in any letter case.
      expect((await sendCode(free, "Ada@Example.com")).status).toBe(200);
      const signIn = await signInWithCode(free, "ada@example.com", await latestCode(free, "ada@example.com"));
      expect(signIn.status).toBe(200);
      expect((signIn.json.user as { id: string }).id).toBe(userId);
      expect((await db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())!.n).toBe(1);
      expect((await db.prepare("SELECT body FROM app_notes WHERE user_id = ?").bind(userId).first<{ body: string }>())!.body).toBe("kept");
      const me = await call(free, "GET", "/api/auth/me", { cookie: cookieOf(signIn.headers) });
      expect((me.json.user as { id: string }).id).toBe(userId);
      // The code proved the mailbox: the email is verified now.
      const user = await db.prepare('SELECT "emailVerified" FROM "user" WHERE id = ?').bind(userId).first<{ emailVerified: number }>();
      expect(user!.emailVerified).toBe(1);
      // Better Auth's defence against a pre-registered account: an email never verified loses the password set before
      // it was proven (it could have been someone else's); a verified one keeps it (it works again on the paid profile).
      const credentials = await db
        .prepare('SELECT COUNT(*) AS n FROM "account" WHERE "userId" = ? AND "providerId" = ?')
        .bind(userId, "credential")
        .first<{ n: number }>();
      expect(credentials!.n).toBe(verified ? 1 : 0);
    });
  }
});

describe("GitHub and Google sign-in, mocked providers (story 6.17)", () => {
  const SOCIAL_ENV: TestEnv = {
    ...TEST_ENV,
    GITHUB_CLIENT_ID: "gh-test-client-id",
    GITHUB_CLIENT_SECRET: "gh-test-client-secret",
    GOOGLE_CLIENT_ID: "google-test-client-id",
    GOOGLE_CLIENT_SECRET: "google-test-client-secret",
  };

  async function startSocial(app: App, provider: "github" | "google") {
    const start = await call(app, "POST", "/api/auth/sign-in/social", { body: { provider, callbackURL: `${ORIGIN}/` }, env: SOCIAL_ENV });
    expect(start.status).toBe(200);
    const url = new URL((start.json as { url: string }).url);
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/${provider}`);
    const stateCookie = (start.headers.getSetCookie?.() ?? []).map((l) => l.split(";")[0]!).join("; ");
    return { url, state: url.searchParams.get("state")!, stateCookie };
  }

  function mockGithub(email: string, verified: boolean) {
    const original = globalThis.fetch;
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (url.includes("github.com/login/oauth/access_token")) return json({ access_token: "gho_test", token_type: "bearer", scope: "user:email" });
      if (url.endsWith("api.github.com/user")) return json({ id: 4242, login: "octo", name: "Octo", email, avatar_url: "https://avatars.example/4242" });
      if (url.endsWith("api.github.com/user/emails")) return json([{ email, primary: true, verified }]);
      if (url.startsWith("https://")) throw new Error(`unexpected outbound call: ${url}`);
      return original(input, init);
    });
  }

  const callback = (app: App, provider: string, state: string, cookie: string) =>
    call(app, "GET", `/api/auth/callback/${provider}?code=test-code&state=${encodeURIComponent(state)}`, { cookie, env: SOCIAL_ENV });

  test("configured only with both secrets; the callback is the app's origin", async () => {
    const app = buildApp();
    const google = await startSocial(app, "google");
    expect(google.url.origin).toBe("https://accounts.google.com");
    expect(google.url.searchParams.get("client_id")).toBe("google-test-client-id");
    const missing = await call(app, "POST", "/api/auth/sign-in/social", { body: { provider: "google", callbackURL: `${ORIGIN}/` } });
    expect(missing.status).toBe(404);
  });

  test("a new GitHub user signs up on the free profile (no password involved)", async () => {
    const app = buildApp();
    const { state, stateCookie } = await startSocial(app, "github");
    mockGithub("octo@example.com", true);
    const res = await callback(app, "github", state, stateCookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
    const user = await db
      .prepare('SELECT id, "emailVerified" FROM "user" WHERE email = ?')
      .bind("octo@example.com")
      .first<{ id: string; emailVerified: number }>();
    expect(user!.emailVerified).toBe(1);
  });

  test("an existing account is joined only when the provider says the email is verified (and the account's own email is verified)", async () => {
    const app = buildApp();
    const { userId } = await signUpByCode(app, "ada@example.com");

    // GitHub says the address is NOT verified: refused, no link, no second user.
    const first = await startSocial(app, "github");
    mockGithub("ada@example.com", false);
    const refused = await callback(app, "github", first.state, first.stateCookie);
    expect(refused.status).toBe(302);
    expect(refused.headers.get("location")).toContain("error=");
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "account" WHERE "providerId" = ?').bind("github").first<{ n: number }>())!.n).toBe(0);
    vi.restoreAllMocks();

    // Verified by GitHub: joined to the same account.
    const second = await startSocial(app, "github");
    mockGithub("ada@example.com", true);
    const linked = await callback(app, "github", second.state, second.stateCookie);
    expect(linked.status).toBe(302);
    expect(linked.headers.get("location")).toBe(`${ORIGIN}/`);
    const account = await db.prepare('SELECT "userId" FROM "account" WHERE "providerId" = ?').bind("github").first<{ userId: string }>();
    expect(account!.userId).toBe(userId);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "user"').first<{ n: number }>())!.n).toBe(1);
  });

  test("a password account whose email was never verified is not joined by a provider sign-in (pre-registration takeover)", async () => {
    const paid = buildApp({ authProfile: "paid" });
    const up = await call(paid, "POST", "/api/auth/sign-up/email", { body: { email: "victim@example.com", password: "attacker-chosen-pass", name: "V" } });
    expect(up.status).toBe(200);
    const { state, stateCookie } = await startSocial(paid, "github");
    mockGithub("victim@example.com", true);
    const res = await callback(paid, "github", state, stateCookie);
    expect(res.headers.get("location")).toContain("error=");
    expect((await db.prepare('SELECT COUNT(*) AS n FROM "account" WHERE "providerId" = ?').bind("github").first<{ n: number }>())!.n).toBe(0);
  });
});
