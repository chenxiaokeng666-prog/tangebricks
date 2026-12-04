import { useEffect, useRef } from "react";
import { fetchProjectDetail, fetchProjectRevisions, fetchTelemetryEvents } from "./api.ts";
import type { StructuredLogEntryPayload } from "./api.ts";
import { useStudioStore } from "./store.ts";
import { connection } from "./sync-status.ts";
import type { IncomingRevisionEnvelope, IncomingTelemetryFrame } from "./store.ts";
import type { ProposalRecord, ReadinessResult } from "./types.ts";

type WsFrame =
  | {
      type: "connected";
      project: string;
      currentRevision: number;
      semanticHash: string;
      readiness: ReadinessResult;
    }
  | ({
      type: "revision";
    } & IncomingRevisionEnvelope)
  | {
      type: "catchup";
      fromRevision: number;
      toRevision: number;
      revisions: IncomingRevisionEnvelope[];
    }
  | {
      type: "proposal";
      action: "created" | "accepted" | "partially_accepted" | "rejected";
      project: string;
      proposal: ProposalRecord;
    }
  | IncomingTelemetryFrame
  | {
      type: "log";
      project: string;
      envName?: "preview" | "production";
      entry: StructuredLogEntryPayload;
    }
  | {
      type: "pong";
    }
  | {
      type: "error";
      code: string;
      message: string;
    };

export interface LiveProjectSyncOptions {
  /** Load the project's proposals and activity with its state (default true). The routed Overview frame turns it off. */
  proposals?: boolean;
  /** Changing it reconnects and loads the project again (a retry after a failed load). */
  reloadKey?: number;
  /** Called after each HTTP load of the project: `ok` is false when its state could not be loaded. */
  onLoad?: (result: { ok: boolean }) => void;
}

export function useLiveProjectSync(enabled = true, options: LiveProjectSyncOptions = {}) {
  const user = useStudioStore((s) => s.user);
  const activeProjectId = useStudioStore((s) => s.activeProjectId);
  const loadProposals = options.proposals ?? true;
  const reloadKey = options.reloadKey ?? 0;
  const onLoadRef = useRef(options.onLoad);
  onLoadRef.current = options.onLoad;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    useStudioStore.getState().setPrefersReducedMotion(Boolean(mql.matches));
    const onChange = (e: MediaQueryListEvent) => {
      useStudioStore.getState().setPrefersReducedMotion(Boolean(e.matches));
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  // Story 7.9: the browser's own word on the network feeds the connection monitor (sync-status.ts) at once.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) connection.setBrowserOffline(true);
    const onOffline = () => connection.setBrowserOffline(true);
    const onOnline = () => connection.setBrowserOffline(false);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (!enabled || !user || !activeProjectId) return;
    if (typeof window === "undefined" || typeof WebSocket === "undefined") return;
    // Skip real WebSocket connections in synthetic benchmark mode or non-http environments
    if (
      (import.meta.env.DEV && window.location.search.includes("benchmark=200")) ||
      (!window.location.protocol.startsWith("http") && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1")
    ) {
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let wsRevisionSeen = -1;

    const syncLatestFromHttp = () => {
      Promise.all([fetchProjectDetail(activeProjectId).catch(() => null), fetchProjectRevisions(activeProjectId).catch(() => [])]).then(([detail, revs]) => {
        if (disposed) return;
        const store = useStudioStore.getState();
        if (store.activeProjectId !== activeProjectId) return;
        const loaded = Boolean(detail && detail.state && Array.isArray(detail.state.bricks));
        onLoadRef.current?.({ ok: loaded || useStudioStore.getState().projectState?.project === activeProjectId });
        if (detail && detail.state && Array.isArray(detail.state.bricks)) {
          if (detail.revision >= wsRevisionSeen) {
            store.setProjectData({
              project: detail.project,
              revision: detail.revision,
              state: detail.state,
              readiness: detail.readiness,
              revisions: Array.isArray(revs) ? revs : undefined,
            });
          }
        } else if (Array.isArray(revs) && revs.length > 0 && wsRevisionSeen < 0) {
          store.setRevisions(revs);
        }
        if (loadProposals) {
          void store.loadProjectProposals();
          void store.loadProjectActivity();
        }
      });
    };

    // Fetch latest project state & revisions on mount / project switch if server is available
    syncLatestFromHttp();

    const connect = () => {
      if (disposed) return;
      const sinceRev = wsRevisionSeen >= 0 ? wsRevisionSeen : 0;
      const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${wsProto}//${window.location.host}/api/projects/${encodeURIComponent(activeProjectId)}/ws?sinceRevision=${sinceRev}`;

      try {
        ws = new WebSocket(wsUrl);
      } catch {
        return;
      }

      ws.addEventListener("open", () => {
        if (disposed) return;
        attempt = 0;
        connection.socketOpened();
        const cursor = useStudioStore.getState().lastTelemetryCursor;
        fetchTelemetryEvents(activeProjectId, { after: cursor })
          .then((page) => {
            if (!disposed && Array.isArray(page.events) && page.events.length > 0) {
              useStudioStore.getState().reconcileTelemetryEvents(page.events);
            }
          })
          .catch(() => {
            // Ignore cursor reconciliation errors when offline
          });
      });

      ws.addEventListener("message", (event) => {
        if (disposed) return;
        try {
          const frame = JSON.parse(String(event.data)) as WsFrame;
          if (frame.type === "connected") {
            if (typeof frame.currentRevision === "number" && frame.currentRevision > useStudioStore.getState().currentRevision) {
              syncLatestFromHttp();
            }
          } else if (frame.type === "revision") {
            wsRevisionSeen = Math.max(wsRevisionSeen, frame.revision);
            useStudioStore.getState().applyIncomingRevision(frame);
          } else if (frame.type === "catchup" && Array.isArray(frame.revisions)) {
            for (const rev of frame.revisions) {
              wsRevisionSeen = Math.max(wsRevisionSeen, rev.revision);
            }
            useStudioStore.getState().applyIncomingCatchup(frame.revisions);
          } else if (frame.type === "proposal" && frame.proposal) {
            useStudioStore.getState().applyIncomingProposalFrame(frame);
          } else if (frame.type === "telemetry") {
            useStudioStore.getState().applyIncomingTelemetryFrame(frame);
          } else if (frame.type === "log" && frame.entry) {
            window.dispatchEvent(new CustomEvent("px-studio-log-frame", { detail: frame }));
          }
        } catch {
          // Ignore malformed frames
        }
      });

      ws.addEventListener("close", () => {
        if (disposed) return;
        attempt += 1;
        // Story 7.9: the monitor says Offline if the socket stays closed for OFFLINE_AFTER_MS; a quick reopen shows nothing.
        connection.socketClosed();
        const delayMs = Math.min(250 * 2 ** Math.min(attempt, 4), 2_000);
        reconnectTimer = setTimeout(connect, delayMs);
      });
    };

    connect();

    return () => {
      disposed = true;
      connection.socketGone();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
      }
    };
  }, [enabled, user, activeProjectId, loadProposals, reloadKey]);
}
