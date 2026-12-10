import { StudioApiError, studioFetch } from "../api.ts";

// Story 12.6 (architecture AD-8; EXPERIENCE.md Notifications phase 2): web push for this device, the browser side of
// story 12.2's API.
//
//   turnOnPush       asks the browser for permission (only ever from the control's button), registers /sw.js, reads
//                    the public key (GET /api/push/public-key), subscribes and sends the subscription to the org
//                    (POST /api/orgs/:orgId/push/subscriptions). A subscription made with another key is renewed.
//   refreshPush      on load, never prompting: re-sends this device's subscription (keeps it from going stale), renews
//                    it when the key id changed or the browser rotated it, and picks up a new sw.js.
//   turnOffPush      removes this device from the org (DELETE by endpoint). When no org is left on this device, the
//                    browser subscription is dropped and the service worker unregistered.
//   readPushState    the honest state for the control: unsupported, push not set up on this Studio, blocked, on or off.
//
// What this browser has turned on is remembered in localStorage (the key id and, per org, the device id the server
// gave), so the control can mark "This device" and a key change is noticed. Nothing is registered or asked on load.

const STORAGE_KEY = "studio.push.v1";
const SW_URL = "/sw.js";
const SW_SCOPE = "/";

/** What a browser offers for push; tests pass a stub. */
export interface PushEnvironment {
  serviceWorker: Pick<ServiceWorkerContainer, "register" | "getRegistration"> | null;
  notifications: { readonly permission: NotificationPermission; requestPermission(): Promise<NotificationPermission> } | null;
  /** The browser has the Push API (PushManager). iOS has it only in a web app added to the home screen. */
  pushSupported: boolean;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  userAgent: string;
}

function browserPushEnvironment(): PushEnvironment {
  const nav = typeof navigator === "undefined" ? null : navigator;
  const NotificationApi = typeof Notification === "undefined" ? null : Notification;
  let storage: PushEnvironment["storage"] = null;
  try {
    storage = typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    storage = null;
  }
  return {
    serviceWorker: nav && "serviceWorker" in nav ? nav.serviceWorker : null,
    notifications: NotificationApi
      ? {
          get permission() {
            return NotificationApi.permission;
          },
          requestPermission: () => NotificationApi.requestPermission(),
        }
      : null,
    pushSupported: typeof PushManager !== "undefined",
    storage,
    userAgent: nav?.userAgent ?? "",
  };
}

/** A failure the control words with copy (AD-10): the code is in copy/errors.ts. */
class PushError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PushError";
    this.code = code;
  }
}

/** A device of the signed-in person in an org, as GET /api/orgs/:orgId/push/subscriptions lists it. */
export interface PushDevice {
  id: string;
  deviceLabel: string | null;
  pushService: string;
  keyId: string;
  createdAt: string;
  lastSeenAt: string;
  lastSuccessAt: string | null;
  expiresAt: string | null;
}

export type PushState = { kind: "unsupported" } | { kind: "not-configured" } | { kind: "blocked" } | { kind: "off" } | { kind: "on"; deviceId: string };

interface PushRecord {
  keyId: string;
  /** orgId to the id of this device's row there. */
  orgs: Record<string, string>;
}

function readRecord(env: PushEnvironment): PushRecord | null {
  try {
    const raw = env.storage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PushRecord>;
    if (typeof parsed.keyId !== "string" || !parsed.orgs || typeof parsed.orgs !== "object") return null;
    const orgs: Record<string, string> = {};
    for (const [org, id] of Object.entries(parsed.orgs)) if (typeof id === "string") orgs[org] = id;
    return { keyId: parsed.keyId, orgs };
  } catch {
    return null;
  }
}

function writeRecord(env: PushEnvironment, record: PushRecord | null): void {
  try {
    if (!record || Object.keys(record.orgs).length === 0) env.storage?.removeItem(STORAGE_KEY);
    else env.storage?.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage full or blocked: the server still holds the device; the control then shows it as another device.
  }
}

const OFFER_DECLINED_KEY = "studio.push.offer-declined";

/** The person said Not now to the Inbox pop-up's push offer in this browser. */
export function readPushOfferDeclined(env: PushEnvironment = browserPushEnvironment()): boolean {
  try {
    return env.storage?.getItem(OFFER_DECLINED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writePushOfferDeclined(env: PushEnvironment = browserPushEnvironment()): void {
  try {
    env.storage?.setItem(OFFER_DECLINED_KEY, "1");
  } catch {
    // Not remembered: the offer may show again after a reload.
  }
}

/** This device's id in `orgId`, if push was turned on here for it. */
export function thisDeviceId(orgId: string, env: PushEnvironment = browserPushEnvironment()): string | null {
  return readRecord(env)?.orgs[orgId] ?? null;
}

/** Whether this browser can get web push at all (service worker, notifications and the Push API). */
export function pushSupported(env: PushEnvironment = browserPushEnvironment()): boolean {
  return isSupported(env);
}

function isSupported(env: PushEnvironment): boolean {
  return Boolean(env.serviceWorker && env.notifications && env.pushSupported);
}

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) throw new StudioApiError(res.status, data?.error?.code ?? "REQUEST_FAILED", data?.error?.message ?? `${fallback} (${res.status})`);
  return data as T;
}

const subscriptionsPath = (orgId: string) => `/api/orgs/${encodeURIComponent(orgId)}/push/subscriptions`;

/** GET /api/push/public-key; null when push is not set up on this Studio (503 PUSH_NOT_CONFIGURED). */
export async function fetchPushPublicKey(): Promise<{ publicKey: string; keyId: string } | null> {
  const res = await studioFetch("/api/push/public-key", { credentials: "include" });
  if (res.status === 503) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { error?: { code?: string } } | null;
    if (body?.error?.code === "PUSH_NOT_CONFIGURED") return null;
  }
  return readJson<{ publicKey: string; keyId: string }>(res, "Failed to read the push key");
}

export async function fetchPushDevices(orgId: string): Promise<PushDevice[]> {
  const res = await studioFetch(subscriptionsPath(orgId), { credentials: "include" });
  return (await readJson<{ devices?: PushDevice[] }>(res, "Failed to load your devices")).devices ?? [];
}

async function sendSubscription(orgId: string, subscription: PushSubscription, label: string): Promise<PushDevice> {
  const json = subscription.toJSON();
  const res = await studioFetch(subscriptionsPath(orgId), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      endpoint: json.endpoint ?? subscription.endpoint,
      keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
      expirationTime: typeof json.expirationTime === "number" ? json.expirationTime : null,
      deviceLabel: label,
    }),
  });
  return (await readJson<{ device: PushDevice }>(res, "Failed to turn on push")).device;
}

async function deleteDevice(orgId: string, target: { id: string } | { endpoint: string }): Promise<void> {
  const byId = "id" in target;
  const res = await studioFetch(byId ? `${subscriptionsPath(orgId)}/${encodeURIComponent(target.id)}` : subscriptionsPath(orgId), {
    method: "DELETE",
    credentials: "include",
    ...(byId ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: target.endpoint }) }),
  });
  // Already gone (removed on another device, or pruned) is what was asked for.
  if (res.status === 404) return;
  await readJson<{ ok: true }>(res, "Failed to remove the device");
}

/** A short name for this device from its user agent ("Chrome on Android"); the person sees it in the list. */
function deviceLabelFor(userAgent: string): string {
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "Browser";
  const os = /iPhone|iPad/.test(userAgent)
    ? "iOS"
    : /Android/.test(userAgent)
      ? "Android"
      : /Windows/.test(userAgent)
        ? "Windows"
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}

function keyBytes(publicKey: string): Uint8Array<ArrayBuffer> {
  const base64 = publicKey.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (publicKey.length % 4)) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function registration(env: PushEnvironment, register: boolean): Promise<ServiceWorkerRegistration | null> {
  const sw = env.serviceWorker;
  if (!sw) return null;
  if (!register) return (await sw.getRegistration(SW_SCOPE)) ?? null;
  // updateViaCache "none": the browser always revalidates sw.js, so a new one takes over (see public/sw.js).
  const reg = await sw.register(SW_URL, { scope: SW_SCOPE, updateViaCache: "none" });
  await activeWorker(reg);
  return reg;
}

/** Waits until the registration has an active worker (subscribing needs one). */
async function activeWorker(reg: ServiceWorkerRegistration): Promise<void> {
  if (reg.active) return;
  const worker = reg.installing ?? reg.waiting;
  if (!worker) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      if (worker.state === "activated" || worker.state === "redundant") {
        worker.removeEventListener("statechange", done);
        resolve();
      }
    };
    worker.addEventListener("statechange", done);
    done();
  });
}

/**
 * This browser's subscription made with `key`: the current one when the stored key id matches, otherwise a new one (the
 * old is dropped first; a subscription is bound to the key it was made with).
 */
async function subscriptionFor(reg: ServiceWorkerRegistration, key: { publicKey: string; keyId: string }, record: PushRecord | null) {
  const current = await reg.pushManager.getSubscription();
  if (current && record && record.keyId === key.keyId) return { subscription: current, renewed: false };
  if (current) await current.unsubscribe().catch(() => false);
  const subscription = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) });
  return { subscription, renewed: true };
}

/** The honest state of push in `orgId` on this device, without asking or registering anything. */
export async function readPushState(orgId: string, env: PushEnvironment = browserPushEnvironment()): Promise<PushState> {
  if (!isSupported(env)) return { kind: "unsupported" };
  if (!(await fetchPushPublicKey())) return { kind: "not-configured" };
  if (env.notifications?.permission === "denied") return { kind: "blocked" };
  const deviceId = readRecord(env)?.orgs[orgId];
  if (!deviceId || env.notifications?.permission !== "granted") return { kind: "off" };
  const reg = await registration(env, false);
  const subscription = reg ? await reg.pushManager.getSubscription() : null;
  return subscription ? { kind: "on", deviceId } : { kind: "off" };
}

/** Turns push on for `orgId` on this device. Call it only from a button: it may ask the browser for permission. */
export async function turnOnPush(orgId: string, env: PushEnvironment = browserPushEnvironment()): Promise<PushDevice> {
  if (!isSupported(env) || !env.notifications) throw new PushError("PUSH_UNSUPPORTED", "This browser can't get push notifications");
  // Asked first, inside the click (browsers ignore a request made later without one).
  let permission = env.notifications.permission;
  if (permission === "default") permission = await env.notifications.requestPermission();
  if (permission !== "granted") throw new PushError("PUSH_PERMISSION_BLOCKED", "Notifications are blocked for Studio in this browser");
  const key = await fetchPushPublicKey();
  if (!key) throw new PushError("PUSH_NOT_CONFIGURED", "Push is not set up on this Studio");
  const reg = await registration(env, true);
  if (!reg) throw new PushError("PUSH_UNSUPPORTED", "This browser can't get push notifications");
  const record = readRecord(env);
  const { subscription, renewed } = await subscriptionFor(reg, key, record);
  const label = deviceLabelFor(env.userAgent);
  const device = await sendSubscription(orgId, subscription, label);
  const orgs: Record<string, string> = { ...record?.orgs, [orgId]: device.id };
  // A renewed subscription replaces this device's rows in the other orgs it was on.
  if (renewed) {
    for (const other of Object.keys(orgs)) {
      if (other === orgId) continue;
      try {
        orgs[other] = (await sendSubscription(other, subscription, label)).id;
      } catch {
        delete orgs[other];
      }
    }
  }
  writeRecord(env, { keyId: key.keyId, orgs });
  return device;
}

/** Forgets `orgId` on this device; with no org left, drops the browser subscription and the service worker. */
async function forgetOrg(env: PushEnvironment, orgId: string, reg: ServiceWorkerRegistration | null, subscription: PushSubscription | null) {
  const record = readRecord(env);
  if (record) {
    delete record.orgs[orgId];
    writeRecord(env, record);
  }
  if (record && Object.keys(record.orgs).length > 0) return;
  if (subscription) await subscription.unsubscribe().catch(() => false);
  if (reg) await reg.unregister().catch(() => false);
}

/** Turns push off for `orgId` on this device. */
export async function turnOffPush(orgId: string, env: PushEnvironment = browserPushEnvironment()): Promise<void> {
  const reg = await registration(env, false);
  const subscription = reg ? await reg.pushManager.getSubscription() : null;
  const deviceId = readRecord(env)?.orgs[orgId];
  if (subscription) await deleteDevice(orgId, { endpoint: subscription.endpoint });
  else if (deviceId) await deleteDevice(orgId, { id: deviceId });
  await forgetOrg(env, orgId, reg, subscription);
}

/** Removes one of the person's devices in `orgId`; removing this device turns push off here. */
export async function removePushDevice(orgId: string, deviceId: string, env: PushEnvironment = browserPushEnvironment()): Promise<void> {
  await deleteDevice(orgId, { id: deviceId });
  if (readRecord(env)?.orgs[orgId] !== deviceId) return;
  const reg = await registration(env, false);
  await forgetOrg(env, orgId, reg, reg ? await reg.pushManager.getSubscription() : null);
}

/**
 * On load, for an org this device turned push on for: re-sends the subscription (so it never goes stale), renews it
 * when the key id changed or the browser rotated it, and checks for a new sw.js. Never asks for permission or
 * registers a worker that is not there; any failure is left for the next load.
 */
export async function refreshPush(orgId: string, env: PushEnvironment = browserPushEnvironment()): Promise<void> {
  if (!isSupported(env) || env.notifications?.permission !== "granted") return;
  const record = readRecord(env);
  if (!record?.orgs[orgId]) return;
  const reg = await registration(env, false);
  if (!reg) {
    writeRecord(env, null);
    return;
  }
  await reg.update().catch(() => undefined);
  const key = await fetchPushPublicKey();
  if (!key) return;
  const { subscription } = await subscriptionFor(reg, key, record);
  const device = await sendSubscription(orgId, subscription, deviceLabelFor(env.userAgent));
  writeRecord(env, { keyId: key.keyId, orgs: { ...record.orgs, [orgId]: device.id } });
}
