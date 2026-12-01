// Story 6.1, --upgrade-check: the live upgrade drill on the reference app, through Studio's own routes and MCP server.
//
//   A to preview, then promoted to production; the checks pass (landing page, health, a user signs up, signs in and
//   creates a workspace) -> Studio on release B: "upgrade available" shows the drill brick's patch -> an agent sees it in
//   deploy_plan and proposes the upgrade (apply_ops), the owner accepts, deploys preview and promotes; the checks pass,
//   the lock and the bundle are B's, and only the lock and generated files differ from A's build -> Studio on the
//   simulated major: refused by default (UPGRADE_MAJOR_REQUIRES_ACK) for the agent and the owner, and nothing is written
//   -> Studio back on B: production rolled back to A's deployment; the checks pass, the lock and the code are A's again,
//   and the user and workspace made at A are still there (no data restore).
//
// No model call (llm-gateway runs with dailyCallCap 0, checked in the deployed build), no payment, no R2.
import { diffAssembledProjects, lockOfFiles, versionChangeKind } from "../../packages/assembler/src/index.ts";
import type { Catalog, ProjectLock } from "../../packages/assembler/src/index.ts";
import { buildImportOps } from "../../packages/blueprint/src/index.ts";
import { instantiateStarterTemplateForProject } from "../../apps/studio-api/src/templates.ts";
import type { StudioApiEnv } from "../../apps/studio-api/src/index.ts";
import type { CallLine, StudioCall } from "./live-studio.ts";
import type { UpgradeReleases } from "./upgrade-drill.ts";
import { KEY_HEADER } from "../../packages/deploy/src/worker/gate.ts";
import { signInByEmailCode } from "./auth-profile-drill.ts";

/** How two versions exist in the drill, as recorded in its evidence. */
export const UPGRADE_DRILL_MECHANISM =
  "Two real releases cut by pnpm release's own code in a temporary clone of the committed HEAD (local tags only, removed after): A = HEAD, B = A plus a version-only patch release of one reference-app brick. Each release is checked out as its own source tree; Studio runs on A's catalog, then on B's, over the same Studio state, and every build is bundled with the brick sources of the release its lock names. The major is simulated: B's catalog with that brick at the next major, served by Studio but never released, built or deployed.";

/** What a release looks like to the drill (UpgradeReleases without the trees and the cleanup). */
export type DrillReleases = Pick<UpgradeReleases, "brick" | "snapshotDiff" | "migration"> & {
  a: { tag: string; catalog: Catalog; brickVersion: string; snapshot: { catalogVersion: string } };
  b: { tag: string; catalog: Catalog; brickVersion: string; snapshot: { catalogVersion: string } };
  major: { catalog: Catalog; brickVersion: string; simulated: true };
};

/** One environment's live build as Studio recorded it: its build, the lock and files of that build, and the uploaded code's hash. */
export interface EnvironmentBuild {
  buildHash: string;
  deployedRev: number | null;
  /** sha256 of the Worker bundle Studio uploaded (what runs). */
  liveCodeHash: string | null;
  versionId: string | null;
  files: Record<string, string>;
  lock: ProjectLock | null;
}

export async function readEnvironmentBuild(studio: { env: StudioApiEnv }, project: string, envName: string): Promise<EnvironmentBuild | null> {
  const row = await studio.env.STUDIO_DB.prepare(
    "SELECT e.build_hash, e.deployed_rev, e.deployed_state_json, b.files_json FROM project_environments e JOIN builds b ON b.build_hash = e.build_hash AND b.project_id = e.project_id WHERE e.project_id = ? AND e.env_name = ? LIMIT 1",
  )
    .bind(project, envName)
    .first<{ build_hash: string; deployed_rev: number | null; deployed_state_json: string | null; files_json: string }>();
  if (!row) return null;
  const files = JSON.parse(row.files_json) as Record<string, string>;
  let state: { liveCodeHash?: string; versionId?: string } = {};
  try {
    state = JSON.parse(row.deployed_state_json ?? "{}") as typeof state;
  } catch {
    state = {};
  }
  return {
    buildHash: row.build_hash,
    deployedRev: row.deployed_rev ?? null,
    liveCodeHash: state.liveCodeHash ?? null,
    versionId: state.versionId ?? null,
    files,
    lock: lockOfFiles(files),
  };
}

/** The first deployment of an environment that put this build live (the target of a rollback to it). */
export async function readDeploymentOfBuild(studio: { env: StudioApiEnv }, project: string, envName: string, buildHash: string): Promise<string | null> {
  const row = await studio.env.STUDIO_DB.prepare(
    "SELECT deploy_id FROM deployments WHERE project_id = ? AND env_name = ? AND build_hash = ? ORDER BY created_at ASC, rowid ASC LIMIT 1",
  )
    .bind(project, envName, buildHash)
    .first<{ deploy_id: string }>();
  return row?.deploy_id ?? null;
}

export type CookieClient = {
  jar: Map<string, string>;
  request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; text: string; json: Record<string, unknown>; headers?: Headers; contentType?: string }>;
};

/**
 * What the deployed app answered when a check failed: the status, Cloudflare's ray id (to find the request in the
 * account's Worker logs), and the start of the body (an app error's code and message, or Cloudflare's error page title).
 * The run's redactor hides every secret in it before it reaches a log line or the evidence.
 */
export function failedAnswer(res: { status: number; text: string; headers?: Headers; contentType?: string }): Record<string, unknown> {
  const title = /<title>([^<]{0,200})<\/title>/i.exec(res.text)?.[1];
  const cfError = /error code:?\s*(1\d{3})/i.exec(res.text)?.[1];
  return {
    status: res.status,
    cfRay: res.headers?.get("cf-ray") ?? null,
    ...(cfError ? { cloudflareError: Number(cfError) } : {}),
    ...(title ? { pageTitle: title.trim() } : {}),
    body: (title ? "" : res.text).slice(0, 600),
  };
}

export interface UpgradeDrillParams {
  /**
   * Story 6.17: the access key of a deployed environment. The reference app runs core-auth's "free" auth profile, so the
   * drill's user signs up by emailed code, read from that environment's outbox with its key (the user's client never sends it).
   */
  accessKeyFor: (envName: "preview" | "production") => string;
  /** Studio on release A (the catalog it was booted on). */
  call: StudioCall;
  /** The same Studio state served by a Studio on another catalog. */
  callOn: (catalog: Catalog) => StudioCall;
  releases: DrillReleases;
  session: string;
  orgId: string;
  project: string;
  steps: Record<string, unknown>;
  secrets: Record<string, string>;
  say: (line: string) => void;
  must: (what: string, ok: boolean, detail: unknown) => void;
  setPhase: (phase: string) => void;
  calls: CallLine[];
  workerFetch: (request: Request) => Promise<Response>;
  createCookieClient: (workerFetch: (request: Request) => Promise<Response>, origin: string) => CookieClient;
  randomHex: (bytes: number) => string;
  sleep: (ms: number) => Promise<void>;
  pollTimeoutMs: number;
  pollIntervalMs: number;
  readGeneratedSecret: () => Promise<string | null>;
  readEnvBuild: (envName: string) => Promise<EnvironmentBuild | null>;
  readDeploymentOf: (envName: string, buildHash: string) => Promise<string | null>;
  /** The llm-gateway caps the template is deployed with (dailyCallCap 0: no model call can happen). */
  llmCapsOps: Array<Record<string, unknown>>;
  /** Reads the llm-gateway caps an assembled entry bakes in. */
  llmCapsFromEntry: (entry: string) => { dailyCallCap: number } | null;
}

export async function runUpgradeDrill(p: UpgradeDrillParams): Promise<void> {
  const { session, orgId, project, must, say } = p;
  const { brick, a, b, major } = p.releases;
  const drill: Record<string, unknown> = { ran: true, brick, mechanism: UPGRADE_DRILL_MECHANISM };
  p.steps.upgrade = drill;
  const envPath = (envName: string, rest: string) => `/api/projects/${project}/environments/${envName}/${rest}`;
  const errorCode = (body: Record<string, unknown>) => (body.error as { code?: string } | undefined)?.code;
  const versionIn = (build: EnvironmentBuild | null) => build?.lock?.bricks?.find((x) => x.id === brick)?.version ?? null;

  // ---- 0. the two releases: B moves exactly the drill brick, by a patch; the major is a major over B
  p.setPhase("releases");
  drill.releases = {
    a: { tag: a.tag, catalogVersion: a.snapshot.catalogVersion, brickVersion: a.brickVersion },
    b: { tag: b.tag, catalogVersion: b.snapshot.catalogVersion, brickVersion: b.brickVersion },
    major: { brickVersion: major.brickVersion, simulated: true },
    snapshotDiff: p.releases.snapshotDiff,
  };
  must(
    "release B moves exactly the drill brick, by a patch",
    p.releases.snapshotDiff.length === 1 &&
      p.releases.snapshotDiff[0]!.id === brick &&
      p.releases.snapshotDiff[0]!.from === a.brickVersion &&
      p.releases.snapshotDiff[0]!.to === b.brickVersion &&
      versionChangeKind(a.brickVersion, b.brickVersion) === "patch",
    drill.releases,
  );
  must("the simulated major is a major over B", versionChangeKind(b.brickVersion, major.brickVersion) === "major", drill.releases);
  say(`1u. releases: A ${a.tag} (${brick} ${a.brickVersion}), B ${b.tag} (${brick} ${b.brickVersion}); simulated major ${major.brickVersion}`);

  // ---- 1. the reference app at A, generation off (dailyCallCap 0), no payment provider
  p.setPhase("blueprint");
  const template = instantiateStarterTemplateForProject("reference-ai-saas", project);
  must("the reference-ai-saas template exists", template !== null, {});
  const opsRes = await p.call(
    "POST",
    `/api/projects/${project}/ops`,
    { summary: "Live upgrade drill (story 6.1)", ops: [...buildImportOps(template!.state, undefined, "reference"), ...p.llmCapsOps] },
    session,
    orgId,
  );
  must("applying the reference-ai-saas template", opsRes.status === 200, opsRes);

  // ---- 2. A: deployed to preview by the owner, then promoted to production
  const deploy = async (call: StudioCall, envName: "preview" | "production", what: string, body: Record<string, unknown> = {}) => {
    const dep = await call("POST", envPath(envName, envName === "preview" ? "deploy" : "promote"), body, session, orgId);
    const generated = await p.readGeneratedSecret();
    if (generated) p.secrets.generatedBetterAuthSecret = generated;
    return { dep, url: String((dep.body.deployment as { url?: string } | undefined)?.url ?? "") };
  };
  const waitHealthy = async (origin: string) => {
    let status = 0;
    for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
      status = await p
        .workerFetch(new Request(`${origin}/healthz`, { redirect: "manual" }))
        .then((r) => r.status)
        .catch(() => 0);
      if (status === 200) break;
    }
    return status;
  };
  p.setPhase("deploy-a");
  const previewA = await deploy(p.call, "preview", "A");
  must("deploying A to preview", previewA.dep.status === 200 && previewA.dep.body.ok === true, previewA.dep);
  const prodA = await deploy(p.call, "production", "A");
  must("promoting A to production", prodA.dep.status === 200 && prodA.dep.body.ok === true, prodA.dep);
  must("the production deploy gave a workers.dev address", prodA.url.startsWith("https://"), { url: prodA.url });
  const origin = new URL(prodA.url).origin;
  const buildA = await p.readEnvBuild("production");
  must("production runs A's lock", versionIn(buildA) === a.brickVersion, { version: versionIn(buildA) });
  const capsA = p.llmCapsFromEntry(buildA?.files["src/index.ts"] ?? "");
  must("the deployed build runs llm-gateway with dailyCallCap 0 (no model call can happen)", capsA?.dailyCallCap === 0, { caps: capsA });

  // ---- 3. the checks at A: a user signs up and makes a workspace; the same checks then run after every change
  p.setPhase("checks-a");
  const health = await waitHealthy(origin);
  const email = `upgrade-${p.randomHex(4)}@tangebricks.test`;
  const owner = p.createCookieClient(p.workerFetch, origin);
  // Story 6.17: sign-up by emailed code (the reference app's "free" auth profile has no passwords).
  const codeSignUp = await signInByEmailCode({
    workerFetch: p.workerFetch,
    origin,
    accessKey: p.accessKeyFor("production"),
    keyHeader: KEY_HEADER,
    sleep: p.sleep,
    pollTimeoutMs: p.pollTimeoutMs,
    pollIntervalMs: p.pollIntervalMs,
    client: owner,
    email,
    name: "Upgrade Drill User",
  });
  if (codeSignUp.code) p.secrets.drillSignUpCode = codeSignUp.code;
  const signUp = codeSignUp.signIn;
  if (typeof signUp.json.token === "string" && signUp.json.token) p.secrets.drillSignUpToken = signUp.json.token;
  const workspaceName = `Upgrade drill ${p.randomHex(2)}`;
  const created = await owner.request("POST", "/api/workspaces", { name: workspaceName });
  for (const [name, value] of owner.jar) p.secrets[`drill_cookie_${name}`] = value;
  must("production /healthz at A", health === 200, { health });
  must("signing up on production at A", signUp.status === 200, failedAnswer(signUp));
  must("creating a workspace on production at A", created.status === 201, failedAnswer(created));
  /**
   * The app works and the data made at A is still there: a fresh client holding that user's session (story 6.17: the
   * session from the code sign-up; a new code per check would run into the per-address send limit) reads /auth/me and
   * lists the workspace.
   */
  const checks = async (label: string) => {
    const healthz = await waitHealthy(origin);
    const client = p.createCookieClient(p.workerFetch, origin);
    let landing: { status: number; text: string; headers?: Headers } = { status: 0, text: "" };
    for (const started = Date.now(); Date.now() - started < p.pollTimeoutMs; await p.sleep(p.pollIntervalMs)) {
      landing = await client.request("GET", "/");
      if (landing.status === 200 && landing.text.includes("<title>")) break;
    }
    for (const [name, value] of owner.jar) client.jar.set(name, value);
    const signIn = await client.request("GET", "/api/auth/me");
    for (const [name, value] of client.jar) p.secrets[`drill_cookie_${label}_${name}`] = value;
    const listed = await client.request("GET", "/api/workspaces");
    const names = ((listed.json.workspaces as Array<{ name?: string }> | undefined) ?? []).map((w) => w.name);
    const result = {
      healthz,
      landing: landing.status,
      signIn: signIn.status,
      workspaces: listed.status,
      workspaceFromAStillThere: names.includes(workspaceName),
    };
    must(
      `the checks at ${label} (health, landing page, sign-in, the workspace made at A)`,
      healthz === 200 && landing.status === 200 && signIn.status === 200 && result.workspaceFromAStillThere,
      {
        ...result,
        // the failing answer itself, for the next run's diagnosis
        ...(landing.status !== 200 ? { landingAnswer: failedAnswer(landing) } : {}),
        ...(signIn.status !== 200 ? { signInAnswer: failedAnswer(signIn) } : {}),
        ...(!result.workspaceFromAStillThere ? { workspacesAnswer: failedAnswer(listed) } : {}),
      },
    );
    return result;
  };
  drill.atA = { tag: a.tag, lockVersion: versionIn(buildA), signUp: signUp.status, workspaceCreated: created.status, checks: await checks("A") };
  say(`2u. A (${brick} ${a.brickVersion}) on preview and production; checks pass`);

  // ---- 4. Studio on release B: the deployed lock against the new catalog
  p.setPhase("upgrade-available");
  const callB = p.callOn(b.catalog);
  const available = await callB("GET", envPath("production", "upgrades"), undefined, session, orgId);
  const availBricks = (available.body.bricks as Array<Record<string, unknown>> | undefined) ?? [];
  drill.available = { status: available.status, upgradeAvailable: available.body.upgradeAvailable, highest: available.body.highest, bricks: availBricks };
  must(
    "upgrade available on production: the drill brick, A to B, a patch",
    available.status === 200 &&
      available.body.upgradeAvailable === true &&
      available.body.highest === "patch" &&
      availBricks.length === 1 &&
      availBricks[0]!.id === brick &&
      availBricks[0]!.from === a.brickVersion &&
      availBricks[0]!.to === b.brickVersion,
    drill.available,
  );
  const applyOps = ((available.body.apply as { ops?: unknown[] } | null)?.ops ?? []) as unknown[];
  must("the upgrade comes with the reviewed change that applies it", applyOps.length > 0, available.body.apply);

  // ---- 5. an agent sees it over MCP and proposes it; the owner accepts
  p.setPhase("upgrade-proposal");
  const issued = await callB(
    "POST",
    `/api/orgs/${orgId}/mcp-tokens`,
    { clientName: "tangebricks-upgrade-drill", projectId: project, scopes: ["read", "edit", "deploy"] },
    session,
  );
  must("issuing the drill agent's MCP token (read, edit, deploy)", issued.status === 201, { status: issued.status, error: issued.body.error });
  p.secrets.drillMcpToken = String(issued.body.token);
  let rpcId = 1;
  const mcpOn = (call: StudioCall) => async (name: string, args: Record<string, unknown>) => {
    const res = await call("POST", "/mcp", { jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }, p.secrets.drillMcpToken);
    const result = res.body.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { isError: result?.isError === true, json };
  };
  const mcpB = mcpOn(callB);
  const agentPlan = await mcpB("deploy_plan", { project, env: "production" });
  const agentUpgrades = (agentPlan.json.upgrades ?? {}) as { highest?: unknown; bricks?: unknown[] };
  const proposed = await mcpB("apply_ops", { project, summary: `Upgrade ${brick} ${a.brickVersion} -> ${b.brickVersion} (patch)`, ops: applyOps });
  const proposalId = typeof proposed.json.proposalId === "string" ? proposed.json.proposalId : "";
  const accepted = await callB("POST", `/api/projects/${project}/proposals/${encodeURIComponent(proposalId)}/accept`, {}, session, orgId);
  drill.proposal = {
    agentSawUpgrade: { isError: agentPlan.isError, highest: agentUpgrades.highest ?? null, bricks: agentUpgrades.bricks ?? [] },
    proposed: proposalId.length > 0,
    accepted: accepted.status,
  };
  must("the agent's deploy_plan shows the patch upgrade", !agentPlan.isError && agentUpgrades.highest === "patch", drill.proposal);
  must("the agent proposes the upgrade (a proposal, not a direct edit)", !proposed.isError && proposalId.length > 0, {
    isError: proposed.isError,
    mode: proposed.json.mode,
  });
  must("the owner accepts the upgrade proposal", accepted.status === 200, { status: accepted.status, error: accepted.body.error });

  // ---- 6. B: deployed to preview, then promoted; the checks pass, and only the lock and generated files changed
  p.setPhase("upgrade-deploy");
  const previewB = await deploy(callB, "preview", "B");
  must("deploying the upgrade to preview", previewB.dep.status === 200 && previewB.dep.body.ok === true, previewB.dep);
  must("preview runs B", versionIn(await p.readEnvBuild("preview")) === b.brickVersion, {});
  const prodB = await deploy(callB, "production", "B");
  must("promoting the upgrade to production", prodB.dep.status === 200 && prodB.dep.body.ok === true, prodB.dep);
  const buildB = await p.readEnvBuild("production");
  const diff = diffAssembledProjects(buildA!.files, buildB?.files ?? {});
  drill.upgraded = {
    tag: b.tag,
    lockVersion: versionIn(buildB),
    lockChanged: diff.lockChanged,
    bundleChanged: Boolean(buildB?.liveCodeHash && buildA?.liveCodeHash && buildB.liveCodeHash !== buildA.liveCodeHash),
    buildChanged: buildB?.buildHash !== buildA?.buildHash,
    changedFiles: diff.changed,
    handMerged: diff.handMerged,
    checks: await checks("B"),
  };
  must("production runs B's lock", versionIn(buildB) === b.brickVersion, drill.upgraded);
  must("the upgrade changed the uploaded bundle", (drill.upgraded as { bundleChanged: boolean }).bundleChanged, drill.upgraded);
  must("0 hand-merged files: only the lock and generated files differ from A's build", diff.ok && diff.lockChanged, drill.upgraded);
  say(
    `3u. upgrade proposed by the agent, accepted, preview then production: ${brick} ${b.brickVersion}; ${diff.changed.length} generated file(s) changed, 0 hand-merged; checks pass`,
  );

  // ---- 7. the simulated major: refused by default, for the agent and for the owner; nothing is written
  p.setPhase("major");
  const callC = p.callOn(major.catalog);
  const majorAvailable = await callC("GET", envPath("preview", "upgrades"), undefined, session, orgId);
  const majorOps = ((majorAvailable.body.apply as { ops?: unknown[] } | null)?.ops ?? []) as unknown[];
  const mcpC = mcpOn(callC);
  const majorProposal = await mcpC("apply_ops", { project, summary: `Upgrade ${brick} to ${major.brickVersion} (major)`, ops: majorOps });
  const majorProposalId = typeof majorProposal.json.proposalId === "string" ? majorProposal.json.proposalId : "";
  const majorAccepted = await callC("POST", `/api/projects/${project}/proposals/${encodeURIComponent(majorProposalId)}/accept`, {}, session, orgId);
  must("the major's proposal is accepted (the deploy is what refuses it)", majorAccepted.status === 200, { status: majorAccepted.status });
  const before = { preview: (await p.readEnvBuild("preview"))?.buildHash, production: (await p.readEnvBuild("production"))?.buildHash };
  const agentDeploy = await mcpC("deploy_apply", { project, env: "preview" });
  const ownerDeploy = await callC("POST", envPath("preview", "deploy"), {}, session, orgId);
  const after = { preview: (await p.readEnvBuild("preview"))?.buildHash, production: (await p.readEnvBuild("production"))?.buildHash };
  const majorWrites = p.calls.filter((c) => c.phase === "major" && c.write).length;
  const agentCode = (agentDeploy.json.error as { code?: string } | undefined)?.code ?? null;
  drill.major = {
    simulated: true,
    available: { highest: majorAvailable.body.highest, requiresAcknowledgement: majorAvailable.body.requiresAcknowledgement },
    agentDeploy: { isError: agentDeploy.isError, code: agentCode },
    ownerDeploy: { status: ownerDeploy.status, code: errorCode(ownerDeploy.body) ?? null },
    nothingDeployed: before.preview === after.preview && before.production === after.production,
    cloudflareWrites: majorWrites,
  };
  must("Studio shows the simulated major as a major needing acknowledgement", majorAvailable.body.highest === "major", drill.major);
  must(
    "the agent's deploy of the major is refused (UPGRADE_MAJOR_REQUIRES_ACK)",
    agentDeploy.isError && agentCode === "UPGRADE_MAJOR_REQUIRES_ACK",
    drill.major,
  );
  must(
    "the owner's deploy of the major is refused without acknowledgement (UPGRADE_MAJOR_REQUIRES_ACK)",
    ownerDeploy.status === 422 && errorCode(ownerDeploy.body) === "UPGRADE_MAJOR_REQUIRES_ACK",
    drill.major,
  );
  must(
    "nothing was deployed or written for the major",
    before.preview === after.preview && before.production === after.production && majorWrites === 0,
    drill.major,
  );
  say(`4u. simulated major ${brick} ${major.brickVersion}: refused for the agent and the owner (UPGRADE_MAJOR_REQUIRES_ACK); ${majorWrites} writes`);

  // ---- 8. Studio back on B: production rolled back to A's deployment (code only: no data restore)
  p.setPhase("rollback");
  const targetDeploymentId = await p.readDeploymentOf("production", buildA!.buildHash);
  must("finding A's production deployment", targetDeploymentId !== null, {});
  const rolledBack = await callB("POST", envPath("production", "rollback"), { targetDeploymentId }, session, orgId);
  must("rolling production back to A", rolledBack.status === 200 && rolledBack.body.ok !== false, { status: rolledBack.status, error: rolledBack.body.error });
  const buildR = await p.readEnvBuild("production");
  const again = await callB("GET", envPath("production", "upgrades"), undefined, session, orgId);
  drill.rollback = {
    to: a.tag,
    lockVersion: versionIn(buildR),
    sameBuildAsA: buildR?.buildHash === buildA!.buildHash,
    sameCodeAsA: Boolean(buildR?.liveCodeHash) && buildR?.liveCodeHash === buildA!.liveCodeHash,
    newWorkerVersion: Boolean(buildR?.versionId) && buildR?.versionId !== buildB?.versionId,
    dataRestored: false,
    upgradeAvailableAgain: { highest: again.body.highest, upgradeAvailable: again.body.upgradeAvailable },
    checks: await checks("rollback"),
  };
  must(
    "after the rollback production runs A's lock and build",
    versionIn(buildR) === a.brickVersion && buildR?.buildHash === buildA!.buildHash,
    drill.rollback,
  );
  must("after the rollback the uploaded code is A's again", (drill.rollback as { sameCodeAsA: boolean }).sameCodeAsA, drill.rollback);
  must("after the rollback the patch shows as available again", again.body.highest === "patch", drill.rollback);
  say(`5u. rollback: production on A (${brick} ${a.brickVersion}) again; the user and workspace made at A are still there; checks pass`);
  drill.completedAt = new Date().toISOString();
}
