// Story 7.9: honest sync status. One status, Saved | Saving | Offline, computed in one place from the real connection
// (the project WebSocket, the browser's online/offline events, network failures of Studio's own requests) and the
// store's save state. A socket that drops and reopens within the window shows nothing; one that stays down is Offline
// within 5 seconds; the browser's `offline` is Offline at once; a request with no HTTP response counts, a 5xx does not.
// The chip shows Saving and Offline (nothing while saved); the banner shows only while offline.
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { studioFetch } from "../src/api.ts";
import { EnvironmentChip } from "../src/shell/environment-chip.tsx";
import { OFFLINE_BODY, OFFLINE_TITLE, OfflineBanner } from "../src/shell/offline-banner.tsx";
import { useStudioStore } from "../src/store.ts";
import { OFFLINE_AFTER_MS, connection, createConnectionMonitor, syncStatusOf } from "../src/sync-status.ts";
import type { SyncStatus } from "../src/types.ts";
import { createEmptyBlueprintState } from "../src/types.ts";
import { useLiveProjectSync } from "../src/useLiveProjectSync.ts";

function fakeTimers() {
  let now = 0;
  const queue: Array<{ at: number; fn: () => void; id: number }> = [];
  let next = 1;
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = next++;
        queue.push({ at: now + ms, fn, id });
        return id;
      },
      clearTimeout: (handle: unknown) => {
        const i = queue.findIndex((t) => t.id === handle);
        if (i >= 0) queue.splice(i, 1);
      },
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        queue.sort((a, b) => a.at - b.at);
        const due = queue[0];
        if (!due || due.at > until) break;
        queue.shift();
        now = due.at;
        due.fn();
      }
      now = until;
    },
  };
}

describe("the connection monitor", () => {
  it("a socket that drops and reopens inside the window shows nothing", () => {
    const clock = fakeTimers();
    const monitor = createConnectionMonitor(clock.timers);
    const changes: boolean[] = [];
    monitor.subscribe(() => changes.push(monitor.isOffline()));
    monitor.socketOpened();
    monitor.socketClosed();
    clock.advance(1_000);
    monitor.socketClosed(); // a failed reconnect attempt
    clock.advance(2_000);
    monitor.socketOpened();
    clock.advance(10_000);
    expect(monitor.isOffline()).toBe(false);
    expect(changes).toEqual([]);
  });

  it("a socket that stays closed is Offline within 5 seconds, and reopening ends it", () => {
    const clock = fakeTimers();
    const monitor = createConnectionMonitor(clock.timers);
    monitor.socketOpened();
    monitor.socketClosed();
    clock.advance(OFFLINE_AFTER_MS - 1);
    monitor.socketClosed();
    expect(monitor.isOffline()).toBe(false);
    clock.advance(1);
    expect(monitor.isOffline()).toBe(true);
    expect(OFFLINE_AFTER_MS).toBeLessThanOrEqual(5_000);
    monitor.socketClosed();
    clock.advance(60_000);
    expect(monitor.isOffline()).toBe(true);
    monitor.socketOpened();
    expect(monitor.isOffline()).toBe(false);
  });

  it("the browser's offline event is Offline at once; online ends it when the socket is up, else the socket's reopen does", () => {
    const clock = fakeTimers();
    const monitor = createConnectionMonitor(clock.timers);
    monitor.socketOpened();
    monitor.setBrowserOffline(true);
    expect(monitor.isOffline()).toBe(true);
    monitor.setBrowserOffline(false);
    expect(monitor.isOffline()).toBe(false);

    monitor.setBrowserOffline(true);
    monitor.socketClosed();
    monitor.setBrowserOffline(false);
    expect(monitor.isOffline()).toBe(true);
    monitor.socketOpened();
    expect(monitor.isOffline()).toBe(false);

    // the socket reopening while the browser still says offline does not end it
    monitor.setBrowserOffline(true);
    monitor.socketOpened();
    expect(monitor.isOffline()).toBe(true);
  });

  it("a request with no response is Offline within 5 seconds; an answer before then shows nothing", () => {
    const clock = fakeTimers();
    const monitor = createConnectionMonitor(clock.timers);
    monitor.socketOpened();
    monitor.requestFailed();
    clock.advance(1_000);
    monitor.reached();
    clock.advance(10_000);
    expect(monitor.isOffline()).toBe(false);

    monitor.requestFailed();
    clock.advance(OFFLINE_AFTER_MS);
    expect(monitor.isOffline()).toBe(true);
    monitor.reached();
    expect(monitor.isOffline()).toBe(false);
  });

  it("reset forgets the socket and requests (sign-out) but keeps what the browser said", () => {
    const clock = fakeTimers();
    const monitor = createConnectionMonitor(clock.timers);
    monitor.socketClosed();
    clock.advance(OFFLINE_AFTER_MS);
    expect(monitor.isOffline()).toBe(true);
    monitor.reset();
    expect(monitor.isOffline()).toBe(false);
    monitor.setBrowserOffline(true);
    monitor.reset();
    expect(monitor.isOffline()).toBe(true);
  });

  it("Offline wins over Saving, Saving over Saved", () => {
    expect(syncStatusOf(false, false)).toBe("Saved");
    expect(syncStatusOf(false, true)).toBe("Saving");
    expect(syncStatusOf(true, true)).toBe("Offline");
    expect(syncStatusOf(true, false)).toBe("Offline");
  });
});

describe("Studio's requests and the store's sync status", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "sync-proj",
      projectState: createEmptyBlueprintState("sync-proj"),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    connection.setBrowserOffline(false);
    connection.reset();
    cleanup();
  });

  it("a fetch that rejects with a TypeError makes the store Offline within 5 seconds; a later answer ends it", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(studioFetch("/api/projects")).rejects.toThrow("Failed to fetch");
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
    vi.advanceTimersByTime(OFFLINE_AFTER_MS);
    expect(useStudioStore.getState().syncStatus).toBe("Offline");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("[]", { status: 200 }));
    await studioFetch("/api/projects");
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
  });

  it("a 5xx is an answer, never offline; an abort is not a network failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("{}", { status: 503 }));
    const res = await studioFetch("/api/projects");
    expect(res.status).toBe(503);
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"));
    await expect(studioFetch("/api/projects")).rejects.toThrow();
    vi.advanceTimersByTime(60_000);
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
  });

  it("Saving while a commit is in flight; a failed commit goes back to Saved with its error shown as before", async () => {
    let answer: (res: Response) => void = () => undefined;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    const commit = useStudioStore.getState().commitOps([{ type: "enable_brick", brickId: "audit-trail", config: {} }], "Turn on audit trail");
    expect(useStudioStore.getState().syncStatus).toBe("Saving");
    answer(new Response(JSON.stringify({ error: { code: "internal", message: "Commit failed" } }), { status: 500 }));
    const result = await commit;
    expect(result.ok).toBe(false);
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
    expect(useStudioStore.getState().mutationError).toBeTruthy();
  });

  it("the browser's offline event is Offline at once, and wins over Saving", () => {
    renderHook(() => useLiveProjectSync(false));
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(useStudioStore.getState().syncStatus).toBe("Offline");
    act(() => {
      useStudioStore.setState({ isMutating: true });
    });
    expect(useStudioStore.getState().syncStatus).toBe("Offline");
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(useStudioStore.getState().syncStatus).toBe("Saving");
    act(() => {
      useStudioStore.setState({ isMutating: false });
    });
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
  });

  it("sign-out forgets a lost socket: the signed-out store is Saved", () => {
    connection.socketClosed();
    vi.advanceTimersByTime(OFFLINE_AFTER_MS);
    expect(useStudioStore.getState().syncStatus).toBe("Offline");
    useStudioStore.getState().signOut();
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
  });
});

class FakeSocket {
  static all: FakeSocket[] = [];
  private listeners: Record<string, Array<(event: unknown) => void>> = {};
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, event: unknown = {}) {
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
  close() {
    // The hook's cleanup; no event.
  }
}

describe("the project WebSocket", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
    useStudioStore.getState().resetStore({
      user: { id: "usr_1", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "sync-proj",
      projectState: createEmptyBlueprintState("sync-proj"),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    connection.reset();
    cleanup();
  });

  it("a blip under the window shows nothing; a drop is Offline by 5 seconds; the reopen ends it", () => {
    const { unmount } = renderHook(() => useLiveProjectSync(true, { proposals: false }));
    const first = FakeSocket.all[0]!;
    expect(first.url).toContain("/api/projects/sync-proj/ws");
    act(() => first.emit("open"));

    // a blip: closed, reconnected 500ms later
    act(() => first.emit("close"));
    act(() => vi.advanceTimersByTime(500));
    const second = FakeSocket.all[1]!;
    act(() => second.emit("open"));
    act(() => vi.advanceTimersByTime(10_000));
    expect(useStudioStore.getState().syncStatus).toBe("Saved");

    // a drop: every reconnect fails
    act(() => second.emit("close"));
    let elapsed = 0;
    while (elapsed < 5_000) {
      act(() => vi.advanceTimersByTime(250));
      elapsed += 250;
      const latest = FakeSocket.all[FakeSocket.all.length - 1]!;
      if (latest !== second && !(latest as unknown as { closed?: boolean }).closed) {
        (latest as unknown as { closed?: boolean }).closed = true;
        act(() => latest.emit("close"));
      }
      if (elapsed < OFFLINE_AFTER_MS) expect(useStudioStore.getState().syncStatus, `${elapsed}ms`).toBe("Saved");
    }
    expect(useStudioStore.getState().syncStatus).toBe("Offline");

    // reconnect
    act(() => vi.advanceTimersByTime(2_000));
    const back = FakeSocket.all[FakeSocket.all.length - 1]!;
    act(() => back.emit("open"));
    expect(useStudioStore.getState().syncStatus).toBe("Saved");
    unmount();
  });
});

describe("the chip and the banner", () => {
  afterEach(() => cleanup());

  function chip(syncStatus: SyncStatus) {
    const noop = () => undefined;
    render(
      <EnvironmentChip
        selected="preview"
        onSelect={noop}
        environments={[{ envName: "preview", deployedRev: 12 }]}
        sandbox={null}
        upgrade={null}
        currentRevision={12}
        syncStatus={syncStatus}
        ready
        issueCount={0}
        issuesOpen={false}
        onOpenUpgrades={noop}
        onOpenDrift={noop}
        onOpenHistory={noop}
        onToggleIssues={noop}
        onMoveToByoc={noop}
      />,
    );
    return screen.getByTestId("env-chip");
  }

  it("Saved shows nothing extra on the chip", () => {
    const el = chip("Saved");
    expect(el.getAttribute("data-sync")).toBe("saved");
    expect(screen.queryByTestId("sync-status-marker")).toBeNull();
    expect(el.textContent).toBe("Environment: Preview · r12 · Up to date");
  });

  it("Saving and Offline show a marker and a word, in the chip's name", () => {
    const saving = chip("Saving");
    expect(saving.getAttribute("data-sync")).toBe("saving");
    expect(screen.getByTestId("sync-status-marker").textContent).toContain("Saving…");
    expect(screen.getByTestId("sync-status-marker").querySelector('[data-slot="status-dot"]')).toBeTruthy();
    cleanup();
    const offline = chip("Offline");
    expect(offline.getAttribute("data-sync")).toBe("offline");
    expect(screen.getByTestId("sync-status-marker").textContent).toContain("Offline");
    expect(screen.getByTestId("sync-status-marker").querySelector("svg")).toBeTruthy();
    expect(offline.textContent).toContain("Offline");
  });

  it("the banner shows only while offline, in an always-present status region, with nothing to dismiss", () => {
    const { rerender } = render(<OfflineBanner offline={false} />);
    const region = screen.getByTestId("offline-banner-region");
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe("");
    rerender(<OfflineBanner offline />);
    expect(screen.getByRole("status").textContent).toBe(`${OFFLINE_TITLE}${OFFLINE_BODY}`);
    expect(OFFLINE_TITLE + " " + OFFLINE_BODY).toBe("You're offline. Changes you make now won't be saved until Studio reconnects.");
    expect(screen.getByTestId("offline-banner").querySelector("button")).toBeNull();
    rerender(<OfflineBanner offline={false} />);
    expect(screen.queryByTestId("offline-banner")).toBeNull();
  });
});
