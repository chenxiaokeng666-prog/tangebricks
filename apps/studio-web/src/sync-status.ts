import type { SyncStatus } from "./types.ts";

// Story 7.9: honest sync status. Studio is Offline when it cannot reach its server, Saving while one of the builder's
// own changes is on its way, and Saved otherwise. The connection side lives here, in one monitor fed by the real signals:
//   - the project WebSocket (useLiveProjectSync): it closing and not reopening;
//   - the browser's `offline` and `online` events;
//   - Studio's own API requests (api.ts): one failing at the network level, with no HTTP response at all.
// A 5xx is an answer, so it is never offline (story 7.14 handles a server that answers badly). The browser saying it
// is offline counts at once; the other two count only if they last OFFLINE_AFTER_MS, so a socket that drops and comes
// back within that window shows nothing. Offline ends when the socket reopens (or a request is answered, or a frame
// arrives), and, when the browser said offline, once it says online again. syncStatusOf turns the monitor's answer and
// the store's save state into the one status the environment chip and the offline banner read (store.ts keeps it).

/** How long a dropped socket or a failed request must last before Studio says Offline: inside the 5s the story allows. */
export const OFFLINE_AFTER_MS = 4_000;

export interface ConnectionMonitor {
  /** The project socket opened (or reopened). */
  socketOpened(): void;
  /** The project socket closed; Studio is reconnecting. */
  socketClosed(): void;
  /** There is no project socket any more (no project open, signed out): it neither proves nor disproves anything. */
  socketGone(): void;
  /** A frame arrived on the project socket, or a Studio request got an HTTP answer (any status): the server is reachable. */
  reached(): void;
  /** A Studio request failed at the network level (no HTTP response). */
  requestFailed(): void;
  /** The browser's `offline` (true) and `online` (false) events, and its state at start. */
  setBrowserOffline(offline: boolean): void;
  /** Forgets the socket and request signals (sign-out); keeps what the browser said. */
  reset(): void;
  isOffline(): boolean;
  /** Called whenever isOffline() changes; returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

export interface MonitorTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const REAL_TIMERS: MonitorTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createConnectionMonitor(timers: MonitorTimers = REAL_TIMERS): ConnectionMonitor {
  let socket: "none" | "open" | "down" = "none";
  let requestDown = false;
  let browserOffline = false;
  let offline = false;
  let timer: unknown = null;
  const listeners = new Set<() => void>();

  const suspect = () => socket === "down" || requestDown;
  const stopTimer = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const set = (next: boolean) => {
    if (next === offline) return;
    offline = next;
    for (const listener of listeners) listener();
  };
  const update = () => {
    if (browserOffline) {
      stopTimer();
      set(true);
    } else if (suspect()) {
      // Once offline, stay offline until the signal clears; otherwise give it OFFLINE_AFTER_MS to come back.
      if (!offline && timer === null) {
        timer = timers.setTimeout(() => {
          timer = null;
          if (suspect() || browserOffline) set(true);
        }, OFFLINE_AFTER_MS);
      }
    } else {
      stopTimer();
      set(false);
    }
  };

  return {
    socketOpened() {
      socket = "open";
      requestDown = false;
      update();
    },
    socketClosed() {
      socket = "down";
      update();
    },
    socketGone() {
      socket = "none";
      update();
    },
    reached() {
      requestDown = false;
      update();
    },
    requestFailed() {
      requestDown = true;
      update();
    },
    setBrowserOffline(next) {
      browserOffline = next;
      update();
    },
    reset() {
      socket = "none";
      requestDown = false;
      update();
    },
    isOffline: () => offline,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Studio's one connection monitor. */
export const connection = createConnectionMonitor();

/** A request that failed without any HTTP response: fetch rejects with a TypeError (an abort is not one). */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

/** The one sync status: Offline wins, then Saving while a change is in flight, else Saved. */
export function syncStatusOf(offline: boolean, saving: boolean): SyncStatus {
  if (offline) return "Offline";
  return saving ? "Saving" : "Saved";
}
