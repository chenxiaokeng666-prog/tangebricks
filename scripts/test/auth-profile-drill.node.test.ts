import { describe, expect, test } from "vitest";
import { codeInMail, cpuLimitFindings, openWorkerTail, signInByEmailCode } from "../lib/auth-profile-drill.ts";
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

  test("a socket that never opens times out; close is idempotent and deletes the tail once", async () => {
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
    const opening = { addEventListener: (type: string, fn: () => void) => type === "open" && queueMicrotask(fn), close() {} } as unknown as TailSocket;
    const tail = await openWorkerTail({ cloudflareFetch, accountId: "a", token: "t", scriptName: "px-app-preview", connect: () => opening });
    await Promise.all([tail.close(), tail.close()]);
    expect(await tail.close()).toEqual({ deleted: true });
    expect(calls.filter((c) => c.startsWith("DELETE"))).toEqual(["DELETE /client/v4/accounts/a/workers/scripts/px-app-preview/tails/tail-1"]);
  });
});
