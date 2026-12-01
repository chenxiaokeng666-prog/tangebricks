// Story 6.4, --rollback-check: the live drill of honest rollback on the reference app, through Studio's own routes.
//
//   A deployed to preview and promoted to production; a user signs up and makes a workspace (the row written before the
//   bookmark) -> Studio on release B (A plus a minor release of the drill brick that adds one additive migration: a
//   nullable column): the owner applies the upgrade, deploys preview and promotes. Production's deploy takes the D1 Time
//   Travel bookmark before B's migration runs. The column is there, and a second workspace is made (the row written after
//   the bookmark) ->
//   (a) code rollback to A (the default): the plan says the data is kept and that older code runs on the newer, additive
//       schema; afterwards production runs A's lock and code, both workspaces are still there, the column is still there,
//       and no restore call was sent;
//   an agent asks for the data restore over MCP: refused with APPROVAL_REQUIRED, the message states the loss window, and
//   nothing is written;
//   (b) the owner's opt-in data restore to the bookmark: the plan shows the loss window; without the typed confirmation it
//       is refused with nothing written; with it, D1 goes back to the bookmark: the workspace written after it is gone, the
//       one written before it is still there, and so is the column's absence (the schema is A's again).
//
// No model call (llm-gateway runs with dailyCallCap 0, checked in the deployed build), no payment, no R2. Two D1 databases
// (preview and production), torn down by the caller.
import { versionChangeKind } from "../../packages/assembler/src/index.ts";
import { buildImportOps } from "../../packages/blueprint/src/index.ts";
import { instantiateStarterTemplateForProject } from "../../apps/studio-api/src/templates.ts";
import type { CallLine, StudioCall } from "./live-studio.ts";
import type { CookieClient, DrillReleases, EnvironmentBuild } from "./upgrade-drill-run.ts";
import { failedAnswer } from "./upgrade-drill-run.ts";
import { KEY_HEADER } from "../../packages/deploy/src/worker/gate.ts";
import { signInByEmailCode } from "./auth-profile-drill.ts";

/** How the drill's two versions exist, as recorded in its evidence. */
export const ROLLBACK_DRILL_MECHANISM =
  "Two real releases cut by pnpm release's own code in a temporary clone of the committed HEAD (local tags only, removed after): A = HEAD, B = A plus a minor release of one reference-app brick that adds one additive migration (a nullable column; a test-only fixture patch cut in the clone, never released). Studio runs on A's catalog, then on B's, over the same Studio state; every build is bundled with the brick sources of the release its lock names. Production's promotion of B takes the D1 Time Travel bookmark before B's migration runs.";

export interface RollbackDrillParams {
  /**
   * Story 6.17: the access key of a deployed environment. The reference app runs core-auth's "free" auth profile, so the
   * drill's user signs up by emailed code, read from that environment's outbox with its key (the user's client never sends it).
   */
  accessKeyFor: (envName: "preview" | "production") => string;
  /** Studio on release A (the catalog it was booted on). */
  call: StudioCall;
  /** The same Studio state served by a Studio on another catalog. */
  callOn: (catalog: DrillReleases["a"]["catalog"]) => StudioCall;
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
  /** Read-only SELECTs on the production database over Cloudflare's REST API (through the run's guard). */
  queryProductionDatabase: (statements: Array<{ sql: string; params?: unknown[] }>) => Promise<Array<{ results: Array<Record<string, unknown>> }>>;
  /** The llm-gateway caps the template is deployed with (dailyCallCap 0: no model call can happen). */
  llmCapsOps: Array<Record<string, unknown>>;
  /** Reads the llm-gateway caps an assembled entry bakes in. */
  llmCapsFromEntry: (entry: string) => { dailyCallCap: number } | null;
}

type Review = {
  kind?: string;
  dataKept?: boolean;
  summary?: string;
  schema?: { codeOnlyAllowed?: boolean; migrationsSinceTarget?: Array<{ name: string; additive: boolean }>; note?: string };
  dataRestore?: { available?: boolean; takenAt?: string; ago?: string; lossWindow?: string; reason?: string };
};

/** The plain sentence a data restore's plan must show (its loss window). */
export const LOSS_WINDOW_PATTERN = /^Restoring data loses every write made since \d\d:\d\d UTC on \d{4}-\d\d-\d\d \(.+ ago\)\.$/;

export async function runRollbackDrill(p: RollbackDrillParams): Promise<void> {
  const { session, orgId, project, must, say } = p;
  const { brick, a, b } = p.releases;
  const migration = p.releases.migration;
  const drill: Record<string, unknown> = { ran: true, brick, mechanism: ROLLBACK_DRILL_MECHANISM };
  p.steps.rollback = drill;
  const envPath = (envName: string, rest: string) => `/api/projects/${project}/environments/${envName}/${rest}`;
  const errorCode = (body: Record<string, unknown>) => (body.error as { code?: string } | undefined)?.code;
  const versionIn = (build: EnvironmentBuild | null) => build?.lock?.bricks?.find((x) => x.id === brick)?.version ?? null;
  const writesIn = (phase: string) => p.calls.filter((c) => c.phase === phase && c.write).length;
  const restoreCallsIn = (phase: string) => p.calls.filter((c) => c.phase === phase && c.method === "POST" && /\/time_travel\/restore/.test(c.path)).length;

  // ---- 0. the releases: B moves exactly the drill brick, by a minor, and adds exactly the drill's additive migration
  p.setPhase("releases");
  const migrationsOf = (catalog: DrillReleases["a"]["catalog"]) => catalog.bricks[brick]?.manifest.migrations ?? [];
  drill.releases = {
    a: { tag: a.tag, catalogVersion: a.snapshot.catalogVersion, brickVersion: a.brickVersion },
    b: { tag: b.tag, catalogVersion: b.snapshot.catalogVersion, brickVersion: b.brickVersion },
    migration: migration ? { file: migration.file, table: migration.table, column: migration.column } : null,
    snapshotDiff: p.releases.snapshotDiff,
  };
  must("release B adds the drill's migration (a fixture patch cut in the clone)", migration !== undefined, drill.releases);
  must(
    "release B moves exactly the drill brick, by a minor, and adds exactly the drill's migration",
    p.releases.snapshotDiff.length === 1 &&
      p.releases.snapshotDiff[0]!.id === brick &&
      versionChangeKind(a.brickVersion, b.brickVersion) === "minor" &&
      !migrationsOf(a.catalog).includes(migration!.file) &&
      migrationsOf(b.catalog).join("\n") === [...migrationsOf(a.catalog), migration!.file].join("\n"),
    drill.releases,
  );
  say(`1r. releases: A ${a.tag} (${brick} ${a.brickVersion}), B ${b.tag} (${brick} ${b.brickVersion}, adds ${migration!.file})`);

  // ---- 1. the reference app at A, generation off (dailyCallCap 0), no payment provider
  p.setPhase("blueprint");
  const template = instantiateStarterTemplateForProject("reference-ai-saas", project);
  must("the reference-ai-saas template exists", template !== null, {});
  const opsRes = await p.call(
    "POST",
    `/api/projects/${project}/ops`,
    { summary: "Live rollback drill (story 6.4)", ops: [...buildImportOps(template!.state, undefined, "reference"), ...p.llmCapsOps] },
    session,
    orgId,
  );
  must("applying the reference-ai-saas template", opsRes.status === 200, opsRes);

  const deploy = async (call: StudioCall, envName: "preview" | "production") => {
    const dep = await call("POST", envPath(envName, envName === "preview" ? "deploy" : "promote"), {}, session, orgId);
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

  // ---- 2. A on preview, then production
  p.setPhase("deploy-a");
  const previewA = await deploy(p.call, "preview");
  must("deploying A to preview", previewA.dep.status === 200 && previewA.dep.body.ok === true, previewA.dep);
  const prodA = await deploy(p.call, "production");
  must("promoting A to production", prodA.dep.status === 200 && prodA.dep.body.ok === true, prodA.dep);
  must("the production deploy gave a workers.dev address", prodA.url.startsWith("https://"), { url: prodA.url });
  const origin = new URL(prodA.url).origin;
  const buildA = await p.readEnvBuild("production");
  must("production runs A's lock", versionIn(buildA) === a.brickVersion, { version: versionIn(buildA) });
  const capsA = p.llmCapsFromEntry(buildA?.files["src/index.ts"] ?? "");
  must("the deployed build runs llm-gateway with dailyCallCap 0 (no model call can happen)", capsA?.dailyCallCap === 0, { caps: capsA });

  // ---- 3. at A: a user signs up and writes the first row (a workspace), before any bookmark
  p.setPhase("row-before");
  const health = await waitHealthy(origin);
  must("production /healthz at A", health === 200, { health });
  const email = `rollback-${p.randomHex(4)}@tangebricks.test`;
  const owner = p.createCookieClient(p.workerFetch, origin);
  // Story 6.17: sign-up by emailed code (the reference app's "free" auth profile has no passwords). The session it makes is
  // written before the bookmark, so it survives the data restore; the checks below reuse it.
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
    name: "Rollback Drill User",
  });
  if (codeSignUp.code) p.secrets.drillSignUpCode = codeSignUp.code;
  const signUp = codeSignUp.signIn;
  if (typeof signUp.json.token === "string" && signUp.json.token) p.secrets.drillSignUpToken = signUp.json.token;
  must("signing up on production at A", signUp.status === 200, failedAnswer(signUp));
  const before = `Before bookmark ${p.randomHex(2)}`;
  const created = await owner.request("POST", "/api/workspaces", { name: before });
  for (const [name, value] of owner.jar) p.secrets[`drill_cookie_${name}`] = value;
  must("writing the row before the bookmark (a workspace) on production at A", created.status === 201, failedAnswer(created));

  /** The schema as the production database has it: does the drill's column exist? (A read-only SELECT over REST.) */
  const columnPresent = async () => {
    const [res] = await p.queryProductionDatabase([{ sql: "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", params: [migration!.table] }]);
    const ddl = String(res?.results?.[0]?.sql ?? "");
    return new RegExp(`\\b${migration!.column}\\b`).test(ddl);
  };
  /**
   * The app works and holds exactly the expected rows: a fresh client holding the drill's user session (story 6.17: from
   * the code sign-up) reads /auth/me and lists the workspaces. Polled: right after a restore, D1 may still be finishing it.
   */
  let checkCount = 0;
  const checks = async (label: string, expect: { present: string[]; absent: string[] }) => {
    let result: Record<string, unknown> = {};
    let ok = false;
    for (const started = Date.now(); ; await p.sleep(p.pollIntervalMs)) {
      const healthz = await waitHealthy(origin);
      const client = p.createCookieClient(p.workerFetch, origin);
      const landing = await client.request("GET", "/");
      for (const [name, value] of owner.jar) client.jar.set(name, value);
      const signIn = await client.request("GET", "/api/auth/me");
      for (const [name, value] of client.jar) p.secrets[`drill_cookie_${label}_${checkCount}_${name}`] = value;
      checkCount += 1;
      const listed = await client.request("GET", "/api/workspaces");
      const names = ((listed.json.workspaces as Array<{ name?: string }> | undefined) ?? []).map((w) => String(w.name));
      result = {
        healthz,
        landing: landing.status,
        signIn: signIn.status,
        workspaces: listed.status,
        present: Object.fromEntries(expect.present.map((n) => [n === before ? "before" : "after", names.includes(n)])),
        absent: Object.fromEntries(expect.absent.map((n) => [n === before ? "before" : "after", !names.includes(n)])),
        ...(signIn.status !== 200 ? { signInAnswer: failedAnswer(signIn) } : {}),
        ...(listed.status !== 200 ? { workspacesAnswer: failedAnswer(listed) } : {}),
      };
      ok =
        healthz === 200 &&
        landing.status === 200 &&
        signIn.status === 200 &&
        listed.status === 200 &&
        expect.present.every((n) => names.includes(n)) &&
        expect.absent.every((n) => !names.includes(n));
      if (ok || Date.now() - started >= p.pollTimeoutMs) break;
    }
    must(`the checks at ${label} (health, landing page, sign-in, the expected rows)`, ok, result);
    return result;
  };
  drill.atA = { tag: a.tag, lockVersion: versionIn(buildA), signUp: signUp.status, rowBefore: created.status, columnPresent: await columnPresent() };
  must("at A the drill's column does not exist yet", (drill.atA as { columnPresent: boolean }).columnPresent === false, drill.atA);
  say(`2r. A (${brick} ${a.brickVersion}) on preview and production; the row before the bookmark is written`);

  // ---- 4. Studio on B: the owner applies the upgrade, deploys preview and promotes (the bookmark, then B's migration)
  p.setPhase("upgrade");
  const callB = p.callOn(b.catalog);
  const available = await callB("GET", envPath("production", "upgrades"), undefined, session, orgId);
  const applyOps = ((available.body.apply as { ops?: unknown[] } | null)?.ops ?? []) as unknown[];
  must(
    "upgrade available on production: the drill brick, A to B, a minor",
    available.status === 200 && available.body.highest === "minor" && applyOps.length > 0,
    { status: available.status, highest: available.body.highest, bricks: available.body.bricks },
  );
  const applied = await callB("POST", `/api/projects/${project}/ops`, { summary: `Upgrade ${brick} to ${b.brickVersion}`, ops: applyOps }, session, orgId);
  must("the owner applies the upgrade", applied.status === 200, { status: applied.status, error: applied.body.error });
  const previewB = await deploy(callB, "preview");
  must("deploying B to preview", previewB.dep.status === 200 && previewB.dep.body.ok === true, previewB.dep);
  const prodB = await deploy(callB, "production");
  must("promoting B to production", prodB.dep.status === 200 && prodB.dep.body.ok === true, prodB.dep);
  const buildB = await p.readEnvBuild("production");
  must("production runs B's lock", versionIn(buildB) === b.brickVersion, { version: versionIn(buildB) });
  const columnAtB = await columnPresent();
  must("B's migration added the drill's column on production", columnAtB, { table: migration!.table, column: migration!.column });

  // ---- 5. at B: the row written after the bookmark
  p.setPhase("row-after");
  const writer = p.createCookieClient(p.workerFetch, origin);
  for (const [name, value] of owner.jar) writer.jar.set(name, value);
  const signInB = await writer.request("GET", "/api/auth/me");
  const after = `After bookmark ${p.randomHex(2)}`;
  const createdAfter = await writer.request("POST", "/api/workspaces", { name: after });
  for (const [name, value] of writer.jar) p.secrets[`drill_cookie_b_${name}`] = value;
  must(
    "writing the row after the bookmark (a workspace) on production at B",
    signInB.status === 200 && createdAfter.status === 201,
    failedAnswer(createdAfter),
  );
  drill.atB = {
    tag: b.tag,
    lockVersion: versionIn(buildB),
    columnPresent: columnAtB,
    rowAfter: createdAfter.status,
    checks: await checks("B", { present: [before, after], absent: [] }),
  };
  say(`3r. B (${brick} ${b.brickVersion}, ${migration!.file}) on preview and production; the row after the bookmark is written`);

  const targetDeploymentId = await p.readDeploymentOf("production", buildA!.buildHash);
  must("finding A's production deployment", targetDeploymentId !== null, {});

  // ---- 6. (a) code rollback (the default): the plan says the data is kept; afterwards both rows and the column remain
  p.setPhase("code-rollback");
  const codePlan = await callB("POST", envPath("production", "rollback"), { targetDeploymentId, dryRun: true }, session, orgId);
  const codeReview = (codePlan.body.rollback ?? {}) as Review;
  must(
    "the code rollback's plan: code only, the data is kept, older code runs on the newer additive schema",
    codePlan.status === 200 &&
      codeReview.kind === "code" &&
      codeReview.dataKept === true &&
      codeReview.schema?.codeOnlyAllowed === true &&
      (codeReview.schema?.migrationsSinceTarget ?? []).some((m) => m.name.endsWith(migration!.file.replace(/^migrations\//, "")) && m.additive) &&
      /older code runs on the current schema/.test(codeReview.schema?.note ?? ""),
    { status: codePlan.status, rollback: codeReview, error: codePlan.body.error },
  );
  const rolledBack = await callB("POST", envPath("production", "rollback"), { targetDeploymentId }, session, orgId);
  must("rolling production's code back to A", rolledBack.status === 200 && rolledBack.body.ok !== false, {
    status: rolledBack.status,
    error: rolledBack.body.error,
  });
  const buildR = await p.readEnvBuild("production");
  drill.codeRollback = {
    plan: { kind: codeReview.kind, dataKept: codeReview.dataKept, summary: codeReview.summary, note: codeReview.schema?.note },
    lockVersion: versionIn(buildR),
    sameBuildAsA: buildR?.buildHash === buildA!.buildHash,
    sameCodeAsA: Boolean(buildR?.liveCodeHash) && buildR?.liveCodeHash === buildA!.liveCodeHash,
    restoreCalls: restoreCallsIn("code-rollback"),
    columnStillPresent: await columnPresent(),
    checks: await checks("code rollback", { present: [before, after], absent: [] }),
  };
  must(
    "after the code rollback production runs A's lock, build and code",
    versionIn(buildR) === a.brickVersion && buildR?.buildHash === buildA!.buildHash && (drill.codeRollback as { sameCodeAsA: boolean }).sameCodeAsA,
    drill.codeRollback,
  );
  must("the code rollback sent no data restore", restoreCallsIn("code-rollback") === 0, drill.codeRollback);
  must(
    "after the code rollback the newer column is still there (older code runs on the newer schema)",
    (drill.codeRollback as { columnStillPresent: boolean }).columnStillPresent,
    drill.codeRollback,
  );
  say("4r. code rollback to A: both rows and the newer column are still there; no restore call; checks pass");

  /**
   * Story 6.4 review: a forward deploy after a rollback (production promoted again from preview, which is on B): it must
   * run, B's migration must have run exactly as the database needs (not again after the code rollback, again after the
   * restore), and the expected rows must be there.
   */
  const forward = async (label: string, expectRows: { present: string[]; absent: string[] }) => {
    const promoted = await deploy(callB, "production");
    const build = await p.readEnvBuild("production");
    const result = {
      status: promoted.dep.status,
      error: (promoted.dep.body.error as { code?: string } | undefined)?.code ?? null,
      lockVersion: versionIn(build),
      columnPresent: await columnPresent(),
      checks: await checks(label, expectRows),
    };
    must(
      `the forward deploy ${label}: production promoted to B again, with B's column`,
      promoted.dep.status === 200 && promoted.dep.body.ok === true && result.lockVersion === b.brickVersion && result.columnPresent,
      result,
    );
    return result;
  };
  p.setPhase("forward-after-code-rollback");
  drill.forwardAfterCodeRollback = await forward("after the code rollback", { present: [before, after], absent: [] });
  say("4r'. forward deploy after the code rollback: B again, its migration not run twice; both rows; checks pass");

  // ---- 7. an agent asks for the data restore: the owner's approval is required, and it states the loss window
  p.setPhase("agent-restore");
  const issued = await callB(
    "POST",
    `/api/orgs/${orgId}/mcp-tokens`,
    { clientName: "tangebricks-rollback-drill", projectId: project, scopes: ["read", "edit", "deploy"] },
    session,
  );
  must("issuing the drill agent's MCP token (read, edit, deploy)", issued.status === 201, { status: issued.status, error: issued.body.error });
  p.secrets.drillMcpToken = String(issued.body.token);
  const agentAnswer = await callB(
    "POST",
    "/mcp",
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "deploy_apply", arguments: { project, env: "production", rollbackTo: targetDeploymentId, restoreData: true } },
    },
    p.secrets.drillMcpToken,
  );
  const agentResult = agentAnswer.body.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
  let agentJson: { error?: { code?: string; message?: string } } = {};
  try {
    agentJson = JSON.parse(agentResult?.content?.[0]?.text ?? "{}") as typeof agentJson;
  } catch {
    agentJson = {};
  }
  drill.agentRestore = {
    isError: agentResult?.isError === true,
    code: agentJson.error?.code ?? null,
    statesLossWindow: /Restoring data loses every write made since/.test(agentJson.error?.message ?? ""),
    writes: writesIn("agent-restore"),
  };
  must(
    "an agent's data restore waits for the owner's approval, which states the loss window; nothing is written",
    agentResult?.isError === true &&
      agentJson.error?.code === "APPROVAL_REQUIRED" &&
      (drill.agentRestore as { statesLossWindow: boolean }).statesLossWindow &&
      writesIn("agent-restore") === 0,
    drill.agentRestore,
  );
  say("5r. the agent's data restore: APPROVAL_REQUIRED, the loss window stated, nothing written");

  // ---- 8. (b) the owner's opt-in data restore: the plan shows the loss window; the typed confirmation is required
  p.setPhase("data-restore-plan");
  const dataPlan = await callB("POST", envPath("production", "rollback"), { targetDeploymentId, dryRun: true, restoreData: true }, session, orgId);
  const dataReview = (dataPlan.body.rollback ?? {}) as Review;
  must(
    "the data restore's plan shows the loss window: the bookmark's time, how long ago, in plain words",
    dataPlan.status === 200 &&
      dataReview.kind === "code_and_data" &&
      dataReview.dataKept === false &&
      dataReview.dataRestore?.available === true &&
      LOSS_WINDOW_PATTERN.test(dataReview.dataRestore?.lossWindow ?? ""),
    { status: dataPlan.status, rollback: dataReview, error: dataPlan.body.error },
  );
  const unconfirmed = await callB("POST", envPath("production", "rollback"), { targetDeploymentId, restoreData: true }, session, orgId);
  must(
    "without the typed confirmation the data restore is refused (DATA_RESTORE_CONFIRMATION_REQUIRED) and nothing is written",
    unconfirmed.status === 422 && errorCode(unconfirmed.body) === "DATA_RESTORE_CONFIRMATION_REQUIRED" && writesIn("data-restore-plan") === 0,
    { status: unconfirmed.status, code: errorCode(unconfirmed.body), writes: writesIn("data-restore-plan") },
  );

  p.setPhase("data-restore");
  const restored = await callB(
    "POST",
    envPath("production", "rollback"),
    { targetDeploymentId, restoreData: true, confirmDataLoss: "production" },
    session,
    orgId,
  );
  const restoredData = (restored.body.restoreData ?? {}) as { restored?: boolean };
  must("restoring production's data to the bookmark", restored.status === 200 && restoredData.restored === true, {
    status: restored.status,
    error: restored.body.error,
  });
  const buildD = await p.readEnvBuild("production");
  drill.dataRestore = {
    plan: { kind: dataReview.kind, dataKept: dataReview.dataKept, takenAt: dataReview.dataRestore?.takenAt, lossWindow: dataReview.dataRestore?.lossWindow },
    unconfirmed: { status: unconfirmed.status, code: errorCode(unconfirmed.body) ?? null },
    restored: restoredData.restored === true,
    restoreCalls: restoreCallsIn("data-restore"),
    lockVersion: versionIn(buildD),
    columnGone: !(await columnPresent()),
    checks: await checks("data restore", { present: [before], absent: [after] }),
  };
  must("one data restore call was sent", restoreCallsIn("data-restore") === 1, drill.dataRestore);
  must(
    "after the data restore the schema is A's again (the newer column is gone)",
    (drill.dataRestore as { columnGone: boolean }).columnGone,
    drill.dataRestore,
  );
  must("after the data restore production runs A's lock", versionIn(buildD) === a.brickVersion, drill.dataRestore);
  say("6r. data restore to the bookmark: the row written after it is gone, the row before it remains; checks pass");

  // ---- 9. a rollback back to B's deployment now: refused (B's migration is not in the database); nothing is written
  p.setPhase("roll-forward-refused");
  const bDeploymentId = await p.readDeploymentOf("production", buildB!.buildHash);
  const rollForward = await callB("POST", envPath("production", "rollback"), { targetDeploymentId: bDeploymentId }, session, orgId);
  drill.rollForwardRefused = {
    status: rollForward.status,
    code: errorCode(rollForward.body) ?? null,
    writes: writesIn("roll-forward-refused"),
  };
  must(
    "a rollback to B after the restore is refused (ROLLBACK_TARGET_NEEDS_MIGRATIONS) with nothing written: B is deployed forward instead",
    rollForward.status === 422 && errorCode(rollForward.body) === "ROLLBACK_TARGET_NEEDS_MIGRATIONS" && writesIn("roll-forward-refused") === 0,
    drill.rollForwardRefused,
  );

  // ---- 10. the forward deploy after the restore runs B's migration again (the record says it is not there)
  p.setPhase("forward-after-restore");
  drill.forwardAfterRestore = await forward("after the restore", { present: [before], absent: [after] });
  say("7r. after the restore: a rollback to B is refused; the forward deploy runs B's migration again; checks pass");
  drill.completedAt = new Date().toISOString();
}
