import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { createHttpCloudflareApiClient } from "../src/index.ts";
import {
  ASSETS_BINDING,
  AssetsRefusedError,
  MAX_ASSET_FILE_BYTES,
  MAX_ASSETS_TOTAL_BYTES,
  DeployError,
  assetPathProblem,
  assetsFromProjectFiles,
  assetsHashOf,
  checkAssets,
  contentTypeFor,
  createClient,
  createRequestBudget,
  deploy,
  memoryStore,
  openLedger,
  planDeploy,
  prepareAssets,
  resourceNames,
  rollback,
  uploadAssets,
} from "../src/provisioner/index.ts";
import type { AssetFile, DeployInput } from "../src/provisioner/index.ts";
import { createFakeCloudflare } from "./support/fake-cloudflare.ts";

// Story 3.1: static assets with Cloudflare's direct-upload flow (upload session, buckets, completion token, upload metadata),
// against the fake Cloudflare, which implements the flow as the documentation describes it. What it proves: the client's
// mapping onto that flow, the caps, the fingerprint (unchanged page: no-op; changed page: redeploy) and that a rollback
// brings a version's assets back without uploading any.

const TOKEN = "cfut_Assets3p1TeStT0kEn9x8w7v6u5t4s3r2q1p0oNmLkJiHg";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY = "a7".repeat(32);
const SUFFIX = "5e6f7a8b";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const enc = new TextEncoder();
const file = (path: string, text: string): AssetFile => ({ path, content: enc.encode(text) });
const PAGE = [file("/index.html", "<!doctype html><h1>v1</h1>"), file("/app.js", "console.log(1)"), file("/styles.css", "body{}")];
/** A lock naming a real identity: assets ship only with one (fail closed). */
const lockFor = (identity: string) =>
  ({ project: "assets-app", identity, environment: "dev", bricks: [], capabilities: {}, migrations: [], entities: [] }) as unknown as DeployInput["lock"];
const BUNDLE = {
  code: "export default { fetch() { return new Response('ok'); } };",
  sha256: sha("export default { fetch() { return new Response('ok'); } };"),
};

function world() {
  const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT });
  const client = createClient({ credentials: { token: TOKEN, accountId: ACCOUNT }, fetch: fake.fetch, sleep: async () => {}, alsoHide: [KEY] });
  const ledger = openLedger(
    memoryStore(),
    () => SUFFIX,
    () => new Date("2026-11-29T00:00:00Z"),
  );
  const names = resourceNames(SUFFIX);
  const input = (over: Partial<DeployInput> = {}): DeployInput => ({
    client,
    ledger,
    names,
    accessKey: KEY,
    bundle: BUNDLE,
    migrations: [{ name: "0001_a.sql", sql: "CREATE TABLE a (id INTEGER PRIMARY KEY);" }],
    compatibilityDate: "2026-10-01",
    nowIso: () => "2026-11-29T00:00:00.000Z",
    assets: PAGE,
    lock: lockFor("core-auth"),
    ...over,
  });
  return { fake, client, ledger, names, input };
}

describe("the asset rules, checked before anything is uploaded", () => {
  test("a file over 25 MiB is refused", () => {
    expect(() => checkAssets([{ path: "/big.bin", content: new Uint8Array(MAX_ASSET_FILE_BYTES + 1) }])).toThrow(AssetsRefusedError);
    expect(() => checkAssets([{ path: "/ok.bin", content: new Uint8Array(MAX_ASSET_FILE_BYTES) }])).not.toThrow();
  });

  test("more than the total cap is refused", () => {
    const parts = Math.ceil(MAX_ASSETS_TOTAL_BYTES / MAX_ASSET_FILE_BYTES) + 1;
    const files = Array.from({ length: parts }, (_, i) => ({ path: `/f${i}.bin`, content: new Uint8Array(MAX_ASSET_FILE_BYTES) }));
    expect(() => checkAssets(files)).toThrow(/50 MiB/);
  });

  test.each(["/api/x.json", "/api", "/__px/events", "/poc/a", "/healthz", "/readyz", "/demo", "/openapi.json", "/API/x", "/api.json"])(
    "%s is reserved for the Worker",
    (path) => {
      expect(assetPathProblem(path)).toMatch(/reserved/);
    },
  );

  test.each(["index.html", "/../etc", "/a//b", "/a/./b", "/.env", "/a b.html", "/a\\b"])("%s is not a valid served path", (path) => {
    expect(assetPathProblem(path)).not.toBeNull();
  });

  test("ordinary paths are fine, and a path listed twice is refused", () => {
    for (const path of ["/index.html", "/css/site.css", "/img/logo-2x.png", "/apis.html"]) expect(assetPathProblem(path)).toBeNull();
    expect(() => checkAssets([file("/a.html", "1"), file("/a.html", "2")])).toThrow(/twice/);
  });

  test("content types come from the extension; an unknown one sets none", () => {
    expect(contentTypeFor("/index.html")).toMatch(/^text\/html/);
    expect(contentTypeFor("/app.js")).toMatch(/^text\/javascript/);
    expect(contentTypeFor("/styles.css")).toMatch(/^text\/css/);
    expect(contentTypeFor("/blob")).toBe("application/null");
  });

  test("the manifest is deterministic: 32-hex hashes, sizes, and a set hash that changes with any byte", async () => {
    const a = await prepareAssets(PAGE);
    const b = await prepareAssets([...PAGE].reverse());
    expect(a.manifest).toEqual(b.manifest);
    expect(a.hash).toBe(b.hash);
    for (const entry of Object.values(a.manifest)) expect(entry.hash).toMatch(/^[0-9a-f]{32}$/);
    expect(a.manifest["/index.html"]!.size).toBe(enc.encode("<!doctype html><h1>v1</h1>").byteLength);
    const changed = await assetsHashOf([file("/index.html", "<!doctype html><h1>v2</h1>"), PAGE[1]!, PAGE[2]!]);
    expect(changed).not.toBe(a.hash);
    expect(await assetsHashOf([])).toBe("");
  });

  test("assembled public/ files become served paths", () => {
    const files = assetsFromProjectFiles({ "public/index.html": "x", "public/css/a.css": "y", "src/index.ts": "z" });
    expect(files.map((f) => f.path)).toEqual(["/css/a.css", "/index.html"]);
  });
});

describe("the direct-upload flow through the REST client", () => {
  test("session with the full manifest, buckets sent with the upload token (not the API token), completion token returned", async () => {
    const w = world();
    const seen: Array<{ path: string; auth: string | null; query: string }> = [];
    const client = createClient({
      credentials: { token: TOKEN, accountId: ACCOUNT },
      fetch: async (request) => {
        const url = new URL(request.url);
        seen.push({ path: url.pathname, auth: request.headers.get("authorization"), query: url.search });
        return w.fake.fetch(request);
      },
      sleep: async () => {},
    });
    const result = await uploadAssets(client, "px-test-script", PAGE);
    expect(result.manifestFiles).toBe(3);
    expect(result.uploadedFiles).toBe(3);
    expect(result.buckets).toBe(2); // the fake answers with buckets of two hashes
    expect(result.completionJwt).toMatch(/^fake-asset-completion-/);
    expect(seen[0]!.path).toBe(`/client/v4/accounts/${ACCOUNT}/workers/scripts/px-test-script/assets-upload-session`);
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    const uploads = seen.filter((s) => s.path.endsWith("/workers/assets/upload"));
    expect(uploads).toHaveLength(2);
    for (const u of uploads) {
      expect(u.query).toBe("?base64=true");
      expect(u.auth).toMatch(/^Bearer fake-asset-upload-/);
      expect(u.auth).not.toContain(TOKEN);
    }
    expect(w.fake.assetUploads().map((a) => a.contentType)).toEqual(expect.arrayContaining([expect.stringMatching(/^text\/html/)]));
    // the upload token never reaches the call log
    expect(JSON.stringify(client.calls)).not.toMatch(/fake-asset-upload-|fake-asset-completion-/);
  });

  test("files Cloudflare already holds are not uploaded again: no buckets, the session token is the completion token", async () => {
    const w = world();
    await uploadAssets(w.client, "px-test-script", PAGE);
    const before = w.fake.assetUploads().length;
    const again = await uploadAssets(w.client, "px-test-script", PAGE);
    expect(again.buckets).toBe(0);
    expect(again.uploadedFiles).toBe(0);
    expect(w.fake.assetUploads().length).toBe(before);
  });

  test("a refused bucket upload names no upload token in its error", async () => {
    const w = world();
    w.fake.fail({
      when: (method, path) => method === "POST" && path.endsWith("/workers/assets/upload"),
      respond: { status: 400, body: { success: false, errors: [{ code: 10021, message: "bad" }] } },
    });
    const error = await uploadAssets(w.client, "px-test-script", PAGE).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toMatch(/fake-asset-upload-/);
  });
});

describe("deploy() with static assets", () => {
  test("the first deploy uploads the assets and attaches them with an ASSETS binding; the page is what was given", async () => {
    const w = world();
    await deploy(w.input());
    const served = w.fake.servedAssetsOf(w.names.script)!;
    expect(Object.keys(served).sort()).toEqual(["/app.js", "/index.html", "/styles.css"]);
    expect(served["/index.html"]).toMatchObject({ text: "<!doctype html><h1>v1</h1>", contentType: expect.stringMatching(/^text\/html/) });
    const metadata = w.fake.metadataOf(w.names.script) as { bindings: Array<{ type: string; name: string }>; assets: { config: Record<string, string> } };
    expect(metadata.bindings).toContainEqual({ type: "assets", name: ASSETS_BINDING });
    expect(metadata.assets.config).toEqual({ html_handling: "auto-trailing-slash", not_found_handling: "none", run_worker_first: true });
    // nothing about the assets is ledgered: they belong to the script
    expect(w.ledger.entries().map((e) => e.kind)).not.toContain("assets");
    expect(new Set(w.ledger.entries().map((e) => e.kind))).toEqual(new Set(["d1_database", "worker_script"]));
  });

  test("an unchanged page redeploys nothing: no upload session, no Worker upload", async () => {
    const w = world();
    const first = await deploy(w.input());
    const callsBefore = w.client.calls.length;
    const second = await deploy(w.input());
    expect(second.uploadFingerprint).toBe(first.uploadFingerprint);
    expect(second.changes).toEqual([]);
    const after = w.client.calls.slice(callsBefore);
    expect(after.some((c) => c.path.includes("assets"))).toBe(false);
    expect(after.some((c) => c.method !== "GET" && c.path.includes("/workers/scripts"))).toBe(false);
  });

  test("a changed page redeploys, and the new HTML is what is served", async () => {
    const w = world();
    const first = await deploy(w.input());
    const changedPage = [file("/index.html", "<!doctype html><h1>v2</h1>"), PAGE[1]!, PAGE[2]!];
    const second = await deploy(w.input({ assets: changedPage }));
    expect(second.uploadFingerprint).not.toBe(first.uploadFingerprint);
    expect(second.changes.map((c) => c.kind)).toContain("script_uploaded");
    expect(w.fake.servedAssetsOf(w.names.script)!["/index.html"]!.text).toBe("<!doctype html><h1>v2</h1>");
    // only the changed file went up the second time
    expect(w.fake.assetUploads()).toHaveLength(4);
  });

  test("without assets the fingerprint is exactly what it was before this story (no assets binding, no session)", async () => {
    const w = world();
    await deploy(w.input({ assets: undefined }));
    expect(w.client.calls.some((c) => c.path.includes("assets"))).toBe(false);
    const metadata = w.fake.metadataOf(w.names.script) as { bindings: Array<{ type: string }>; assets?: unknown };
    expect(metadata.assets).toBeUndefined();
    expect(metadata.bindings.map((b) => b.type)).not.toContain("assets");
  });

  test("an oversized asset is refused before anything is written", async () => {
    const w = world();
    const error = await deploy(w.input({ assets: [{ path: "/huge.bin", content: new Uint8Array(MAX_ASSET_FILE_BYTES + 1) }] })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployError);
    expect(String((error as Error).message)).toMatch(/25 MiB/);
    expect(w.client.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("assets with the stub identity are refused before anything is written", async () => {
    const w = world();
    const error = await deploy(w.input({ lock: lockFor("stub") })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployError);
    expect(String((error as Error).message)).toMatch(/identity "stub"/);
    expect(w.client.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("fail closed: assets with no lock (identity unknown) are refused before anything is written", async () => {
    const w = world();
    const error = await deploy(w.input({ lock: undefined })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeployError);
    expect(String((error as Error).message)).toMatch(/no lock naming its identity/);
    expect(w.client.calls).toEqual([]);
  });

  test("planDeploy counts the assets in the fingerprint: an unchanged page plans no Worker change, a changed one does", async () => {
    const w = world();
    await deploy(w.input());
    const same = await planDeploy({ ...w.input(), lock: lockFor("core-auth")! });
    expect(same.worker.changed).toBe(false);
    const changed = await planDeploy({ ...w.input({ assets: [file("/index.html", "<h1>v3</h1>"), PAGE[1]!, PAGE[2]!] }), lock: lockFor("core-auth")! });
    expect(changed.worker.changed).toBe(true);
  });

  test("a rollback brings the previous version's page back without uploading any asset", async () => {
    const w = world();
    await deploy(w.input());
    await deploy(w.input({ assets: [file("/index.html", "<!doctype html><h1>v2</h1>"), PAGE[1]!, PAGE[2]!] }));
    const uploadsBefore = w.fake.assetUploads().length;
    const callsBefore = w.client.calls.length;
    const rolled = await rollback({ client: w.client, names: w.names });
    expect(rolled.rolledBack).toBe(true);
    const during = w.client.calls.slice(callsBefore);
    expect(during.some((c) => c.path.includes("assets"))).toBe(false);
    expect(w.fake.assetUploads().length).toBe(uploadsBefore);
    const active = w.fake.listDeployments(w.names.script)[0]!.versions[0]!.version_id;
    expect(active).toBe(rolled.versionId);
  });
});

describe("Studio's HTTP client (putScript) with static assets", () => {
  test("uploads the assets, attaches the completion token and an ASSETS binding, and keeps secrets out of the upload", async () => {
    const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT });
    const budget = createRequestBudget({ now: () => 0, sleep: async () => {} });
    const cp = createHttpCloudflareApiClient({ fetch: fake.fetch, now: () => 0, sleep: async () => {}, budgetFor: () => budget });
    const db = await cp.ensureDatabase(ACCOUNT, TOKEN, "px-assets-db");
    const upload = {
      code: BUNDLE.code,
      sha256: "combined-hash",
      databaseId: db.uuid,
      deployBindings: [{ type: "plain_text", name: "PX_ENVIRONMENT", text: "preview" }],
      assets: PAGE,
    };
    // fail closed: no identity, or the stub, and nothing is sent
    await expect(cp.putScript(ACCOUNT, TOKEN, "px-assets-script", upload)).rejects.toThrow(/does not name its identity/);
    await expect(cp.putScript(ACCOUNT, TOKEN, "px-assets-script", { ...upload, identity: "stub" })).rejects.toThrow(/identity "stub"/);
    expect(fake.state().scripts).toEqual([]);
    const uploaded = await cp.putScript(ACCOUNT, TOKEN, "px-assets-script", { ...upload, identity: "core-auth" });
    expect(uploaded.url).toMatch(/^https:\/\/px-assets-script\./);
    expect(Object.keys(fake.servedAssetsOf("px-assets-script")!).sort()).toEqual(["/app.js", "/index.html", "/styles.css"]);
    const metadata = fake.metadataOf("px-assets-script") as { bindings: Array<{ type: string; name: string }> };
    expect(metadata.bindings).toContainEqual({ type: "assets", name: ASSETS_BINDING });
  });
});
