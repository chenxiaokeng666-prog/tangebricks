import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { createClient, deploy, isWriteCall, memoryStore, openLedger, resourceNames, uploadMetadata } from "../src/provisioner/index.ts";
import { fingerprintOf } from "../src/provisioner/deploy.ts";
import type { DeployInput } from "../src/provisioner/index.ts";
import { createFakeCloudflare } from "./support/fake-cloudflare.ts";

// Story 6.16: the provisioner's uploads were refused by Cloudflare, with and without the Workflow binding, because their
// metadata carried a custom "projectx/fingerprint" annotation. Cloudflare's multipart upload metadata accepts only
// workers/message (at most 100 characters) and workers/tag (at most 25). These tests pin the corrected upload shape: the
// fingerprint rides in workers/tag, and the fake Cloudflare refuses any other annotation key, as the real API does.

const TOKEN = "cfut_Zq8rLm3VxN2pTb7YkWd4HsJc9GaE5uRo6QiXf1BvPn0AyMt";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY = "9f".repeat(32);
const SUFFIX = "6a16c0de";
const CODE = "export class GraphRunner {}\nexport default { fetch() { return new Response('ok'); } }";
const DOCUMENTED = { "workers/message": 100, "workers/tag": 25 } as const;

function setup() {
  const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT });
  const client = createClient({ credentials: { token: TOKEN, accountId: ACCOUNT }, fetch: fake.fetch });
  const ledger = openLedger(
    memoryStore(),
    () => SUFFIX,
    () => new Date("2026-12-01T00:00:00Z"),
  );
  const names = resourceNames(SUFFIX);
  const input: DeployInput = {
    client,
    ledger,
    names,
    accessKey: KEY,
    // a real, full-length bundle hash: the message annotation must fit its limit with it
    bundle: { code: CODE, sha256: createHash("sha256").update(CODE).digest("hex") },
    migrations: [],
    compatibilityDate: "2026-10-01",
    workflow: { binding: "GRAPHS", className: "GraphRunner" },
    environment: "dev",
    nowIso: () => "2026-12-01T00:00:00.000Z",
  };
  return { fake, client, names, input };
}

const expectDocumentedAnnotations = (annotations: unknown) => {
  expect(annotations).toBeTypeOf("object");
  for (const [key, value] of Object.entries(annotations as Record<string, unknown>)) {
    expect(Object.keys(DOCUMENTED), `annotation key ${key}`).toContain(key);
    expect(typeof value).toBe("string");
    expect((value as string).length).toBeLessThanOrEqual(DOCUMENTED[key as keyof typeof DOCUMENTED]);
  }
};

describe("story 6.16: the provisioner's upload annotations are only the ones Cloudflare accepts", () => {
  test("uploadMetadata carries the bundle hash in workers/message and the fingerprint in workers/tag, nothing else", () => {
    const { input } = setup();
    const fingerprint = fingerprintOf(input, "db-id");
    for (const withWorkflow of [true, false]) {
      const metadata = uploadMetadata(input, "db-id", withWorkflow, fingerprint);
      expectDocumentedAnnotations(metadata.annotations);
      expect(metadata.annotations).toEqual({ "workers/message": `projectx-poc ${input.bundle.sha256}`, "workers/tag": fingerprint.slice(0, 25) });
    }
    expect(uploadMetadata(input, "db-id", true).annotations).toEqual({ "workers/message": `projectx-poc ${input.bundle.sha256}` });
  });

  test("a first deploy with the Workflow binding is accepted, and a second deploy of the same thing changes nothing", async () => {
    const { fake, names, input } = setup();
    const first = await deploy(input);
    expect(first.changes.map((c) => c.kind)).toContain("script_uploaded");
    const annotations = (fake.metadataOf(names.script)?.annotations ?? {}) as Record<string, string>;
    expectDocumentedAnnotations(annotations);
    expect(annotations["workers/tag"]).toBe(first.uploadFingerprint.slice(0, 25));
    // only the real upload: no throw-away diagnosis upload was needed
    expect(fake.requests.filter((r) => r.method === "PUT" && r.path.endsWith(`/workers/scripts/${names.script}-ctl`))).toEqual([]);

    const second = await deploy(input);
    expect(second.changes).toEqual([]);
    expect(second.uploadFingerprint).toBe(first.uploadFingerprint);
  });

  test("a second deploy of the same thing with a lock makes no write call (the lock's table is created only when missing)", async () => {
    const { client, input } = setup();
    const withLock = { ...input, lock: { identity: "stub" } as never };
    await deploy(withLock);
    const before = client.calls.length;
    const second = await deploy(withLock);
    expect(second.changes).toEqual([]);
    const secondCalls = client.calls.slice(before);
    expect(secondCalls.length).toBeGreaterThan(0);
    expect(secondCalls.filter(isWriteCall)).toEqual([]);
  });

  test("the fake Cloudflare refuses an annotation key outside the documented ones, as the real API refused projectx/fingerprint", async () => {
    const { client, names } = setup();
    await expect(
      client.uploadScript(`${names.script}-x`, {
        mainModule: "worker.mjs",
        code: CODE,
        metadata: { compatibility_date: "2026-10-01", bindings: [], annotations: { "workers/message": "m", "projectx/fingerprint": "f".repeat(64) } },
      }),
    ).rejects.toThrow(/annotations: unknown key projectx\/fingerprint/);
    await expect(
      client.uploadScript(`${names.script}-y`, {
        mainModule: "worker.mjs",
        code: CODE,
        metadata: { compatibility_date: "2026-10-01", bindings: [], annotations: { "workers/tag": "t".repeat(26) } },
      }),
    ).rejects.toThrow(/workers\/tag must be a string of at most 25 characters/);
  });
});
