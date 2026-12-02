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
  /**
   * Story 6.18: what explains a missing mail: the send's error code (when it was refused), how many outbox reads were made,
   * and every outbox status other than 200 seen while waiting (a 429 or 503 there hides a mail that did arrive).
   */
  diagnostics: { sendCode: string | null; outboxReads: number; outboxRefusals: number[] };
}

/**
 * Signs up (a new email) or in (a known one) by emailed code, as the reference page does: POST send-verification-otp,
 * wait for the code mail in the outbox (the app mails after it answers), then POST sign-in/email-otp. The client's
 * cookie jar gets the session.
 */
export async function signInByEmailCode(p: OutboxAccess & { client: AppClient; email: string; name?: string }): Promise<CodeSignIn> {
  const outboxRefusals: number[] = [];
  let outboxReads = 0;
  const read = async () => {
    const box = await readOutbox(p, p.email);
    outboxReads += 1;
    if (box.status !== 200) outboxRefusals.push(box.status);
    return box;
  };
  // Story 6.18: the mails already there, by body (not a count): a refused read before the send must not hide the new mail.
  const first = await read();
  const known = new Set(first.messages.filter((m) => m.kind === "email-otp").map((m) => m.body ?? ""));
  const send = await p.client.request("POST", "/api/auth/email-otp/send-verification-otp", { email: p.email, type: "sign-in" });
  let fresh: Mail | undefined;
  for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
    fresh = (await read()).messages.find((m) => m.kind === "email-otp" && !known.has(m.body ?? ""));
    if (fresh) break;
  }
  const mailFound = fresh !== undefined;
  const code = mailFound ? codeInMail(fresh!.body ?? "") : "";
  const signIn = await p.client.request("POST", "/api/auth/sign-in/email-otp", { email: p.email, otp: code, ...(p.name ? { name: p.name } : {}) });
  const sendCode = (send.json.code ?? (send.json.error as { code?: unknown } | undefined)?.code) as unknown;
  return {
    sent: send.status,
    mailFound,
    code,
    signIn,
    diagnostics: {
      sendCode: send.status === 200 ? null : typeof sendCode === "string" ? sendCode : null,
      outboxReads,
      outboxRefusals: outboxRefusals.slice(0, 20),
    },
  };
}

/**
 * Story 6.18: the authenticator the passkey drill uses. A real WebAuthn ceremony needs a browser and a person; the drill
 * uses a software authenticator instead (bricks/core-auth/test/support/software-authenticator.ts: an ES256 key made in
 * this process), so the live Worker's verification of the attestation and the signed assertion is the real one.
 */
export interface DrillAuthenticator {
  create(options: never, origin: string): Promise<{ id: string }>;
  get(options: never, origin: string): Promise<{ id: string }>;
}

export interface PasskeyDrillResult {
  registerOptions: number;
  registered: number;
  /** The new passkey belongs to the signed-in user. */
  registeredToUser: boolean;
  signOut: number;
  /** After sign-out the session is gone (GET /api/auth/me answers 401). */
  signedOutMe: number;
  authOptions: number;
  signIn: number;
  /** The passkey sign-in is the same user, and /api/auth/me answers with it. */
  sameUser: boolean;
  me: number;
  /** The same assertion again: its challenge was consumed (400). */
  replay: number;
}

/**
 * Story 6.18: register a passkey from `client`'s signed-in session, sign out, then sign in with the passkey alone, as the
 * reference page does (GET options, the authenticator's answer, POST verify). `userId` is the signed-in user's id.
 * The options and answers are never returned or logged (they hold the app's host); only statuses and booleans are.
 */
export async function passkeyRoundTrip(p: {
  client: AppClient;
  origin: string;
  authenticator: DrillAuthenticator;
  userId: string;
}): Promise<PasskeyDrillResult> {
  const { client, origin, authenticator } = p;
  const regOptions = await client.request("GET", "/api/auth/passkey/generate-register-options");
  let registered = { status: 0, json: {} as Record<string, unknown> };
  if (regOptions.status === 200) {
    const response = await authenticator.create(regOptions.json as never, origin);
    registered = await client.request("POST", "/api/auth/passkey/verify-registration", { response, name: "Drill passkey" });
  }
  const signOut = await client.request("POST", "/api/auth/sign-out", {});
  const signedOutMe = await client.request("GET", "/api/auth/me");
  const authOptions = await client.request("GET", "/api/auth/passkey/generate-authenticate-options");
  let signIn = { status: 0, json: {} as Record<string, unknown> };
  let replay = { status: 0 };
  if (authOptions.status === 200) {
    const assertion = await authenticator.get(authOptions.json as never, origin);
    signIn = await client.request("POST", "/api/auth/passkey/verify-authentication", { response: assertion });
    replay = await client.request("POST", "/api/auth/passkey/verify-authentication", { response: assertion });
  }
  const me = await client.request("GET", "/api/auth/me");
  const signedInId = (signIn.json.user as { id?: unknown } | undefined)?.id;
  const meId = (me.json.user as { id?: unknown } | undefined)?.id;
  return {
    registerOptions: regOptions.status,
    registered: registered.status,
    registeredToUser: registered.json.userId === p.userId,
    signOut: signOut.status,
    signedOutMe: signedOutMe.status,
    authOptions: authOptions.status,
    signIn: signIn.status,
    sameUser: signedInId === p.userId && meId === p.userId,
    me: me.status,
    replay: replay.status,
  };
}

/** Story 6.18: whether a passkey drill result is a pass (each step's expected status). */
export function passkeyDrillPassed(r: PasskeyDrillResult): boolean {
  return (
    r.registerOptions === 200 &&
    r.registered === 200 &&
    r.registeredToUser &&
    r.signOut === 200 &&
    r.signedOutMe === 401 &&
    r.authOptions === 200 &&
    r.signIn === 200 &&
    r.sameUser &&
    r.me === 200 &&
    r.replay === 400
  );
}

/** One event of a Worker's live tail (Cloudflare's trace-v1 format), reduced to what the CPU check reads. */
export interface TailEvent {
  outcome?: string;
  exceptions?: Array<{ name?: string; message?: string; stack?: string }>;
  /** Story 6.18: the Worker's console lines of that request (trace-v1: a level and the logged values). */
  logs?: Array<{ level?: string; message?: unknown }>;
  event?: { request?: { url?: string; method?: string }; response?: { status?: number } };
}

/** Story 6.18: one failed request of the tail, reduced to what explains it, every text scrubbed (see scrubTailText). */
export interface TailFailure {
  method: string;
  path: string;
  outcome: string;
  status: number | null;
  exceptions: Array<{ name: string; message: string; stack: string[] }>;
  errorLogs: string[];
}

/**
 * Story 6.18: a tail text made safe to keep: `redact` first (the run's own secrets), then anything shaped like a sign-in
 * code (6 digits), an email address, or a token or key (24+ characters of [A-Za-z0-9_.-]), and it is cut to 300 characters.
 */
export function scrubTailText(text: string, redact: (t: string) => string = (t) => t): string {
  return redact(text)
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/[A-Za-z0-9_.-]{24,}/g, "[token]")
    .replace(/\b\d{6}\b/g, "[code]")
    .slice(0, 300);
}

/**
 * Story 6.18: the tail's failed requests under `pathPrefix`: an outcome other than "ok", a 5xx answer, or an exception.
 * Each keeps its exceptions (name, message, the first 3 stack lines) and its error log lines, scrubbed; the URL keeps only
 * its path (no query). At most `limit` failures.
 */
export function tailFailures(events: TailEvent[], pathPrefix: string, redact?: (t: string) => string, limit = 5): TailFailure[] {
  const out: TailFailure[] = [];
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
    const status = typeof e.event?.response?.status === "number" ? e.event.response.status : null;
    const outcome = String(e.outcome ?? "");
    const exceptions = e.exceptions ?? [];
    // Story 6.18: an answer that looked fine can still log an error (a mail sent after the answer, in waitUntil, that failed).
    const errorLogged = (e.logs ?? []).some((l) => l.level === "error");
    if (outcome === "ok" && (status === null || status < 500) && exceptions.length === 0 && !errorLogged) continue;
    const text = (v: unknown) => scrubTailText(typeof v === "string" ? v : JSON.stringify(v ?? ""), redact);
    out.push({
      method: String(e.event?.request?.method ?? ""),
      path: scrubTailText(path, redact),
      outcome,
      status,
      exceptions: exceptions.map((x) => ({
        name: text(x.name ?? ""),
        message: text(x.message ?? ""),
        stack: String(x.stack ?? "")
          .split("\n")
          .slice(0, 3)
          .map((line) => text(line.trim())),
      })),
      errorLogs: (e.logs ?? [])
        .filter((l) => l.level === "error" || l.level === "warn")
        .slice(0, 5)
        .map((l) => text(Array.isArray(l.message) ? l.message.map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join(" ") : l.message)),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Story 6.12: what a run keeps of its always-on diagnostic tail: whether it opened (or why not), how many events it saw,
 * and up to 5 failed requests on any path, scrubbed (see tailFailures). Diagnostics only: it decides no verdict.
 */
export interface TailRecord {
  opened: boolean;
  events?: number;
  failures?: TailFailure[];
  error?: string;
}

/** Story 6.12: the record of an open tail (it does not close it): its event count and failed requests under "/", scrubbed. */
export function tailRecord(tail: Pick<WorkerTail, "events">, redact?: (t: string) => string): TailRecord {
  const failures = tailFailures(tail.events, "/", redact);
  return { opened: true, events: tail.events.length, ...(failures.length > 0 ? { failures } : {}) };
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
  const opened = new Promise<void>((resolve, reject) => {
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
  try {
    await opened;
  } catch (error) {
    // The tail exists on Cloudflare but its socket never opened: close the socket and delete the tail before giving up.
    try {
      socket.close();
    } catch {
      // never opened
    }
    await p.cloudflareFetch(new Request(`${base}/${encodeURIComponent(id)}`, { method: "DELETE", headers })).catch(() => undefined);
    throw error;
  }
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
