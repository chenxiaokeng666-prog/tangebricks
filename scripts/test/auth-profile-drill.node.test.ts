import { describe, expect, test } from "vitest";
import {
  codeInMail,
  cpuLimitFindings,
  openWorkerTail,
  passkeyDrillPassed,
  passkeyRoundTrip,
  scrubTailText,
  signInByEmailCode,
  tailFailures,
} from "../lib/auth-profile-drill.ts";
import { SoftwareAuthenticator, fromBase64url } from "../../bricks/core-auth/test/support/software-authenticator.ts";
import type { AppClient, TailSocket } from "../lib/auth-profile-drill.ts";

// Story 6.17: the pieces of the live reference drill for the "free" auth profile, offline.

describe("reading a sign-in code", () => {
  test("the 6-digit code in a mail, or nothing", () => {
    expect(codeInMail("Your sign-in code is 042917\n\nIt works once, for 5 minutes.")).toBe("042917");
    expect(codeInMail("no code here, only 12345 and 1234567")).toBe("");
  });

  test("signInByEmailCode waits for a NEW code mail (not an older one) and signs in with it; the key goes only to the outbox", async () => {
    const outbox: Array<{ kind: string; body: string }> = [{ kind: "email-otp", body: "Your sign-in code is 111111" }];
    const seenKeys: Array<string | null> = [];
    const signIns: unknown[] = [];
    const client: AppClient = {
      jar: new Map(),
      async request(method, path, body) {
        if (path.endsWith("/send-verification-otp")) setTimeout(() => outbox.unshift({ kind: "email-otp", body: "Your sign-in code is 222222" }), 5);
        if (path.endsWith("/sign-in/email-otp")) signIns.push(body);
        return { status: 200, text: "{}", json: {} };
      },
    };
    const result = await signInByEmailCode({
      client,
      email: "ada@example.test",
      origin: "https://app.example.test",
      accessKey: "k".repeat(32),
      keyHeader: "x-poc-key",
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      pollTimeoutMs: 2_000,
      pollIntervalMs: 5,
      workerFetch: async (request) => {
        seenKeys.push(request.headers.get("x-poc-key"));
        return new Response(JSON.stringify({ messages: outbox }), { status: 200 });
      },
    });
    expect(result).toMatchObject({ sent: 200, mailFound: true, code: "222222" });
    expect(signIns).toEqual([{ email: "ada@example.test", otp: "222222" }]);
    expect(seenKeys.every((k) => k === "k".repeat(32))).toBe(true);
  });
});

describe("the tail's verdict", () => {
  const at = (path: string, outcome: string, exceptions: Array<{ name?: string; message?: string }> = []) => ({
    outcome,
    exceptions,
    event: { request: { url: `https://px-app-preview.example.workers.dev${path}`, method: "POST" } },
  });

  test("counts the auth requests; any resource-limit outcome or error 1102 on them is a finding; others are not counted", () => {
    const findings = cpuLimitFindings(
      [
        at("/api/auth/sign-in/email-otp", "ok"),
        at("/api/auth/email-otp/send-verification-otp", "exceededCpu"),
        at("/api/auth/sign-in/email-otp", "exception", [{ name: "Error", message: "Error 1102: Worker exceeded resource limits" }]),
        at("/api/auth/me", "exceededMemory"),
        at("/api/workspaces", "exceededCpu"),
        { outcome: "exceededCpu" },
        { outcome: "ok", event: { request: { url: "not a url" } } },
      ],
      "/api/auth/",
    );
    expect(findings.authEvents).toBe(4);
    expect(findings.exceeded).toEqual([
      { path: "/api/auth/email-otp/send-verification-otp", outcome: "exceededCpu" },
      { path: "/api/auth/sign-in/email-otp", outcome: "exception" },
      { path: "/api/auth/me", outcome: "exceededMemory" },
    ]);
  });
});

describe("opening a tail", () => {
  test("a token without Workers Tail Read is a clear failure, and no socket is opened", async () => {
    let connected = false;
    await expect(
      openWorkerTail({
        cloudflareFetch: async () => new Response(JSON.stringify({ success: false, errors: [{ message: "Authentication error" }] }), { status: 403 }),
        accountId: "0".repeat(32),
        token: "t",
        scriptName: "px-app-preview",
        connect: () => {
          connected = true;
          return {} as TailSocket;
        },
      }),
    ).rejects.toThrow(/could not open a tail of px-app-preview \(HTTP 403: Authentication error\); the token needs Workers Tail Read/);
    expect(connected).toBe(false);
  });

  test("a socket that never opens times out and its tail is deleted; close is idempotent and deletes the tail once", async () => {
    const calls: string[] = [];
    const cloudflareFetch = async (request: Request) => {
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
      return request.method === "POST"
        ? new Response(JSON.stringify({ success: true, result: { id: "tail-1", url: "wss://tail.example/tail-1" } }), { status: 200 })
        : new Response("{}", { status: 200 });
    };
    const silent = { addEventListener() {}, close() {} } as unknown as TailSocket;
    await expect(
      openWorkerTail({ cloudflareFetch, accountId: "a", token: "t", scriptName: "px-app-preview", connect: () => silent, openTimeoutMs: 20 }),
    ).rejects.toThrow(/did not open within 20 ms/);
    // the tail it made on Cloudflare is deleted, not left to expire
    expect(calls.splice(0)).toEqual([
      "POST /client/v4/accounts/a/workers/scripts/px-app-preview/tails",
      "DELETE /client/v4/accounts/a/workers/scripts/px-app-preview/tails/tail-1",
    ]);
    const opening = { addEventListener: (type: string, fn: () => void) => type === "open" && queueMicrotask(fn), close() {} } as unknown as TailSocket;
    const tail = await openWorkerTail({ cloudflareFetch, accountId: "a", token: "t", scriptName: "px-app-preview", connect: () => opening });
    await Promise.all([tail.close(), tail.close()]);
    expect(await tail.close()).toEqual({ deleted: true });
    expect(calls.filter((c) => c.startsWith("DELETE"))).toEqual(["DELETE /client/v4/accounts/a/workers/scripts/px-app-preview/tails/tail-1"]);
  });
});

// Story 6.18: the drill's passkey round trip, offline. The software authenticator is the one the live drill uses; this fake
// app checks what core-auth checks of the ceremony's envelope (the challenge, its single use, the origin, the rpID hash)
// and verifies the ES256 signature with WebCrypto, as SimpleWebAuthn does on the live Worker.
describe("the passkey round trip (story 6.18)", () => {
  const ORIGIN = "https://app.example.test";
  function fakeApp() {
    let session: string | null = "u_1";
    let challenge: string | null = null;
    const keys = new Map<string, Uint8Array>();
    const sha = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data)));
    const client: AppClient = {
      jar: new Map(),
      async request(method, path, body) {
        const reply = (status: number, json: Record<string, unknown> = {}) => ({ status, text: JSON.stringify(json), json });
        const response = (body as { response?: { id: string; response: Record<string, string> } } | undefined)?.response;
        const client = response ? (JSON.parse(Buffer.from(response.response.clientDataJSON!, "base64url").toString()) as Record<string, string>) : {};
        const fresh = () => {
          challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
          return challenge;
        };
        const take = () => {
          const ok = challenge !== null && client.challenge === challenge && client.origin === ORIGIN;
          challenge = null;
          return ok;
        };
        if (path === "/api/auth/passkey/generate-register-options")
          return session ? reply(200, { challenge: fresh(), rp: { id: "app.example.test" }, user: { id: "dXNlcg", name: "ada" } }) : reply(401);
        if (path === "/api/auth/passkey/verify-registration") {
          if (!session || !take()) return reply(400);
          // The public key from the COSE map: the last 77 bytes of authData hold -2 (x) and -3 (y), 32 bytes each.
          const authData = new Uint8Array(Buffer.from(response!.response.attestationObject!, "base64url"));
          const x = authData.slice(authData.length - 67, authData.length - 35);
          const y = authData.slice(authData.length - 32);
          keys.set(response!.id, new Uint8Array([4, ...x, ...y]));
          return reply(200, { userId: session });
        }
        if (path === "/api/auth/sign-out") {
          session = null;
          return reply(200);
        }
        if (path === "/api/auth/me") return session ? reply(200, { user: { id: session } }) : reply(401);
        if (path === "/api/auth/passkey/generate-authenticate-options") return reply(200, { challenge: fresh(), rpId: "app.example.test" });
        if (path === "/api/auth/passkey/verify-authentication") {
          if (!take()) return reply(400);
          const raw = keys.get(response!.id);
          if (!raw) return reply(401);
          const authenticatorData = fromBase64url(response!.response.authenticatorData!);
          const rpHash = await sha(new TextEncoder().encode("app.example.test"));
          if (Buffer.compare(Buffer.from(authenticatorData.slice(0, 32)), Buffer.from(rpHash)) !== 0) return reply(400);
          const key = await crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
          const der = fromBase64url(response!.response.signature!);
          // DER (SEQUENCE of two INTEGERs) back to r || s for WebCrypto.
          const ints: Uint8Array[] = [];
          for (let at = 2; at < der.length;) {
            const len = der[at + 1]!;
            ints.push(der.slice(at + 2, at + 2 + len));
            at += 2 + len;
          }
          const pad = (b: Uint8Array) => {
            const t = b[0] === 0 ? b.slice(1) : b;
            return new Uint8Array([...new Uint8Array(32 - t.length), ...t]);
          };
          const signed = new Uint8Array([...authenticatorData, ...(await sha(fromBase64url(response!.response.clientDataJSON!)))]);
          const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, new Uint8Array([...pad(ints[0]!), ...pad(ints[1]!)]), signed);
          if (!ok) return reply(401);
          session = "u_1";
          return reply(200, { user: { id: "u_1" } });
        }
        return reply(404);
      },
    };
    return client;
  }

  test("register on the session, sign out, sign in with the passkey alone; the replayed assertion is refused", async () => {
    const result = await passkeyRoundTrip({ client: fakeApp(), origin: ORIGIN, authenticator: new SoftwareAuthenticator(), userId: "u_1" });
    expect(result).toEqual({
      registerOptions: 200,
      registered: 200,
      registeredToUser: true,
      signOut: 200,
      signedOutMe: 401,
      authOptions: 200,
      signIn: 200,
      sameUser: true,
      me: 200,
      replay: 400,
    });
    expect(passkeyDrillPassed(result)).toBe(true);
  });

  test("an authenticator on another origin fails the drill (the app refuses the ceremony)", async () => {
    const result = await passkeyRoundTrip({
      client: fakeApp(),
      origin: "https://evil.example.test",
      authenticator: new SoftwareAuthenticator(),
      userId: "u_1",
    });
    expect(result.registered).toBe(400);
    expect(passkeyDrillPassed(result)).toBe(false);
  });

  test("passkeyDrillPassed needs every step: a replay that is accepted fails it", () => {
    const good = {
      registerOptions: 200,
      registered: 200,
      registeredToUser: true,
      signOut: 200,
      signedOutMe: 401,
      authOptions: 200,
      signIn: 200,
      sameUser: true,
      me: 200,
      replay: 400,
    };
    expect(passkeyDrillPassed(good)).toBe(true);
    expect(passkeyDrillPassed({ ...good, replay: 200 })).toBe(false);
    expect(passkeyDrillPassed({ ...good, sameUser: false })).toBe(false);
    expect(passkeyDrillPassed({ ...good, signedOutMe: 200 })).toBe(false);
  });
});

// Story 6.18: a failed auth request in the tail explains itself, with nothing secret kept.
describe("tail failures (story 6.18)", () => {
  test("keeps failed /api/auth/* requests with their exceptions and error logs, scrubbed of codes, tokens, emails and secrets", () => {
    const failures = tailFailures(
      [
        { outcome: "ok", event: { request: { url: "https://a.example/api/auth/methods", method: "GET" }, response: { status: 200 } } },
        { outcome: "ok", event: { request: { url: "https://a.example/api/workspaces", method: "GET" }, response: { status: 500 } } },
        {
          outcome: "exception",
          exceptions: [
            {
              name: "Error",
              message: "D1_ERROR: no such table: passkey (user ada@example.test, otp 123456)",
              stack: "Error: x\n    at a (w.js:1)\n    at b (w.js:2)\n    at c (w.js:3)",
            },
          ],
          logs: [
            { level: "log", message: ["fine"] },
            { level: "error", message: ["token", "abcdefghijklmnopqrstuvwxyz0123456789", "the-run-secret"] },
          ],
          event: { request: { url: "https://a.example/api/auth/sign-in/email-otp?x=1", method: "POST" }, response: { status: 500 } },
        },
      ],
      "/api/auth/",
      (t) => t.split("the-run-secret").join("[secret]"),
    );
    expect(failures).toEqual([
      {
        method: "POST",
        path: "/api/auth/sign-in/email-otp",
        outcome: "exception",
        status: 500,
        exceptions: [
          { name: "Error", message: "D1_ERROR: no such table: passkey (user [email], otp [code])", stack: ["Error: x", "at a (w.js:1)", "at b (w.js:2)"] },
        ],
        errorLogs: ["token [token] [secret]"],
      },
    ]);
    expect(scrubTailText("x".repeat(400)).length).toBeLessThanOrEqual(300);
  });
});

// Story 6.18: a missing code mail explains itself, and a refused outbox read before the send cannot hide the new mail.
describe("code mail diagnostics (story 6.18)", () => {
  test("refused outbox reads are counted; the new mail is told apart by its body, not by a count", async () => {
    const outbox: Array<{ kind: string; body: string }> = [{ kind: "email-otp", body: "Your sign-in code is 111111" }];
    let reads = 0;
    const client: AppClient = {
      jar: new Map(),
      async request(_method, path) {
        if (path.endsWith("/send-verification-otp")) outbox.unshift({ kind: "email-otp", body: "Your sign-in code is 222222" });
        return { status: 200, text: "{}", json: {} };
      },
    };
    const result = await signInByEmailCode({
      client,
      email: "ada@example.test",
      origin: "https://app.example.test",
      accessKey: "k".repeat(32),
      keyHeader: "x-poc-key",
      sleep: async () => undefined,
      pollTimeoutMs: 1_000,
      pollIntervalMs: 1,
      workerFetch: async () => {
        reads += 1;
        // The first read (before the send) and the next one are refused.
        if (reads <= 2) return new Response(JSON.stringify({ code: "RATE_LIMITED" }), { status: 429 });
        return new Response(JSON.stringify({ messages: outbox }), { status: 200 });
      },
    });
    expect(result).toMatchObject({ sent: 200, mailFound: true, code: "222222", diagnostics: { sendCode: null, outboxReads: 3, outboxRefusals: [429, 429] } });
  });

  test("a refused send names its code; no mail means no code and the refusals are kept", async () => {
    const client: AppClient = {
      jar: new Map(),
      async request(_method, path) {
        if (path.endsWith("/send-verification-otp")) return { status: 429, text: "{}", json: { code: "RATE_LIMITED" } };
        return { status: 400, text: "{}", json: {} };
      },
    };
    let now = 0;
    const realNow = Date.now;
    Date.now = () => (now += 600);
    try {
      const result = await signInByEmailCode({
        client,
        email: "ada@example.test",
        origin: "https://app.example.test",
        accessKey: "k".repeat(32),
        keyHeader: "x-poc-key",
        sleep: async () => undefined,
        pollTimeoutMs: 2_000,
        pollIntervalMs: 1,
        workerFetch: async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }),
      });
      expect(result.mailFound).toBe(false);
      expect(result.diagnostics.sendCode).toBe("RATE_LIMITED");
      expect(result.diagnostics.outboxRefusals.every((s) => s === 503)).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });
});
