// Story 6.17: the pieces of the live reference drill that the "free" auth profile needs.
//
// - Sign-up and sign-in by emailed code: the code is read from the app's outbox WITH the deployment's access key (as the
//   story 3.3 reset drill reads its links); the browser-like client never sends the key.
// - --auth-profile-check: a live tail of the run's own preview Worker (Cloudflare's tail API, read-only), opened before the
//   auth traffic and the page-change redeploy, whose events are checked for CPU-limit failures (outcome "exceededCpu",
//   or error 1102 "Worker exceeded resource limits") on the auth routes.
//
// Everything here is injected (fetch, the WebSocket, sleep), so the offline tests drive it with fakes.

/** A JSON client of the deployed app (the reference drill's cookie client). */
export interface AppClient {
  jar: Map<string, string>;
  request(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; text: string; json: Record<string, unknown>; contentType?: string; headers?: Headers }>;
}

/** The 6-digit code in a sign-in code mail, or "" when there is none. */
export function codeInMail(body: string): string {
  return /\b(\d{6})\b/.exec(body)?.[1] ?? "";
}

export interface OutboxAccess {
  workerFetch: (request: Request) => Promise<Response>;
  origin: string;
  /** The deployment's access key; only this outbox read sends it. */
  accessKey: string;
  keyHeader: string;
  sleep: (ms: number) => Promise<void>;
  pollTimeoutMs: number;
  pollIntervalMs: number;
}

type Mail = { kind?: string; body?: string };

/** The app's outbox mails to one address (newest first, as the outbox route lists them). */
export async function readOutbox(p: OutboxAccess, email: string): Promise<{ status: number; messages: Mail[] }> {
  const res = await p.workerFetch(
    new Request(`${p.origin}/api/message-outbox?recipient=${encodeURIComponent(email)}`, { headers: { [p.keyHeader]: p.accessKey }, redirect: "manual" }),
  );
  const text = await res.text();
  let messages: Mail[] = [];
  try {
    messages = ((JSON.parse(text) as { messages?: Mail[] }).messages ?? []).filter((m) => m && typeof m === "object");
  } catch {
    messages = [];
  }
  return { status: res.status, messages };
}

export interface CodeSignIn {
  /** The send's status (200 for a known and an unknown email alike). */
  sent: number;
  /** Whether a new code mail arrived in the outbox within the timeout. */
  mailFound: boolean;
  code: string;
  signIn: Awaited<ReturnType<AppClient["request"]>>;
}

/**
 * Signs up (a new email) or in (a known one) by emailed code, as the reference page does: POST send-verification-otp,
 * wait for the code mail in the outbox (the app mails after it answers), then POST sign-in/email-otp. The client's
 * cookie jar gets the session.
 */
export async function signInByEmailCode(p: OutboxAccess & { client: AppClient; email: string; name?: string }): Promise<CodeSignIn> {
  const before = (await readOutbox(p, p.email)).messages.filter((m) => m.kind === "email-otp").length;
  const send = await p.client.request("POST", "/api/auth/email-otp/send-verification-otp", { email: p.email, type: "sign-in" });
  let mails: Mail[] = [];
  for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    mails = (await readOutbox(p, p.email)).messages.filter((m) => m.kind === "email-otp");
    if (mails.length > before) break;
  }
  const mailFound = mails.length > before;
  const code = mailFound ? codeInMail(mails[0]?.body ?? "") : "";
  const signIn = await p.client.request("POST", "/api/auth/sign-in/email-otp", { email: p.email, otp: code, ...(p.name ? { name: p.name } : {}) });
  return { sent: send.status, mailFound, code, signIn };
}

/** One event of a Worker's live tail (Cloudflare's trace-v1 format), reduced to what the CPU check reads. */
export interface TailEvent {
  outcome?: string;
  exceptions?: Array<{ name?: string; message?: string }>;
  event?: { request?: { url?: string; method?: string } };
}

/** The outcomes Cloudflare records when a Worker is stopped for its resource limits. */
const LIMIT_OUTCOMES = new Set(["exceededCpu", "exceededMemory", "exceededResources"]);

/**
 * The tail's findings for requests under `pathPrefix` (for example "/api/auth/"): every event whose outcome is a resource
 * limit, or whose exception is error 1102 ("Worker exceeded resource limits"). Events with no request (a scheduled run, a
 * Workflow step) are not counted against the auth routes.
 */
export function cpuLimitFindings(events: TailEvent[], pathPrefix: string): { authEvents: number; exceeded: Array<{ path: string; outcome: string }> } {
  let authEvents = 0;
  const exceeded: Array<{ path: string; outcome: string }> = [];
  for (const e of events) {
    const url = e.event?.request?.url;
    if (typeof url !== "string") continue;
    let path = "";
    try {
      path = new URL(url).pathname;
    } catch {
      continue;
    }
    if (!path.startsWith(pathPrefix)) continue;
    authEvents += 1;
    const outcome = String(e.outcome ?? "");
    const limitError = (e.exceptions ?? []).some((x) => /\b1102\b|exceeded resource limits|exceeded cpu/i.test(`${x.name ?? ""} ${x.message ?? ""}`));
    if (LIMIT_OUTCOMES.has(outcome) || limitError) exceeded.push({ path, outcome: outcome || "exception 1102" });
  }
  return { authEvents, exceeded };
}

/** The part of a WebSocket the tail uses (the global WebSocket in Node 24, or a fake). */
export interface TailSocket {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  close(): void;
}

export interface WorkerTail {
  events: TailEvent[];
  /** Stops the tail: closes the socket and deletes the tail on Cloudflare. Never throws. */
  close(): Promise<{ deleted: boolean }>;
}

/**
 * Opens a live tail of one Worker this run owns: POST /accounts/{id}/workers/scripts/{name}/tails (the write guard
 * allows it only for this run's own Worker), then a WebSocket to the tail's address with the trace-v1 protocol. Resolves
 * once the socket is open, so the requests that follow are captured.
 */
export async function openWorkerTail(p: {
  cloudflareFetch: (request: Request) => Promise<Response>;
  accountId: string;
  token: string;
  scriptName: string;
  connect: (url: string) => TailSocket;
  openTimeoutMs?: number;
}): Promise<WorkerTail> {
  const base = `https://api.cloudflare.com/client/v4/accounts/${p.accountId}/workers/scripts/${encodeURIComponent(p.scriptName)}/tails`;
  const headers = { authorization: `Bearer ${p.token}`, "content-type": "application/json" };
  const created = await p.cloudflareFetch(new Request(base, { method: "POST", headers, body: "{}" }));
  const body = (await created.json().catch(() => ({}))) as {
    success?: boolean;
    result?: { id?: unknown; url?: unknown };
    errors?: Array<{ message?: string }>;
  };
  const id = typeof body.result?.id === "string" ? body.result.id : "";
  const url = typeof body.result?.url === "string" ? body.result.url : "";
  if (!created.ok || !id || !url.startsWith("wss://")) {
    throw new Error(
      `could not open a tail of ${p.scriptName} (HTTP ${created.status}${body.errors?.[0]?.message ? `: ${body.errors[0].message}` : ""}); the token needs Workers Tail Read`,
    );
  }
  const events: TailEvent[] = [];
  const socket = p.connect(url);
  const decoder = new TextDecoder();
  socket.addEventListener("message", (event: { data: unknown }) => {
    const data = event.data;
    const text =
      typeof data === "string" ? data : data instanceof ArrayBuffer ? decoder.decode(data) : ArrayBuffer.isView(data) ? decoder.decode(data as Uint8Array) : "";
    try {
      const parsed = JSON.parse(text) as TailEvent;
      if (parsed && typeof parsed === "object") events.push(parsed);
    } catch {
      // not an event (a keep-alive or a Blob we cannot read synchronously): skipped
    }
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`the tail of ${p.scriptName} did not open within ${p.openTimeoutMs ?? 15_000} ms`)),
      p.openTimeoutMs ?? 15_000,
    );
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`the tail of ${p.scriptName} could not connect`));
    });
  });
  const closeOnce = async (): Promise<{ deleted: boolean }> => {
    try {
      socket.close();
    } catch {
      // already closed
    }
    try {
      const res = await p.cloudflareFetch(new Request(`${base}/${encodeURIComponent(id)}`, { method: "DELETE", headers }));
      return { deleted: res.ok };
    } catch {
      return { deleted: false };
    }
  };
  let closing: Promise<{ deleted: boolean }> | null = null;
  return {
    events,
    // Idempotent: a second close returns the first one's outcome and sends nothing.
    close: () => (closing ??= closeOnce()),
  };
}

/** The default socket: Node's WebSocket, speaking Cloudflare's tail protocol. */
export function nodeTailSocket(url: string): TailSocket {
  const socket = new WebSocket(url, "trace-v1");
  socket.binaryType = "arraybuffer";
  return socket as unknown as TailSocket;
}
