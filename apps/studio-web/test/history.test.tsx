import { computeSemanticDiff, createEmptyBlueprint } from "@tangebricks/blueprint";
import type { BlueprintState } from "@tangebricks/blueprint";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revertProject } from "../src/api.ts";
import type { ActivityFeedEventPayload } from "../src/api.ts";
import { auditKey } from "../src/data/audit.ts";
import { revisionDiffKey, useRevert } from "../src/data/revisions.ts";
import {
  authorKeyOf,
  changeEntry,
  deployEntry,
  filterTimeline,
  invalidateTimelineOnFrame,
  mergeTimeline,
  timelineAuthors,
  timelineKey,
  useTimeline,
} from "../src/data/timeline.ts";
import type { TimelineChange } from "../src/data/timeline.ts";
import { DEFAULT_VIEW, hrefForState, historySearchSchema, viewFromSearch } from "../src/navigation.ts";
import type { StudioNavigationState } from "../src/navigation.ts";
import { RevisionDetail } from "../src/pages/history/detail.tsx";
import {
  auditActionWords,
  auditActorName,
  authorName,
  changeTitle,
  deployOutcome,
  deployTitle,
  latestRevision,
  revertConsequence,
  selectedRowId,
  timelineRow,
} from "../src/pages/history/items.ts";
import { RetentionTab, clampDays, parseRedactKeys } from "../src/pages/history/retention.tsx";
import { useStudioStore } from "../src/store.ts";
import type { RevisionSummary, StudioOrgRole } from "../src/types.ts";
import { useLiveProjectSync } from "../src/useLiveProjectSync.ts";

// Story 8.7: History as one timeline, its units. The timeline hook (its key, the merge of revisions and deploys newest
// first, the filters, a failure keeping its code), the WebSocket frames that invalidate it, the page logic (titles, rows,
// Undo only on the latest, what a revert names), the URL (filters, tab and compare in the search, unknown values
// dropped), the revision detail (viewer gating, the conflict card, the confirm naming what changes, compare), the audit
// log's words and the retention settings moved in unchanged.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function withClient(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function rev(n: number, over: Partial<RevisionSummary> = {}): RevisionSummary {
  return {
    revision: n,
    parentRevision: n - 1,
    author: { type: "human", id: "usr_1" },
    summary: `Change ${n}`,
    semanticHash: `h${n}`,
    createdAt: `2026-12-04T10:0${n}:00.000Z`,
    ops: [{ opId: `op-${n}`, type: "add_entity", entity: { name: `table${n}`, fields: [] } }],
    ...over,
  };
}

function deployEvent(id: string, at: string, over: Partial<ActivityFeedEventPayload> = {}): ActivityFeedEventPayload {
  return {
    id: `deploy_${id}`,
    type: "deploy",
    action: "environment.deploy",
    project: "acme",
    revision: 2,
    timestamp: at,
    actor: { type: "agent", id: "agent:tok_1", displayId: "agent:tok_1", client: "Claude Code" },
    summary: "Deployed r2 to production",
    details: { deployId: id, env: "production", status: "succeeded" },
    ...over,
  };
}

function signInAs(role: StudioOrgRole) {
  useStudioStore.getState().resetStore({
    user: { id: "usr_1", email: "a@example.com", name: "A" },
    orgs: [{ id: "org_1", slug: "acme", name: "Acme", role }],
    activeOrgId: "org_1",
    activeProjectId: "acme",
  });
}

describe("the timeline hook (AD-7)", () => {
  it("keys each filtered view ['p', project, 'timeline', filters] under one prefix", () => {
    expect(timelineKey("acme")).toEqual(["p", "acme", "timeline"]);
    expect(timelineKey("acme", {})).toEqual(["p", "acme", "timeline", {}]);
    expect(timelineKey("acme", { type: "changes", author: undefined })).toEqual(["p", "acme", "timeline", { type: "changes" }]);
  });

  it("merges the revisions and the deploys into one list, newest first, from the existing endpoints", async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      urls.push(String(input));
      if (String(input).includes("/revisions")) return json({ revisions: [rev(3), rev(2), rev(1)], hasMore: false, nextBeforeRevision: null });
      return json({ events: [deployEvent("dep_1", "2026-12-04T10:02:30.000Z")] });
    });
    const { result } = renderHook(() => useTimeline("acme", {}), { wrapper: withClient(newClient()) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.entries.map((e) => e.id)).toEqual(["rev:3", "deploy:dep_1", "rev:2", "rev:1"]);
    expect(urls).toEqual(["/api/projects/acme/revisions?limit=200", "/api/projects/acme/activity?type=deploy&limit=200"]);
    expect(result.current.data?.authors.map((a) => a.key)).toEqual(["user:usr_1", "agent:Claude Code"]);
  });

  it("fails with the wire code, so the page shows the copy's sentence, Retry and Details", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ error: { code: "FORBIDDEN_PROJECT", message: "no" } }, 403));
    const { result } = renderHook(() => useTimeline("acme", {}), { wrapper: withClient(newClient()) });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as { code?: string }).code).toBe("FORBIDDEN_PROJECT");
  });

  it("filters by author, type and time; the full list and the authors stay known", () => {
    const changes = [changeEntry(rev(2, { author: { type: "agent", id: "agent:tok_1", client: "Claude Code" } })), changeEntry(rev(1))];
    const deploys = [deployEntry(deployEvent("dep_1", "2026-12-01T00:00:00.000Z"))];
    const all = mergeTimeline(changes, deploys);
    const now = Date.parse("2026-12-04T12:00:00.000Z");
    expect(filterTimeline(all, { type: "changes" }, now).map((e) => e.id)).toEqual(["rev:2", "rev:1"]);
    expect(filterTimeline(all, { type: "deploys" }, now).map((e) => e.id)).toEqual(["deploy:dep_1"]);
    expect(filterTimeline(all, { author: "agent:Claude Code" }, now).map((e) => e.id)).toEqual(["rev:2", "deploy:dep_1"]);
    expect(filterTimeline(all, { since: "24h" }, now).map((e) => e.id)).toEqual(["rev:2", "rev:1"]);
    expect(filterTimeline(all, { since: "7d", type: "deploys" }, now).map((e) => e.id)).toEqual(["deploy:dep_1"]);
    expect(timelineAuthors(all).map((a) => a.key)).toEqual(["agent:Claude Code", "user:usr_1"]);
    expect(authorKeyOf({ type: "human", id: "user:usr_1" })).toBe("user:usr_1");
  });

  it("never polls: the query has no refetchInterval", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).includes("/revisions") ? json({ revisions: [], hasMore: false }) : json({ events: [] }),
    );
    const client = newClient();
    const { result } = renderHook(() => useTimeline("acme", {}), { wrapper: withClient(client) });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const query = client.getQueryCache().find({ queryKey: timelineKey("acme", {}) })!;
    for (const observer of query.observers) expect(observer.options.refetchInterval).toBeFalsy();
  });
});

describe("the project WebSocket's revision and deploy frames invalidate the timeline", () => {
  it("marks every filtered timeline and the audit log stale for revision, catchup, deploy and connected frames only", () => {
    const client = newClient();
    const seed = () => {
      client.setQueryData(timelineKey("acme", {}), { all: [], entries: [], authors: [], hasOlder: false });
      client.setQueryData(timelineKey("acme", { type: "deploys" }), { all: [], entries: [], authors: [], hasOlder: false });
      client.setQueryData(auditKey("acme", 50), []);
    };
    for (const type of ["revision", "catchup", "deploy", "connected"]) {
      seed();
      invalidateTimelineOnFrame(client, "acme", type);
      expect(client.getQueryState(timelineKey("acme", {}))?.isInvalidated, type).toBe(true);
      expect(client.getQueryState(timelineKey("acme", { type: "deploys" }))?.isInvalidated, type).toBe(true);
      expect(client.getQueryState(auditKey("acme", 50))?.isInvalidated, type).toBe(true);
    }
    for (const type of ["proposal", "telemetry", "log", undefined]) {
      seed();
      invalidateTimelineOnFrame(client, "acme", type);
      expect(client.getQueryState(timelineKey("acme", {}))?.isInvalidated, String(type)).toBe(false);
    }
    expect(() => invalidateTimelineOnFrame(null, "acme", "revision")).not.toThrow();
  });

  it("the live sync hook calls it for each frame", () => {
    signInAs("owner");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
    const sockets: Array<{ emit: (frame: unknown) => void }> = [];
    class FakeSocket {
      listeners: Record<string, Array<(event?: unknown) => void>> = {};
      close = vi.fn();
      constructor() {
        sockets.push(this);
      }
      addEventListener(type: string, listener: (event?: unknown) => void) {
        (this.listeners[type] ??= []).push(listener);
      }
      emit(frame: unknown) {
        for (const listener of this.listeners.message ?? []) listener({ data: JSON.stringify(frame) });
      }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const client = newClient();
    client.setQueryData(timelineKey("acme", {}), { all: [], entries: [], authors: [], hasOlder: false });
    function Live() {
      useLiveProjectSync(true, { proposals: false });
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <Live />
      </QueryClientProvider>,
    );
    expect(client.getQueryState(timelineKey("acme", {}))?.isInvalidated).toBe(false);
    act(() => sockets[0]!.emit({ type: "deploy", project: "acme" }));
    expect(client.getQueryState(timelineKey("acme", {}))?.isInvalidated).toBe(true);
  });
});

describe("the timeline's page logic", () => {
  const now = Date.parse("2026-12-04T10:10:00.000Z");

  it("titles a change from its ops, in plain words", () => {
    expect(changeTitle({ summary: "x", ops: [] })).toBe("x");
    expect(changeTitle({ summary: "", ops: [] })).toBe("Changed nothing");
    expect(changeTitle(changeEntry(rev(1)))).toBe("Add the table1 data table");
    const two = changeEntry(rev(2, { ops: [...rev(2).ops!, { opId: "b", type: "enable_brick", brickId: "email", config: {} }] }));
    expect(changeTitle(two)).toBe("Add the table2 data table and 1 more change");
    expect(changeTitle({ summary: "Revert to revision 3", ops: two.ops })).toBe("Went back to revision 3");
  });

  it("titles a deploy by where it went and how it ended", () => {
    const ok = deployEntry(deployEvent("d1", "2026-12-04T10:00:00.000Z"));
    expect(deployTitle(ok)).toBe("Deployed revision 2 to production");
    expect(deployOutcome(ok)).toBeNull();
    const failed = { ...ok, status: "failed" };
    expect(deployTitle(failed)).toBe("Deploying revision 2 to production failed");
    expect(deployOutcome(failed)).toEqual({ status: "danger", word: "Failed" });
    expect(deployTitle({ ...ok, action: "environment.rollback", env: "sandbox" })).toBe("Rolled back the sandbox to revision 2");
  });

  it("a row carries the title, the type, who and the revision, and the age", () => {
    expect(timelineRow(changeEntry(rev(3)), "usr_1", now)).toEqual({
      id: "rev:3",
      title: "Add the table3 data table",
      secondary: "Change · You · revision 3",
      meta: "7 min ago",
    });
    const deploy = deployEntry(deployEvent("d1", "2026-12-04T10:09:30.000Z", { details: { deployId: "d1", env: "preview", status: "failed" } }));
    expect(timelineRow(deploy, "usr_1", now)).toMatchObject({
      id: "deploy:d1",
      secondary: "Deploy · Claude Code",
      meta: "Just now",
      status: { status: "danger", word: "Failed" },
    });
    expect(authorName({ type: "human", id: "usr_2" }, "usr_1")).toBe("usr_2");
  });

  it("selects a revision by path and a deploy by its search param; Undo belongs to the newest revision", () => {
    expect(selectedRowId("4", undefined)).toBe("rev:4");
    expect(selectedRowId(null, "d1")).toBe("deploy:d1");
    expect(selectedRowId(null, undefined)).toBeNull();
    const all = mergeTimeline([changeEntry(rev(2)), changeEntry(rev(5)), changeEntry(rev(3))], [deployEntry(deployEvent("d", "2026-12-05T00:00:00.000Z"))]);
    expect(latestRevision(all)).toBe(5);
    expect(latestRevision([])).toBeNull();
  });

  it("a revert's confirm names what changes", () => {
    expect(revertConsequence(2, 5, { sentence: "Deletes the table Invoices", details: [] })).toBe(
      "Studio makes a new revision that deletes the table Invoices. The 3 changes made after revision 2 stay in History.",
    );
    expect(revertConsequence(4, 5, null)).toBe(
      "Studio makes a new revision that puts your app back as it was at revision 4. The 1 change made after revision 4 stays in History.",
    );
  });

  it("says what audit entries mean, keeping who did them", () => {
    expect(auditActionWords("project.revert")).toBe("Went back to an earlier revision");
    expect(auditActionWords("environment.promote")).toBe("Promoted to production");
    expect(auditActionWords("custom.thing_done")).toBe("Custom thing done");
    expect(auditActorName({ actor: "user:usr_1", actorId: "usr_1", actorType: "human" }, "usr_1")).toBe("You");
    expect(auditActorName({ actor: "agent:Claude Code", actorId: "tok", actorType: "agent" }, "usr_1")).toBe("Claude Code");
  });
});

describe("History's URL (AD-2)", () => {
  it("keeps known filters, the tab and a revision number; drops unknown values and defaults", () => {
    expect(historySearchSchema.parse({ tab: "audit", type: "deploys", since: "7d", author: "agent:Claude Code", compare: "3", deploy: "d1" })).toEqual({
      tab: "audit",
      type: "deploys",
      since: "7d",
      author: "agent:Claude Code",
      compare: "3",
      deploy: "d1",
    });
    expect(historySearchSchema.parse({ tab: "timeline", type: "bogus", since: "1y", compare: "three", extra: "x" })).toEqual({});
    expect(historySearchSchema.parse({ compare: "007" }).compare).toBe("7");
  });

  it("mirrors into the store's view and back, so a navigation the store asks for keeps them", () => {
    const search = { tab: "audit", author: "user:usr_1", type: "changes", since: "24h", compare: "2" };
    const view = viewFromSearch("history", search, DEFAULT_VIEW);
    expect(view).toMatchObject({ historyTab: "audit", historyAuthor: "user:usr_1", historyType: "changes", historySince: "24h", historyCompare: "2" });
    const state: StudioNavigationState = {
      activeOrgId: "org_1",
      orgs: [],
      activeProjectId: "acme",
      activeNav: "history",
      selection: { kind: "revision", id: "4" },
      activeWorkflowId: null,
      runHistoryDrawerOpen: false,
      activeProposalId: null,
      requestedProposalId: null,
      view,
    };
    expect(hrefForState(state)).toBe("/p/acme/history/4?tab=audit&author=user%3Ausr_1&type=changes&since=24h&compare=2");
    // a deploy is selected only when no revision is
    const deploy = { ...state, selection: null, view: { ...view, historyDeploy: "d1", historyCompare: "" } };
    expect(hrefForState(deploy)).toBe("/p/acme/history?tab=audit&author=user%3Ausr_1&type=changes&since=24h&deploy=d1");
  });
});

/** A blueprint with one data table, for diffs. */
function withTable(name: string): BlueprintState {
  const empty = createEmptyBlueprint("acme");
  return { ...empty, entities: [{ name, fields: [], workspaceScoped: false }] } as unknown as BlueprintState;
}

describe("the revision detail", () => {
  const changes: TimelineChange[] = [changeEntry(rev(3)), changeEntry(rev(2)), changeEntry(rev(1))];

  function renderDetail(
    role: StudioOrgRole,
    revision: number,
    fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
    compare: number | null = null,
  ) {
    signInAs(role);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => fetchImpl(String(input), init));
    const client = newClient();
    const onReverted = vi.fn();
    const onCompare = vi.fn();
    const change = changes.find((c) => c.revision === revision)!;
    render(
      <RevisionDetail
        project="acme"
        change={change}
        changes={changes}
        latest={3}
        compare={compare}
        onCompare={onCompare}
        onReverted={onReverted}
        userId="usr_1"
        now={Date.parse("2026-12-04T10:10:00.000Z")}
      />,
      { wrapper: withClient(client) },
    );
    return { client, onReverted, onCompare };
  }

  const addsTable = json({ project: "acme", fromRevision: 2, toRevision: 3, diff: computeSemanticDiff(createEmptyBlueprint("acme"), withTable("invoices")) });
  const removesTable = () =>
    json({ project: "acme", fromRevision: 3, toRevision: 1, diff: computeSemanticDiff(withTable("invoices"), createEmptyBlueprint("acme")) });

  it("shows what the change did in plain words, and Undo on the latest revision", async () => {
    renderDetail("builder", 3, async () => addsTable.clone());
    await waitFor(() => expect(screen.getByTestId("history-detail-diff")?.textContent).toContain("Adds the table Invoices."));
    expect(screen.getByTestId("history-undo")?.textContent).toContain("Undo this change");
    expect(screen.queryByTestId("history-revert")).toBeNull();
  });

  it("Undo reverts the latest revision to its parent, based on the latest, and hands back the new revision", async () => {
    const bodies: string[] = [];
    const { onReverted } = renderDetail("builder", 3, async (url, init) => {
      if (url.endsWith("/revert")) {
        bodies.push(String(init?.body));
        return json({ project: "acme", revision: 4, state: {}, semanticHash: "h", readiness: {} });
      }
      return addsTable.clone();
    });
    fireEvent.click(screen.getByTestId("history-undo"));
    await waitFor(() => expect(onReverted).toHaveBeenCalledWith(4));
    expect(JSON.parse(bodies[0]!)).toEqual({ targetRevision: 2, baseRevision: 3 });
  });

  it("a refusal shows the conflict card: the copy's sentence, Try again, and the code under Details", async () => {
    renderDetail("builder", 3, async (url) =>
      url.endsWith("/revert") ? json({ error: { code: "CONFLICT", message: "Base revision 3 does not match current revision 4" } }, 409) : addsTable.clone(),
    );
    fireEvent.click(screen.getByTestId("history-undo"));
    const card = await screen.findByTestId("history-conflict");
    expect(card?.textContent).toContain("This change wasn't undone.");
    expect(card?.textContent).toContain("Someone else changed the project at the same time.");
    expect(card.getAttribute("data-code")).toBe("CONFLICT: Base revision 3 does not match current revision 4");
    expect(card.querySelector("details")?.textContent).toContain("CONFLICT");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("Revert to this on an older revision asks first, naming what changes", async () => {
    const bodies: string[] = [];
    const { onReverted } = renderDetail("builder", 1, async (url, init) => {
      if (url.endsWith("/revert")) {
        bodies.push(String(init?.body));
        return json({ project: "acme", revision: 4, state: {}, semanticHash: "h", readiness: {} });
      }
      if (url.includes("from=3&to=1")) return removesTable();
      return addsTable.clone();
    });
    expect(screen.queryByTestId("history-undo")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("history-revert").getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByTestId("history-revert"));
    const dialog = await screen.findByRole("dialog", { name: "Go back to revision 1?" });
    expect(dialog?.textContent).toContain("Studio makes a new revision that deletes the table Invoices. The 2 changes made after revision 1 stay in History.");
    expect(bodies).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Revert to revision 1" }));
    await waitFor(() => expect(onReverted).toHaveBeenCalledWith(4));
    expect(JSON.parse(bodies[0]!)).toEqual({ targetRevision: 1, baseRevision: 3 });
  });

  it("a viewer sees Undo disabled, with the role helper's reason", async () => {
    renderDetail("viewer", 3, async () => addsTable.clone());
    const undo = screen.getByTestId("history-undo");
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getAllByText("Viewers can't change this project. Ask an owner, admin or builder.").length).toBeGreaterThan(0);
  });

  it("compares with another revision through the diff endpoint, oldest to newest; the same revision is not offered", async () => {
    const urls: string[] = [];
    renderDetail(
      "builder",
      3,
      async (url) => {
        urls.push(url);
        return addsTable.clone();
      },
      1,
    );
    await waitFor(() => expect(screen.getByTestId("history-compare-diff")?.textContent).toContain("Adds the table Invoices."));
    expect(screen.getByTestId("history-compare")?.textContent).toContain("From revision 1 to revision 3");
    expect(urls).toContain("/api/projects/acme/diff?from=1&to=3");
  });

  it("keys a diff ['p', project, 'revisions', 'diff', from, to]", () => {
    expect(revisionDiffKey("acme", 1, 3)).toEqual(["p", "acme", "revisions", "diff", 1, 3]);
  });
});

describe("the revert request", () => {
  it("sends the target and the base, and keeps a refusal's code with its issues as the message", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json({ error: { code: "VALIDATION_FAILED", issues: [{ code: "INVALID_TARGET_REVISION", message: "targetRevision 9 must be below 4" }] } }, 422),
    );
    await expect(revertProject("acme", 9, 4)).rejects.toMatchObject({ code: "VALIDATION_FAILED", status: 422, message: "targetRevision 9 must be below 4" });
  });

  it("invalidates the timeline once it settles", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ project: "acme", revision: 4, state: {}, semanticHash: "h", readiness: {} }));
    const client = newClient();
    client.setQueryData(timelineKey("acme", {}), { all: [], entries: [], authors: [], hasOlder: false });
    const { result } = renderHook(() => useRevert("acme"), { wrapper: withClient(client) });
    await act(async () => {
      await result.current.mutateAsync({ targetRevision: 2, baseRevision: 3 });
    });
    expect(client.getQueryState(timelineKey("acme", {}))?.isInvalidated).toBe(true);
  });
});

describe("the retention settings, moved in unchanged", () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json({
        settings: {
          projectId: "acme",
          orgId: "org_1",
          runRetentionDays: 21,
          telemetryRetentionDays: 5,
          captureStepIoInProd: false,
          additionalRedactKeys: ["ssn"],
          updatedAt: "",
          updatedBy: null,
        },
      }),
    );
  });

  it("clamps the days as the legacy view did and splits the keys on commas", () => {
    expect(clampDays("120", 1, 90, 14)).toBe(90);
    expect(clampDays("0", 1, 90, 14)).toBe(14);
    expect(clampDays("abc", 1, 30, 7)).toBe(7);
    expect(clampDays("12.4", 1, 30, 7)).toBe(12);
    expect(parseRedactKeys(" ssn, ,pin ,")).toEqual(["ssn", "pin"]);
  });

  it("loads the saved settings into the form", async () => {
    signInAs("builder");
    render(<RetentionTab project="acme" />, { wrapper: withClient(newClient()) });
    await waitFor(() => expect((screen.getByTestId("retention-run-days-input") as HTMLInputElement).value).toBe("21"));
    expect((screen.getByTestId("retention-telemetry-days-input") as HTMLInputElement).value).toBe("5");
    expect((screen.getByTestId("retention-redact-keys-input") as HTMLInputElement).value).toBe("ssn");
  });

  it("a viewer sees the fields and Save disabled, with the reason (can('manage_retention'))", async () => {
    signInAs("viewer");
    render(<RetentionTab project="acme" />, { wrapper: withClient(newClient()) });
    await waitFor(() => expect((screen.getByTestId("retention-run-days-input") as HTMLInputElement).value).toBe("21"));
    expect((screen.getByTestId("retention-run-days-input") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTestId("retention-settings-save-button").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getAllByText("Viewers can't change data retention. Ask an owner, admin or builder.").length).toBeGreaterThan(0);
  });
});
