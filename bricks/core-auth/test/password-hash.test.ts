import { env } from "cloudflare:workers";
import { hashPassword as betterAuthDefaultHash } from "better-auth/crypto";
import { Hono } from "hono";
import type { ExecutionContext } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyMigration } from "@tangebricks/sdk";
import type { D1Like } from "@tangebricks/sdk";
import authMigrationSql from "../migrations/0001_core_auth.sql?raw";
import { createAuthRoutes, sessionMiddleware } from "../src/index.ts";
import type { AuthEnv } from "../src/index.ts";
import {
  CURRENT_SCRYPT,
  SCRYPT_LIMITS,
  constantTimeEqual,
  hashPassword,
  parsePasswordHash,
  scryptParamsWithinLimits,
  scryptWorkMeter,
  verifyPasswordHash,
} from "../src/password.ts";

// Story 6.10: versioned password hashes, legacy hashes still verify, and a sign-in rehashes them (after the answer where
// the Worker has waitUntil). Every failed verification costs the same scrypt work.

const db = env.DB as unknown as D1Like;
const TEST_ENV: AuthEnv = { DB: db, BETTER_AUTH_SECRET: "test-better-auth-secret-key-0123456789abcdef" };
const PASSWORD = "correct-horse-battery-staple";
const CURRENT_PREFIX = `v2$scrypt$ln=${CURRENT_SCRYPT.ln},r=${CURRENT_SCRYPT.r},p=${CURRENT_SCRYPT.p}$`;
const CURRENT_WORK = 2 ** CURRENT_SCRYPT.ln * CURRENT_SCRYPT.r * CURRENT_SCRYPT.p;
/** The scrypt work (N * r * p) `run` spends. */
async function workOf(run: () => Promise<unknown>): Promise<number> {
  const before = scryptWorkMeter.total;
  await run();
  return scryptWorkMeter.total - before;
}
const V2_SHAPE = /^v2\$scrypt\$ln=\d+,r=\d+,p=\d+\$[0-9a-f]{32}\$[0-9a-f]{64}$/;

function buildApp() {
  const app = new Hono<{ Bindings: AuthEnv }>();
  app.use("/api/*", sessionMiddleware);
  app.route("/api", createAuthRoutes({ sessionDuration: 86400, authProfile: "paid" }));
  return app;
}

async function call(path: string, body: unknown, options: { env?: AuthEnv; token?: string; ctx?: ExecutionContext } = {}): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json", origin: "https://example.test" });
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  return buildApp().fetch(
    new Request(`https://example.test${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
    options.env ?? TEST_ENV,
    options.ctx,
  );
}

async function signUp(email: string, password = PASSWORD): Promise<string> {
  const res = await call("/api/auth/signup", { email, password, displayName: "User" });
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

async function storedHash(email: string): Promise<string> {
  const row = await db
    .prepare('SELECT a."password" AS password FROM "account" a JOIN "user" u ON u.id = a."userId" WHERE u.email = ? AND a."providerId" = \'credential\'')
    .bind(email)
    .first<{ password: string }>();
  return row!.password;
}

async function setStoredHash(email: string, hash: string): Promise<void> {
  await db
    .prepare('UPDATE "account" SET "password" = ? WHERE "providerId" = \'credential\' AND "userId" = (SELECT id FROM "user" WHERE email = ?)')
    .bind(hash, email)
    .run();
}

const login = (email: string, password: string, options: { env?: AuthEnv } = {}) => call("/api/auth/login", { email, password }, options);

beforeEach(async () => {
  for (const table of ["session", "account", "verification", "user"]) await db.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  await applyMigration(db, authMigrationSql);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the hash format (unit)", () => {
  test("a new hash is v2 with the current parameters, a fresh salt each time, and verifies (no rehash needed)", async () => {
    const a = await hashPassword(PASSWORD);
    const b = await hashPassword(PASSWORD);
    expect(a.startsWith(CURRENT_PREFIX)).toBe(true);
    expect(a).toMatch(V2_SHAPE);
    expect(a).not.toBe(b);
    expect(await verifyPasswordHash(a, PASSWORD)).toEqual({ ok: true, needsRehash: false });
    expect(await verifyPasswordHash(a, "wrong-password-123")).toEqual({ ok: false, needsRehash: false });
  });

  test("the current parameters are one of OWASP's scrypt minimums and within the parser's limits", () => {
    // OWASP Password Storage Cheat Sheet (scrypt): N=2^17,r=8,p=1 / 2^16,8,2 / 2^15,8,3 / 2^14,8,5 / 2^13,8,10.
    const owaspMinimums = [
      { ln: 17, r: 8, p: 1 },
      { ln: 16, r: 8, p: 2 },
      { ln: 15, r: 8, p: 3 },
      { ln: 14, r: 8, p: 5 },
      { ln: 13, r: 8, p: 10 },
    ];
    const atLeastOne = owaspMinimums.some((min) => CURRENT_SCRYPT.ln >= min.ln && CURRENT_SCRYPT.r >= min.r && CURRENT_SCRYPT.p >= min.p);
    expect(atLeastOne).toBe(true);
    expect(scryptParamsWithinLimits(CURRENT_SCRYPT)).toBe(true);
  });

  test("a legacy hash made by Better Auth's own default verifies, and says it needs a rehash", async () => {
    const legacy = await betterAuthDefaultHash(PASSWORD);
    expect(legacy).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(await verifyPasswordHash(legacy, PASSWORD)).toEqual({ ok: true, needsRehash: true });
    expect(await verifyPasswordHash(legacy, "wrong-password-123")).toEqual({ ok: false, needsRehash: false });
  });

  test("a v2 hash with older (in-limit) parameters verifies and says it needs a rehash", async () => {
    // Built with the same scrypt the module uses, at parameters other than the current ones.
    const older = await hashWith({ ln: 12, r: 8, p: 1 });
    expect(await verifyPasswordHash(older, PASSWORD)).toEqual({ ok: true, needsRehash: true });
  });

  test("passwords are NFKC-normalised, as Better Auth's default does (a legacy hash of a composed form still verifies)", async () => {
    const legacy = await betterAuthDefaultHash("café-password");
    expect((await verifyPasswordHash(legacy, "café-password")).ok).toBe(true);
    const current = await hashPassword("café-password");
    expect((await verifyPasswordHash(current, "café-password")).ok).toBe(true);
  });
});

/** A v2 hash of PASSWORD at the given parameters (node:crypto's scrypt, as the module uses). */
async function hashWith(params: { ln: number; r: number; p: number }): Promise<string> {
  const { scrypt } = await import("node:crypto");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const n = 2 ** params.ln;
  const key = await new Promise<Buffer>((resolve, reject) =>
    scrypt(PASSWORD, salt, 32, { N: n, r: params.r, p: params.p, maxmem: 2 * 128 * n * params.r }, (error, derived) =>
      error ? reject(error) : resolve(derived),
    ),
  );
  const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `v2$scrypt$ln=${params.ln},r=${params.r},p=${params.p}$${hex(salt)}$${hex(key)}`;
}

describe("attacks on the stored hash (unit)", () => {
  test("malformed hashes never verify and never throw", async () => {
    const valid = await hashPassword(PASSWORD);
    const malformed: unknown[] = [
      "",
      "garbage",
      ":",
      "abc:def",
      valid.toUpperCase(),
      `${valid}$`,
      ` ${valid}`,
      `${valid}\n`,
      valid.replace("v2$", "v3$"),
      valid.replace("$scrypt$", "$argon2id$"),
      valid.replace(/ln=\d+/, "ln=013"),
      valid.replace(/ln=\d+/, "ln=-1"),
      valid.replace(/ln=\d+/, "ln=1e1"),
      valid.replace(/,r=\d+/, ""),
      valid.slice(0, -2),
      `${"0".repeat(32)}:${"0".repeat(127)}`,
      `${"g".repeat(32)}:${"0".repeat(128)}`,
      null,
      undefined,
      42,
      { hash: valid },
    ];
    for (const stored of malformed) {
      expect(parsePasswordHash(stored), String(stored)).toBeNull();
      await expect(verifyPasswordHash(stored, PASSWORD)).resolves.toEqual({ ok: false, needsRehash: false });
    }
  });

  test("a tampered parameter within the limits fails verification", async () => {
    const valid = await hashPassword(PASSWORD);
    for (const tampered of [
      valid.replace(/p=\d+/, `p=${CURRENT_SCRYPT.p - 1}`),
      valid.replace(/r=\d+/, `r=${CURRENT_SCRYPT.r - 1}`),
      valid.replace(/ln=\d+/, `ln=${CURRENT_SCRYPT.ln - 1}`),
    ]) {
      expect(parsePasswordHash(tampered)).not.toBeNull();
      expect(await verifyPasswordHash(tampered, PASSWORD)).toEqual({ ok: false, needsRehash: false });
    }
  });

  test("a tampered parameter beyond the limits (a memory or CPU DoS) is refused while parsing, before any scrypt runs", async () => {
    const valid = await hashPassword(PASSWORD);
    const outOfLimits = [
      valid.replace(/ln=\d+/, "ln=24"), // N=2^24: 2 GiB at r=8
      valid.replace(/ln=\d+/, `ln=${SCRYPT_LIMITS.maxLn + 1}`),
      valid.replace(/ln=\d+/, `ln=${SCRYPT_LIMITS.minLn - 1}`),
      valid.replace(/r=\d+/, "r=99"),
      valid.replace(/p=\d+/, "p=99"),
      valid.replace(/ln=\d+/, "ln=16").replace(/r=\d+/, "r=16"), // 128 MiB
      valid
        .replace(/ln=\d+/, "ln=15")
        .replace(/r=\d+/, "r=8")
        .replace(/p=\d+/, "p=16"), // work 2^22
    ];
    for (const tampered of outOfLimits) {
      expect(parsePasswordHash(tampered), tampered.split("$")[2]).toBeNull();
      expect(await verifyPasswordHash(tampered, PASSWORD)).toEqual({ ok: false, needsRehash: false });
    }
    expect(scryptParamsWithinLimits({ ln: 15, r: 8, p: 3 })).toBe(true);
    expect(scryptParamsWithinLimits({ ln: 16, r: 16, p: 1 })).toBe(false);
  });

  test("a tampered key or salt fails verification", async () => {
    const valid = await hashPassword(PASSWORD);
    const flipLast = (s: string) => s.slice(0, -1) + (s.endsWith("0") ? "1" : "0");
    expect((await verifyPasswordHash(flipLast(valid), PASSWORD)).ok).toBe(false);
    const parts = valid.split("$");
    parts[3] = flipLast(parts[3]!);
    expect((await verifyPasswordHash(parts.join("$"), PASSWORD)).ok).toBe(false);
  });

  test("the comparison is constant-time: it reads every byte even when the first one differs", () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([]), new Uint8Array([]))).toBe(true);

    const reads = { a: 0, b: 0 };
    const counting = (bytes: Uint8Array, side: "a" | "b") =>
      new Proxy(bytes, {
        get(target, prop) {
          if (typeof prop === "string" && /^\d+$/.test(prop)) reads[side] += 1;
          return Reflect.get(target, prop);
        },
      });
    const left = new Uint8Array(32).fill(7);
    const right = new Uint8Array(32).fill(7);
    right[0] = 8;
    expect(constantTimeEqual(counting(left, "a"), counting(right, "b"))).toBe(false);
    expect(reads).toEqual({ a: 32, b: 32 });
  });
});

describe("through core-auth's endpoints (workerd + D1)", () => {
  test("sign-up stores the current format, and that password signs in without a rehash", async () => {
    await signUp("ada@example.com");
    const stored = await storedHash("ada@example.com");
    expect(stored.startsWith(CURRENT_PREFIX)).toBe(true);
    expect((await login("ada@example.com", PASSWORD)).status).toBe(200);
    expect(await storedHash("ada@example.com")).toBe(stored);
    expect((await login("ada@example.com", "wrong-password-123")).status).toBe(401);
  });

  test("a legacy hash signs in, is rehashed to the current format (no waitUntil: before the answer), and keeps signing in", async () => {
    await signUp("ada@example.com");
    const legacy = await betterAuthDefaultHash(PASSWORD);
    await setStoredHash("ada@example.com", legacy);

    // A wrong password changes nothing.
    expect((await login("ada@example.com", "wrong-password-123")).status).toBe(401);
    expect(await storedHash("ada@example.com")).toBe(legacy);

    expect((await login("ada@example.com", PASSWORD)).status).toBe(200);
    const rehashed = await storedHash("ada@example.com");
    expect(rehashed.startsWith(CURRENT_PREFIX)).toBe(true);

    expect((await login("ada@example.com", PASSWORD)).status).toBe(200);
    expect(await storedHash("ada@example.com")).toBe(rehashed);
    expect((await login("ada@example.com", "wrong-password-123")).status).toBe(401);
  });

  test("Better Auth's own sign-in endpoint rehashes too, and so does an older v2 hash", async () => {
    await signUp("ada@example.com");
    await setStoredHash("ada@example.com", await hashWith({ ln: 12, r: 8, p: 1 }));
    expect((await call("/api/auth/sign-in/email", { email: "ada@example.com", password: PASSWORD })).status).toBe(200);
    expect((await storedHash("ada@example.com")).startsWith(CURRENT_PREFIX)).toBe(true);
  });

  test("a rehash that fails never fails the sign-in (the legacy hash stays and still works); the log carries no secret", async () => {
    await signUp("ada@example.com");
    const legacy = await betterAuthDefaultHash(PASSWORD);
    await setStoredHash("ada@example.com", legacy);
    const failingDb = new Proxy(db, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.startsWith('UPDATE "account" SET "password"')) throw new Error("D1 write failed");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    }

    expect((await login("ada@example.com", PASSWORD, { env: { ...TEST_ENV, DB: failingDb } })).status).toBe(200);
    expect(await storedHash("ada@example.com")).toBe(legacy);
    expect(logged.some((line) => line.includes("REHASH_FAILED"))).toBe(true);
    for (const line of logged) {
      expect(line).not.toContain(PASSWORD);
      expect(line).not.toContain(legacy);
      expect(line).not.toContain(legacy.split(":")[1]!);
    }
  });

  test("a malformed stored hash is a 401, never a 500 (Better Auth's default would throw)", async () => {
    await signUp("ada@example.com");
    for (const bad of ["garbage", "v2$scrypt$ln=30,r=8,p=1$00$00", ""]) {
      await setStoredHash("ada@example.com", bad);
      expect((await login("ada@example.com", PASSWORD)).status).toBe(401);
      expect((await call("/api/auth/sign-in/email", { email: "ada@example.com", password: PASSWORD })).status).toBe(401);
      expect(await storedHash("ada@example.com")).toBe(bad);
    }
  });

  test("changing the password (Better Auth's change-password) verifies a legacy hash and stores the current format", async () => {
    const token = await signUp("ada@example.com");
    await setStoredHash("ada@example.com", await betterAuthDefaultHash(PASSWORD));
    const res = await call("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "another-long-password" }, { token });
    expect(res.status).toBe(200);
    expect((await storedHash("ada@example.com")).startsWith(CURRENT_PREFIX)).toBe(true);
    expect((await login("ada@example.com", "another-long-password")).status).toBe(200);
    expect((await login("ada@example.com", PASSWORD)).status).toBe(401);
  });

  test("with an execution context, the rehash is handed to waitUntil and lands after it settles", async () => {
    await signUp("ada@example.com");
    const legacy = await betterAuthDefaultHash(PASSWORD);
    await setStoredHash("ada@example.com", legacy);
    for (const path of ["/api/auth/login", "/api/auth/sign-in/email"]) {
      await setStoredHash("ada@example.com", legacy);
      const tasks: Promise<unknown>[] = [];
      const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task), passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
      expect((await call(path, { email: "ada@example.com", password: PASSWORD }, { ctx })).status).toBe(200);
      expect(tasks).toHaveLength(1);
      await Promise.all(tasks);
      expect((await storedHash("ada@example.com")).startsWith(CURRENT_PREFIX)).toBe(true);
    }
  });

  test("the rehash is scoped to the user who signed in, and sets updatedAt", async () => {
    await signUp("ada@example.com");
    await signUp("bob@example.com");
    // The same legacy string on two accounts (never happens with random salts; it shows the update is scoped by user).
    const legacy = await betterAuthDefaultHash(PASSWORD);
    await setStoredHash("ada@example.com", legacy);
    await setStoredHash("bob@example.com", legacy);
    await db.prepare('UPDATE "account" SET "updatedAt" = ?').bind("2020-01-01T00:00:00.000Z").run();
    expect((await login("ada@example.com", PASSWORD)).status).toBe(200);
    expect((await storedHash("ada@example.com")).startsWith(CURRENT_PREFIX)).toBe(true);
    expect(await storedHash("bob@example.com")).toBe(legacy);
    const rows = await db
      .prepare('SELECT u.email AS email, a."updatedAt" AS updatedAt FROM "account" a JOIN "user" u ON u.id = a."userId" ORDER BY u.email')
      .all<{ email: string; updatedAt: string }>();
    expect(rows.results[0]!.updatedAt).not.toBe("2020-01-01T00:00:00.000Z");
    expect(Date.parse(rows.results[0]!.updatedAt)).toBeGreaterThan(Date.parse("2026-01-01"));
    expect(rows.results[1]!.updatedAt).toBe("2020-01-01T00:00:00.000Z");
  });

  test("verifying the password outside a sign-in (Better Auth's /verify-password) does not rehash", async () => {
    const token = await signUp("ada@example.com");
    const legacy = await betterAuthDefaultHash(PASSWORD);
    await setStoredHash("ada@example.com", legacy);
    const res = await call("/api/auth/verify-password", { password: PASSWORD }, { token });
    expect(res.status).toBe(200);
    expect(await storedHash("ada@example.com")).toBe(legacy);
  });
});

describe("every failed verification costs the same scrypt work (timing equalisation)", () => {
  test("unit: a malformed, legacy, current or older-v2 hash all fail at exactly one current hash's work", async () => {
    const legacy = await betterAuthDefaultHash(PASSWORD);
    const current = await hashPassword(PASSWORD);
    const older = await hashWith({ ln: 12, r: 8, p: 1 });
    const wrong = "wrong-password-123";
    expect(await workOf(() => hashPassword(wrong))).toBe(CURRENT_WORK);
    for (const stored of ["garbage", "", current.replace(/ln=\d+/, "ln=30"), legacy, current, older]) {
      expect(await workOf(() => verifyPasswordHash(stored, wrong)), stored.slice(0, 24)).toBe(CURRENT_WORK);
    }
  });

  test("through sign-in: an unknown email, a wrong password on a legacy, current or malformed hash cost the same work", async () => {
    await signUp("legacy@example.com");
    await signUp("current@example.com");
    await signUp("broken@example.com");
    await setStoredHash("legacy@example.com", await betterAuthDefaultHash(PASSWORD));
    await setStoredHash("broken@example.com", "garbage");
    const works: Record<string, number> = {};
    for (const email of ["nobody@example.com", "legacy@example.com", "current@example.com", "broken@example.com"]) {
      works[email] = await workOf(async () => expect((await login(email, "wrong-password-123")).status).toBe(401));
    }
    expect(works).toEqual({
      "nobody@example.com": CURRENT_WORK,
      "legacy@example.com": CURRENT_WORK,
      "current@example.com": CURRENT_WORK,
      "broken@example.com": CURRENT_WORK,
    });
  });
});
