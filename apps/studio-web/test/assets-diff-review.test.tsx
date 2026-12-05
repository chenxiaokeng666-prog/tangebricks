import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { computeSemanticDiff } from "@tangebricks/blueprint";
import type { BlueprintState, ProposalRecord } from "@tangebricks/blueprint";
import { HistoryAndLedgerView } from "../src/components/HistoryAndLedgerView.tsx";
import { PendingApprovals } from "../src/components/PendingApprovals.tsx";
import { approvalsListKey } from "../src/data/approvals.ts";
import { ProposalReviewBar } from "../src/components/ProposalReviewBar.tsx";
import { useStudioStore } from "../src/store.ts";

// Story 3.1: a change to the public page files (static assets, served without the access key) must be visible to the
// person who approves it: every file with its size and hash, the changed lines, and a banner asking for a code review.

/** Story 8.3: renders the approvals bar over a query client that already holds the project's pending approvals. */
function renderPendingApprovals(approvals: unknown[]) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  useStudioStore.setState({ activeProjectId: "acme-saas" });
  client.setQueryData(approvalsListKey("acme-saas", "pending"), approvals);
  return render(
    <QueryClientProvider client={client}>
      <PendingApprovals />
    </QueryClientProvider>,
  );
}

const BASE: BlueprintState = {
  project: "ref-app",
  identity: "core-auth",
  bricks: [
    { id: "core-auth", config: {} },
    { id: "multi-workspace", config: {} },
  ],
  entities: [],
  workflows: [],
  secretRefs: [],
  metadata: {},
  assets: { "index.html": "<!doctype html>\n<h1>Welcome</h1>", "app.js": "console.log('hi')" },
};
const NEXT_ASSETS = { "index.html": "<!doctype html>\n<h1>Welcome</h1>\n<script src=/evil.js></script>", "evil.js": "steal(document.cookie)" };

function proposal(): ProposalRecord {
  const proposedState = { ...BASE, assets: NEXT_ASSETS };
  return {
    proposalId: "prop_assets_1",
    project: "ref-app",
    baseRev: 3,
    actor: { type: "agent", id: "agent:claude-code", client: "claude-code" },
    ops: [{ opId: "op-assets", type: "set_assets", assets: NEXT_ASSETS }],
    summary: "Update the landing page",
    status: "pending",
    diff: computeSemanticDiff(BASE, proposedState),
    proposedState,
    proposedReadiness: { ready: true, needs: [] } as unknown as ProposalRecord["proposedReadiness"],
    createdAt: "2026-11-29T00:00:00.000Z",
  };
}

describe("story 3.1: the public page files in review", () => {
  beforeEach(() => {
    useStudioStore.getState().resetStore({
      user: { id: "usr_alice", email: "alice@example.com", name: "Alice" },
      orgs: [{ id: "org_1", slug: "acme", name: "Acme Org", role: "owner" }],
      activeOrgId: "org_1",
      activeProjectId: "ref-app",
      projectState: BASE,
      proposals: [proposal()],
    });
  });
  afterEach(() => cleanup());

  test("a proposal that changes the assets shows the banner, every file, and the changed lines", () => {
    useStudioStore.getState().startProposalReview("prop_assets_1");
    render(<ProposalReviewBar />);
    const section = screen.getByTestId("diff-section-assets");
    expect(within(section).getByRole("alert").textContent).toContain("Public page files change — review the code");
    expect(within(section).getByTestId("asset-added-evil.js").textContent).toContain("evil.js");
    expect(within(section).getByTestId("asset-added-evil.js").textContent).toContain("+steal(document.cookie)");
    expect(within(section).getByTestId("asset-removed-app.js").textContent).toMatch(/- app\.js \(\d+ B, sha256 [0-9a-f]{12}\)/);
    const changed = within(section).getByTestId("asset-changed-index.html");
    expect(changed.textContent).toMatch(/sha256 [0-9a-f]{12} → [0-9a-f]{12}/);
    const lines = within(changed)
      .getAllByTestId("assets-diff-line")
      .map((l) => l.textContent);
    expect(lines).toContain("+<script src=/evil.js></script>");
    expect(lines).toContain(" <h1>Welcome</h1>");
    // each diff block is a focusable, labelled region (keyboard scrolling)
    expect(within(changed).getByLabelText("Changes to index.html").getAttribute("tabindex")).toBe("0");
  });

  test("a revision diff shows the same section; a diff without asset changes shows none", async () => {
    const revision = {
      revision: 4,
      parentRevision: 3,
      author: { type: "agent", id: "agent:claude-code", client: "claude-code" },
      summary: "Update the landing page",
      semanticHash: "hash_r4",
      createdAt: "2026-11-29T00:00:00.000Z",
      ops: [{ opId: "op-assets", type: "set_assets", assets: NEXT_ASSETS }],
    };
    useStudioStore.setState({ revisions: [revision] as unknown as ReturnType<typeof useStudioStore.getState>["revisions"] });
    render(<HistoryAndLedgerView initialDiff={proposal().diff} />);
    fireEvent.click(screen.getAllByTestId("view-diff-rev-4")[0]!);
    await waitFor(() => expect(screen.getByTestId("asset-changed-index.html")).toBeTruthy());
    expect(screen.getByTestId("assets-review-banner").textContent).toContain("review the code");
    cleanup();
    render(<HistoryAndLedgerView initialDiff={computeSemanticDiff(BASE, BASE)} />);
    fireEvent.click(screen.getAllByTestId("view-diff-rev-4")[0]!);
    await waitFor(() => expect(screen.getByTestId("semantic-diff-viewer")).toBeTruthy());
    expect(screen.queryByTestId("diff-section-assets")).toBeNull();
  });

  test("an approval summary lists the public files and asks for a code review", () => {
    renderPendingApprovals([
      {
        id: "apr_1",
        action: "import",
        status: "pending",
        blueprintRev: 3,
        createdAt: new Date().toISOString(),
        requestedBy: { tokenId: "tok_1", clientName: "claude-code" },
        summary: {
          mode: "replace",
          diff: {
            isEmpty: false,
            assets: {
              added: [{ path: "evil.js", size: 22, sha256: "a".repeat(64) }],
              removed: [],
              changed: [{ path: "index.html", size: 70, before: "b".repeat(64), after: "c".repeat(64) }],
              requiresHumanApproval: true,
            },
          },
        },
      },
    ]);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Public page files change — review the code");
    expect(text).toContain("public file +evil.js");
    expect(text).toContain("public file ~index.html");
  });
});
