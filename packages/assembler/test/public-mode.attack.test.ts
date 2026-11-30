// Story 3.1 (public app mode): attacks on the reference AI-SaaS app (core-auth identity) deployed WITHOUT the access key, in
// workerd, behind the real deploy gate in public mode. With the key gone, the identity guard is the only thing between
// the internet and the brick data, so every guarded brick route of the app is called with no session, with a forged
// session cookie, with a forged bearer token and with the stub identity's trusted header (x-test-user), and each must be
// refused with 401. The deploy's own routes (the graph Workflow trigger, the signed /__px routes, the /poc proof routes)
// and the other probes must still need the key. Nothing an attack sends may reach a write.
import { env } from "cloudflare:workers";
import { describe, expect, test, vi } from "vitest";
import type { D1Like } from "@tangebricks/sdk";
import { catalog } from "../catalog.generated.ts";
import { createGatedWorker } from "../../deploy/src/worker/gate.ts";
import { WORKFLOW_RUNS_PATH } from "../../deploy/src/worker/proof-routes.ts";
import referenceBlueprint from "../../../presets/reference-ai-saas.blueprint.json" with { type: "json" };
import { resetAndMigrate } from "./support/assembled-app.ts";
import type { App } from "./support/assembled-app.ts";

const entryLoaders = import.meta.glob("../../../out/reference-ai-saas/src/index.ts") as Record<string, () => Promise<{ default: App }>>;
const app = (await Object.values(entryLoaders)[0]?.())?.default;
const sql = import.meta.glob("../../../out/reference-ai-saas/migrations/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const db = env.DB as unknown as D1Like;
const KEY = "public-attack-access-key-0123456789";

const extra = vi.fn(async () => new Response("deploy route", { status: 202 }));
const worker = createGatedWorker({ app: { fetch: (r: Request, e: unknown) => app!.fetch(r, e) }, demoHtml: "", extra, publicMode: true });
const ORIGIN = "https://public.example";
const send = (method: string, path: string, headers: Record<string, string> = {}) =>
  worker.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { origin: ORIGIN, ...(method === "GET" ? {} : { "content-type": "application/json" }), ...headers },
      ...(method === "GET" ? {} : { body: "{}" }),
    }),
    { ...env, POC_ACCESS_KEY: KEY },
    {},
  );

/** Every guarded path of the reference app's bricks (the routes that act inside a workspace), as concrete paths. */
function guardedPaths(): string[] {
  const entity = referenceBlueprint.entities[0]!.name;
  const out = new Set<string>();
  for (const entry of referenceBlueprint.bricks) {
    // A brick is its id, or { id, config } when the template sets its settings (llm-gateway, story 3.5).
    const id = typeof entry === "string" ? entry : entry.id;
    for (const route of catalog.bricks[id]!.manifest.worker.routes) {
      for (const raw of route.guardPaths) {
        const path = raw
          .replaceAll("{entity}", entity)
          .replace(/\/\*$/, "/probe")
          .replace(/:[A-Za-z]+/g, "x");
        out.add(path);
      }
    }
  }
  return [...out].sort();
}

const ATTACKS: Array<[string, Record<string, string>]> = [
  ["no session", {}],
  ["a forged session cookie", { cookie: "better-auth.session_token=forged.forged" }],
  ["a forged bearer token", { authorization: "Bearer forged-token-that-does-not-exist" }],
  ["the stub identity's trusted header", { "x-test-user": "alice", "x-workspace-id": "ws_any" }],
];

describe("public mode: the identity guard refuses every brick data route without a real session", () => {
  test("every guarded route, every attack, GET and POST: 401, and no workspace row is written", async () => {
    expect(app, "out/reference-ai-saas was assembled by the global setup").toBeDefined();
    await resetAndMigrate(db, sql);
    const paths = guardedPaths();
    expect(paths.length).toBeGreaterThan(5);
    const leaks: string[] = [];
    for (const path of paths) {
      for (const [label, headers] of ATTACKS) {
        for (const method of ["GET", "POST"]) {
          const res = await send(method, path, headers);
          if (res.status !== 401) leaks.push(`${method} ${path} with ${label}: ${res.status}`);
        }
      }
    }
    expect(leaks).toEqual([]);
    for (const [label, headers] of ATTACKS) expect((await send("POST", "/api/workspaces", headers)).status, label).toBe(401);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM mw_workspaces").first<{ n: number }>())?.n).toBe(0);
  });

  test("the deploy's routes and the other probes need the key in public mode, whatever else is sent", async () => {
    const paths: Array<[string, string]> = [
      ["POST", WORKFLOW_RUNS_PATH],
      ["GET", "/__px/events"],
      ["GET", "/__px/logs"],
      ["GET", "/__px/data/workspaces"],
      ["POST", "/__px/rehearse"],
      ["POST", "/__px/probe/start"],
      ["GET", "/poc/wallet"],
      ["GET", "/readyz"],
      ["GET", "/openapi.json"],
      ["GET", "/demo"],
    ];
    for (const [method, path] of paths) {
      for (const [label, headers] of [...ATTACKS, ["a wrong key", { "x-poc-key": "wrong-key-0123456789abcdef" }] as [string, Record<string, string>]]) {
        expect((await send(method, path, headers)).status, `${method} ${path} with ${label}`).toBe(401);
      }
    }
    expect(extra).not.toHaveBeenCalled();
  });
});
