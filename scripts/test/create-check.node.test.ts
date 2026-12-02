// Story 4.4: `pnpm create:check` and the create live drill, offline. The helpers run on small hand-made inputs; the live
// drill runs against the fake Cloudflare with the real deploy script (packages/create/template/scripts/deploy.mjs) driving
// a stand-in wrangler that talks HTTP to the run's real proxy, so every request goes through the proxy, the guard and the
// ledger as the real one would. What this does not prove: that real npm installs the app and that the real wrangler and
// Cloudflare accept it; `pnpm create:check` (CI's create job) and `node scripts/create-live.ts` settle those.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import { createFakeCloudflare } from "../../packages/deploy/test/support/fake-cloudflare.ts";
import { STUDIO_TEST_NAME_POLICY, memoryStore, openLedger } from "../../packages/deploy/src/provisioner/index.ts";
import { createTarballProblems, createdAppProblems, stepsProblems, templateVersionProblems, waitFor200 } from "../lib/create-check.ts";
import { runCreateLive } from "../lib/create-live.ts";
import { createGuardedFetch } from "../lib/live-studio.ts";
import type { CreateLiveDeps } from "../lib/create-live.ts";
import { runRegistryTeardown } from "../lib/registry-live.ts";
import type { ToolRun } from "../lib/registry-live.ts";
import { readTarball } from "../lib/registry-tracer.ts";

// The app's deploy script is plain Node with no types (each created app gets only that file): loaded by URL, typed here.
const { deploy } = (await import(new URL("../../packages/create/template/scripts/deploy.mjs", import.meta.url).href)) as {
  deploy: (deps: {
    cwd: string;
    wrangler: (args: string[], options: { echo: boolean }) => Promise<{ status: number | null; out: string; stdout?: string }>;
    randomHex: (bytes: number) => string;
    log: (line: string) => void;
  }) => Promise<{ databaseId: string }>;
};

const TOKEN = "cfut_CreateDrillOfflineToken44aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const roots: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A gzipped ustar tarball of `files` under package/ (short paths only). */
function tarball(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text, "utf8");
    const h = Buffer.alloc(512);
    h.write(`package/${path}`.slice(0, 99), 0, "utf8");
    h.write("0000644\0", 100);
    h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write("0", 156);
    h.write("ustar\0", 257);
    blocks.push(h, Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const createManifest = JSON.stringify({
  name: "@tangebricks/create",
  version: "0.0.0",
  private: true,
  license: "Apache-2.0",
  repository: { type: "git", url: "git+https://github.com/tangebricks/tangebricks.git", directory: "packages/create" },
  type: "module",
  bin: { "create-tangebricks": "./dist/bin.js" },
  exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
  types: "./dist/index.d.ts",
  publishConfig: { access: "public" },
  files: ["dist", "README.md", "CHANGELOG.md", "LICENSE", "NOTICE"],
});
const createFiles = {
  "package.json": createManifest,
  "dist/index.js": "export const a = 1;\n",
  "dist/index.d.ts": "export declare const a: number;\n",
  "dist/bin.js": "#!/usr/bin/env node\n",
  "dist/templates/presets.json": "{}",
  "dist/templates/reference-ai-saas/src/index.ts": "export default {};\n",
  "README.md": "# x\n",
  "CHANGELOG.md": "# c\n",
  LICENSE: "Apache\n",
  NOTICE: "n\n",
};

describe("story 4.4: the create tarball and templates", () => {
  test("the tarball holds dist/ (code and templates) and the papers only", () => {
    expect(createTarballProblems(readTarball(tarball(createFiles)))).toEqual([]);
    expect(createTarballProblems(readTarball(tarball({ ...createFiles, "src/index.ts": "x" })))).toEqual([
      "@tangebricks/create: src/index.ts must not be in the tarball (only dist/ and the papers)",
    ]);
    const { ["dist/templates/presets.json"]: _gone, ...noTemplates } = createFiles;
    expect(createTarballProblems(readTarball(tarball(noTemplates)))).toEqual([
      "@tangebricks/create: the tarball has no dist/templates/presets.json (the templates were not built)",
    ]);
  });

  test("every template version must be the published one", () => {
    const templates = { presets: [{ name: "p", packages: { "@tangebricks/sdk": "0.0.0", "@tangebricks/x": "1.0.0" }, generatedSecrets: [] }] };
    expect(templateVersionProblems(templates, { "@tangebricks/sdk": "0.0.0", "@tangebricks/x": "1.0.0" })).toEqual([]);
    expect(templateVersionProblems(templates, { "@tangebricks/sdk": "0.1.0" })).toEqual([
      "p: @tangebricks/sdk@0.0.0, but 0.1.0 is published",
      "p: @tangebricks/x is not on the publish list",
    ]);
    expect(templateVersionProblems({ presets: [] }, {})).toEqual(["the create package offers no template"]);
  });

  test("the printed steps must name npm run dev and npm run deploy", () => {
    expect(stepsProblems("cd x\n  npm run dev\n  npm run deploy\n")).toEqual([]);
    expect(stepsProblems("npm run dev")).toEqual(["the printed next steps do not name npm run deploy"]);
  });
});

describe("story 4.4: the app npm create wrote", () => {
  const good = (folder: string) => {
    mkdirSync(join(folder, "scripts"), { recursive: true });
    writeFileSync(
      join(folder, "package.json"),
      JSON.stringify({
        name: "my-app",
        scripts: { dev: "wrangler d1 migrations apply DB --local && wrangler dev --local", deploy: "node scripts/deploy.mjs" },
        dependencies: { "@tangebricks/sdk": "0.0.0", hono: "4.13.20" },
      }),
    );
    writeFileSync(join(folder, "scripts", "deploy.mjs"), "// deploy\n");
    writeFileSync(
      join(folder, "wrangler.jsonc"),
      '// x\n{ "name": "my-app", "d1_databases": [{ "database_name": "my-app", "database_id": "REPLACE_AT_DEPLOY" }] }\n',
    );
    writeFileSync(join(folder, ".dev.vars"), `# local\nBETTER_AUTH_SECRET=${"a1".repeat(32)}\n`);
    writeFileSync(join(folder, ".gitignore"), "node_modules/\n.dev.vars\n");
  };
  const expected = { name: "my-app", published: { "@tangebricks/sdk": "0.0.0" }, generatedSecrets: ["BETTER_AUTH_SECRET"] };

  test("named after its folder, on the published versions, dev and deploy wired, .dev.vars generated and ignored", () => {
    const folder = scratch("create-app-");
    good(folder);
    expect(createdAppProblems(folder, expected)).toEqual([]);
  });

  test("a vendor/ folder, another version, an unwired script, a missing secret or an unignored .dev.vars each fail", () => {
    const folder = scratch("create-app-");
    good(folder);
    mkdirSync(join(folder, "vendor"));
    writeFileSync(join(folder, ".dev.vars"), "BETTER_AUTH_SECRET=\n");
    writeFileSync(join(folder, ".gitignore"), "node_modules/\n");
    const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    pkg.dependencies["@tangebricks/sdk"] = "file:./vendor/sdk";
    pkg.scripts.dev = "wrangler dev";
    writeFileSync(join(folder, "package.json"), JSON.stringify(pkg));
    expect(createdAppProblems(folder, { ...expected, name: "other" })).toEqual([
      "the app has a vendor/ folder",
      "package.json is named my-app, not other",
      'npm run dev is "wrangler dev"',
      "package.json: @tangebricks/sdk@file:./vendor/sdk, not the published 0.0.0",
      "wrangler.jsonc names the Worker my-app, not other",
      "wrangler.jsonc names the database my-app",
      ".dev.vars has no generated value for BETTER_AUTH_SECRET",
      ".gitignore does not list .dev.vars",
    ]);
  });

  test("waitFor200 polls until 200, and gives up when the server is gone", async () => {
    const answers = [0, 503, 200];
    expect(await waitFor200("u", { fetch: async () => ({ status: answers.shift() ?? 500 }), sleep: async () => {}, timeoutMs: 1000, intervalMs: 1 })).toBe(200);
    expect(await waitFor200("u", { fetch: async () => ({ status: 503 }), sleep: async () => {}, timeoutMs: 1000, intervalMs: 1, alive: () => false })).toBe(0);
  });
});

// ---- the live drill, offline

const MIGRATION = "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);";

function world(options: { readyzBroken?: boolean } = {}) {
  const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT, tokenKind: "user" });
  const store = memoryStore();
  const work = scratch("create-live-");
  const lines: string[] = [];
  const deploys: string[] = [];
  const atCreate: string[] = [];

  /** Stands in for npm create: the shape of the app it writes, named after the folder. */
  const createApp = async (name: string) => {
    const folder = join(work, name);
    mkdirSync(join(folder, "migrations"), { recursive: true });
    writeFileSync(
      join(folder, "wrangler.jsonc"),
      `// header\n${JSON.stringify({ name, main: "src/index.ts", compatibility_date: "2026-10-01", d1_databases: [{ binding: "DB", database_name: name, database_id: "REPLACE_AT_DEPLOY", migrations_dir: "migrations" }] }, null, 2)}\n`,
    );
    writeFileSync(join(folder, "migrations", "0001_notes.sql"), MIGRATION);
    writeFileSync(join(folder, ".dev.vars.example"), "# core-auth: required; generate one: openssl rand -hex 32\nBETTER_AUTH_SECRET=\n");
    writeFileSync(join(folder, ".dev.vars"), `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}\n`);
    return { folder, status: 0, out: "Next steps:\n  npm run dev\n  npm run deploy\n" };
  };

  /** Stands in for the app's npm run deploy: the real deploy script, its wrangler a stand-in that talks HTTP to the proxy. */
  const runDeploy = async (folder: string, env: Record<string, string>): Promise<ToolRun> => {
    let out = "";
    const api = async (method: string, path: string, body?: RequestInit["body"], headers: Record<string, string> = {}) => {
      const res = await fetch(`${env.CLOUDFLARE_API_BASE_URL}/accounts/${env.CLOUDFLARE_ACCOUNT_ID}${path}`, {
        method,
        headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, ...headers },
        ...(body !== undefined ? { body } : {}),
      });
      return (await res.json()) as { success: boolean; result: unknown; errors?: Array<{ message: string }> };
    };
    const json = { "content-type": "application/json" };
    const config = () =>
      JSON.parse(readFileSync(join(folder, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "")) as {
        name: string;
        compatibility_date: string;
        d1_databases: Array<{ database_id: string }>;
      };
    const wrangler = async (args: string[]) => {
      const cmd = args.slice(0, 2).join(" ");
      if (cmd === "d1 list") {
        const res = await api("GET", "/d1/database");
        return { status: res.success ? 0 : 1, out: JSON.stringify(res.result) };
      }
      if (cmd === "d1 create") {
        const res = await api("POST", "/d1/database", JSON.stringify({ name: args[2] }), json);
        return res.success ? { status: 0, out: `Created ${args[2]}` } : { status: 1, out: res.errors?.[0]?.message ?? "failed" };
      }
      if (cmd === "d1 migrations") {
        const res = await api(
          "POST",
          `/d1/database/${config().d1_databases[0]!.database_id}/query`,
          JSON.stringify({ sql: MIGRATION.replace("CREATE TABLE", "CREATE TABLE IF NOT EXISTS") }),
          json,
        );
        return res.success ? { status: 0, out: "applied" } : { status: 1, out: res.errors?.[0]?.message ?? "failed" };
      }
      const name = config().name;
      const meta = fake.metadataOf(name) as { bindings?: Array<{ type: string; name: string }> } | undefined;
      const secretNames = (meta?.bindings ?? []).filter((b) => b.type === "secret_text").map((b) => b.name);
      if (cmd === "secret list")
        return meta ? { status: 0, out: JSON.stringify(secretNames.map((n) => ({ name: n, type: "secret_text" }))) } : { status: 1, out: "no such Worker" };
      if (args[0] === "deploy") {
        const file = args.indexOf("--secrets-file");
        const fresh = file >= 0 ? (JSON.parse(readFileSync(args[file + 1]!, "utf8")) as Record<string, string>) : {};
        // wrangler keeps the secrets a Worker already has
        const kept = Object.fromEntries(secretNames.map((n) => [n, fake.secretOf(name, n) ?? ""]));
        const form = new FormData();
        form.set(
          "metadata",
          JSON.stringify({
            main_module: "index.js",
            compatibility_date: config().compatibility_date,
            bindings: [
              { name: "DB", type: "d1", id: config().d1_databases[0]!.database_id },
              ...Object.entries({ ...kept, ...fresh }).map(([k, v]) => ({ name: k, type: "secret_text", text: v })),
            ],
          }),
        );
        form.set("index.js", new Blob(["export default { fetch() { return new Response('app'); } };"], { type: "application/javascript+module" }), "index.js");
        const put = await api("PUT", `/workers/scripts/${name}`, form);
        if (!put.success) return { status: 1, out: `upload failed: ${put.errors?.[0]?.message}` };
        const sub = await api("POST", `/workers/scripts/${name}/subdomain`, JSON.stringify({ enabled: true }), json);
        return sub.success ? { status: 0, out: `Uploaded ${name}\n  https://${name}.fake-subdomain.workers.dev\n` } : { status: 1, out: "subdomain failed" };
      }
      return { status: 1, out: `the stand-in wrangler does not know ${args.join(" ")}` };
    };
    try {
      const done = await deploy({
        cwd: folder,
        wrangler: async (args) => {
          const r = await wrangler(args);
          out += `${r.out}\n`;
          return r;
        },
        randomHex: (bytes) => randomBytes(bytes).toString("hex"),
        log: (line) => (out += `deploy: ${line}\n`),
      });
      deploys.push(done.databaseId);
      return { status: 0, out };
    } catch (error) {
      return { status: 1, out: `${out}deploy: ${(error as Error).message}\n` };
    }
  };

  /** Stands in for the deployed app: ready once its database and generated secret are bound. */
  const workerFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const script = url.hostname.split(".")[0]!;
    const meta = fake.metadataOf(script) as { bindings?: Array<{ type: string; name: string }> } | undefined;
    if (!meta) return new Response("no such Worker", { status: 404 });
    if (url.pathname === "/readyz") {
      const ready = !options.readyzBroken && meta.bindings?.some((b) => b.type === "d1") && fake.secretOf(script, "BETTER_AUTH_SECRET");
      return Response.json({ ok: Boolean(ready) }, { status: ready ? 200 : 503 });
    }
    return new Response("<!doctype html><html><body>app</body></html>", { status: 200, headers: { "content-type": "text/html" } });
  };

  const cloudflareFetch = async (request: Request) => {
    const path = new URL(request.url).pathname;
    if ((request.method === "POST" && path.endsWith("/d1/database")) || (request.method === "PUT" && /\/workers\/scripts\/[^/]+$/.test(path)))
      atCreate.push(`${request.method} ${JSON.stringify(store.snapshot()?.entries.map((e) => `${e.kind}:${e.status}`) ?? [])}`);
    return fake.fetch(request);
  };

  const deps: CreateLiveDeps = {
    credentials: { token: TOKEN, accountId: ACCOUNT },
    cloudflareFetch,
    workerFetch,
    ledgerStore: store,
    createApp,
    runDeploy,
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    sleep: async () => {},
    pollTimeoutMs: 50,
    pollIntervalMs: 1,
    log: (line) => lines.push(line),
  };
  return { fake, store, deps, lines, deploys, atCreate };
}

describe("story 4.4: the create live drill against the fake Cloudflare", () => {
  test("the app's own npm run deploy deploys it; run again it reuses the database and keeps the secret; teardown leaves nothing", async () => {
    const w = world();
    const result = await runCreateLive(w.deps);
    expect(result.stoppedBecause).toBeUndefined();
    expect(result.completed).toBe(true);
    expect(result.names.worker).toMatch(/^px-tangebricks-test-[0-9a-f]{8}-create$/);
    expect(result.names.database).toBe(result.names.worker);
    expect(result.checks).toMatchObject({
      firstDeploy: { databaseCreated: true, databaseIdWritten: true, secretsPut: ["BETTER_AUTH_SECRET"] },
      secondDeploy: { databaseReused: true, secretsKept: ["BETTER_AUTH_SECRET"] },
      readyz: { status: 200, ok: true },
      landing: { status: 200, html: true },
    });
    expect(w.deploys).toHaveLength(2);
    expect(w.deploys[0]).toBe(w.deploys[1]);
    // every create was in the ledger (as "creating") before Cloudflare saw it
    expect(w.atCreate).toEqual([
      expect.stringContaining("d1_database:creating"),
      expect.stringContaining("worker_script:creating"),
      expect.stringContaining("worker_script"),
    ]);
    expect(w.fake.state().databases).toEqual([]);
    expect(w.fake.state().scripts).toEqual([]);
    expect(result.teardown.leftBehind).toEqual([]);
    expect(result.teardown.removed.sort()).toEqual([`d1_database ${result.names.database}`, `worker_script ${result.names.worker}`]);
    expect(result.proxy.refusals).toEqual([]);
    const recorded = JSON.stringify({ lines: w.lines, checks: result.checks, calls: result.calls, teardown: result.teardown, why: result.stoppedBecause });
    for (const value of [TOKEN, ACCOUNT, result.secrets.proxyToken!, result.secrets.devVars_BETTER_AUTH_SECRET!]) expect(recorded).not.toContain(value);
  });

  test("a failed check still tears everything down, and the run fails", async () => {
    const w = world({ readyzBroken: true });
    const result = await runCreateLive(w.deps);
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toMatch(/GET \/readyz answers 200 failed/);
    expect(w.fake.state().databases).toEqual([]);
    expect(w.fake.state().scripts).toEqual([]);
    expect(result.teardown.leftBehind).toEqual([]);
  });

  test("an app named outside the run's prefix is refused by the guard and nothing is created", async () => {
    const w = world();
    const real = w.deps.createApp;
    w.deps.createApp = async () => {
      const made = await real("someone-elses-app");
      return made;
    };
    const result = await runCreateLive(w.deps);
    expect(result.completed).toBe(false);
    expect(result.stoppedBecause).toMatch(/npm run deploy failed/);
    expect(w.fake.state().databases).toEqual([]);
    expect(result.proxy.refusals.join("\n")).toMatch(/does not carry/);
  });

  test("a ledger that still lists a live resource is refused before anything is sent", async () => {
    const w = world();
    w.store.write({ suffix: "0123abcd", entries: [{ kind: "d1_database", name: "px-tangebricks-test-0123abcd-create", status: "created", at: "x" }] });
    await expect(runCreateLive(w.deps)).rejects.toThrow(/not yet removed/);
    expect(w.fake.requests).toEqual([]);
  });

  test("--teardown: what an interrupted run left is removed, through a guard on the create prefix", async () => {
    const w = world();
    const suffix = "0123abcd";
    const name = `px-tangebricks-test-${suffix}-create`;
    const dbId = w.fake.seedDatabase(name);
    w.fake.seedScript(name);
    w.store.write({
      suffix,
      entries: [
        { kind: "d1_database", name, id: dbId, status: "created", at: "x" },
        { kind: "worker_script", name, status: "created", at: "x" },
      ],
    });
    const done = await runRegistryTeardown({ ...w.deps, ownSuffix: "create" });
    expect(done.leftBehind).toEqual([]);
    expect(done.removed.sort()).toEqual([`d1_database ${name}`, `worker_script ${name}`]);
    expect(w.fake.state().scripts).toEqual([]);
  });
});

describe("story 4.4: the guard lets wrangler deploy set its own Worker's service tags, and nothing else that way", () => {
  const guard = () => {
    const sent: string[] = [];
    const ledger = openLedger(
      memoryStore(),
      () => "0123abcd",
      () => new Date(),
      STUDIO_TEST_NAME_POLICY,
    );
    const fetch = createGuardedFetch({
      fetch: async (r) => (sent.push(`${r.method} ${new URL(r.url).pathname}`), Response.json({ success: true, result: {} })),
      accountId: ACCOUNT,
      ownPrefix: "px-tangebricks-test-0123abcd-create",
      ledger,
      log: [],
      phase: () => "deploy",
    });
    const patch = (worker: string, body: unknown) =>
      fetch(
        new Request(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${worker}/script-settings`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    return { sent, patch };
  };
  const own = "px-tangebricks-test-0123abcd-create";

  test("tags (and wrangler's restated tail consumers, logpush and observability) on the run's own Worker pass", async () => {
    const g = guard();
    await g.patch(own, { tags: ["cf:service=x", "cf:environment=production"] });
    await g.patch(own, { tags: [], tail_consumers: [{ service: own }], logpush: false, observability: { enabled: false } });
    expect(g.sent).toHaveLength(2);
  });

  test("another Worker, another key, non-string tags or a foreign tail consumer are refused before anything is sent", async () => {
    const g = guard();
    await expect(g.patch("someone-elses-app", { tags: [] })).rejects.toThrow(/does not carry/);
    await expect(g.patch(own, { tags: [], placement: { mode: "smart" } })).rejects.toThrow(/carries placement/);
    await expect(g.patch(own, { tags: [1] })).rejects.toThrow(/tags must be a list of strings/);
    await expect(g.patch(own, { tail_consumers: [{ service: "spy" }] })).rejects.toThrow(/tail consumer "spy" is not this run's/);
    expect(g.sent).toEqual([]);
  });
});
