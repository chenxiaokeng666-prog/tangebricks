import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { createClient, deploy, memoryStore, openLedger, resourceNames, uploadMetadata } from "../src/provisioner/index.ts";
import type { Client, DeployInput } from "../src/provisioner/index.ts";
import { DEPLOY_HISTORY_TABLE, fingerprintOf } from "../src/provisioner/deploy.ts";
import { createFakeCloudflare } from "./support/fake-cloudflare.ts";

// Story 6.16 review: a deploy that finds its own upload already in the account (deployed at 100% after a crash, or uploaded
// and never deployed) takes it over instead of uploading again. Which version is "its own" is decided by the version's
// workers/tag alone, read from whichever shape the version list gives (top-level annotations, metadata.annotations, or only
// the version's detail). A version without the tag is never adopted. And storeLock tolerates a concurrent deploy.

const TOKEN = "cfut_Zq8rLm3VxN2pTb7YkWd4HsJc9GaE5uRo6QiXf1BvPn0AyMt";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const KEY = "9f".repeat(32);
const SUFFIX = "6a16be11";
const codeOf = (n: number) => `export class GraphRunner {}\nexport default { fetch() { return new Response('v${n}'); } }`;
const SHAPES = ["metadata", "top-level", "detail-only"] as const;

function setup(shape: (typeof SHAPES)[number] = "metadata") {
  const fake = createFakeCloudflare({ token: TOKEN, accountId: ACCOUNT, versionAnnotations: shape });
  const client = createClient({ credentials: { token: TOKEN, accountId: ACCOUNT }, fetch: fake.fetch });
  const ledger = openLedger(
    memoryStore(),
    () => SUFFIX,
    () => new Date("2026-12-01T00:00:00Z"),
  );
  const names = resourceNames(SUFFIX);
  const inputFor = (n: number, over: Partial<DeployInput> = {}): DeployInput => ({
    client,
    ledger,
    names,
    accessKey: KEY,
    bundle: { code: codeOf(n), sha256: createHash("sha256").update(codeOf(n)).digest("hex") },
    migrations: [],
    compatibilityDate: "2026-10-01",
    workflow: { binding: "GRAPHS", className: "GraphRunner" },
    nowIso: () => "2026-12-01T00:00:00.000Z",
    ...over,
  });
  /** Puts a version of bundle n in the account behind the tool's back, with the metadata deploy() itself would send (or `annotations` instead). */
  const placeVersion = async (n: number, databaseId: string, annotations?: Record<string, string>) => {
    const input = inputFor(n);
    const metadata = uploadMetadata(input, databaseId, true, fingerprintOf(input, databaseId));
    return client.uploadVersion(names.script, {
      mainModule: "worker.mjs",
      code: input.bundle.code,
      metadata: annotations ? { ...metadata, annotations } : metadata,
    });
  };
  const versionUploads = () => fake.requests.filter((r) => r.method === "POST" && r.path.endsWith(`/workers/scripts/${names.script}/versions`)).length;
  return { fake, client, names, inputFor, placeVersion, versionUploads };
}

describe("story 6.16 review: adopting the tool's own version, under every version-list shape", () => {
  for (const shape of SHAPES) {
    test(`${shape}: a version deployed at 100% whose history write was lost is reconciled, not uploaded again`, async () => {
      const { client, names, inputFor, placeVersion, versionUploads } = setup(shape);
      const first = await deploy(inputFor(1));
      const placed = await placeVersion(2, first.databaseId);
      await client.createDeployment(names.script, [{ versionId: placed.id, percentage: 100 }]);
      const uploadsBefore = versionUploads();
      const second = await deploy(inputFor(2));
      expect(versionUploads()).toBe(uploadsBefore);
      expect(second.changes.find((c) => c.kind === "script_uploaded")?.what).toBe(`reconciled deployed version ${placed.id} of Worker ${names.script}`);
    });

    test(`${shape}: a version uploaded and never deployed is adopted, not uploaded again`, async () => {
      const { inputFor, names, placeVersion, versionUploads } = setup(shape);
      const first = await deploy(inputFor(1));
      const placed = await placeVersion(2, first.databaseId);
      const uploadsBefore = versionUploads();
      const second = await deploy(inputFor(2));
      expect(versionUploads()).toBe(uploadsBefore);
      expect(second.changes.find((c) => c.kind === "script_uploaded")?.what).toBe(`adopted existing version ${placed.id} of Worker ${names.script}`);
    });

    test(`${shape}: a version without workers/tag is never adopted, even with the matching workers/message`, async () => {
      const { inputFor, names, placeVersion, versionUploads } = setup(shape);
      const first = await deploy(inputFor(1));
      const target = inputFor(2);
      await placeVersion(2, first.databaseId, { "workers/message": `projectx-poc ${target.bundle.sha256}` });
      const uploadsBefore = versionUploads();
      const second = await deploy(target);
      expect(versionUploads()).toBe(uploadsBefore + 1);
      expect(second.changes.find((c) => c.kind === "script_uploaded")?.what).toBe(`uploaded a new version of Worker ${names.script}`);
    });
  }
});

describe("story 6.16 review: storeLock and a concurrent deploy", () => {
  const lockColumn = (fake: ReturnType<typeof setup>["fake"], database: string) =>
    fake.rows(database, `SELECT name FROM pragma_table_info('${DEPLOY_HISTORY_TABLE}') WHERE name = 'lock_json'`).length;
  const OLD_HISTORY = `CREATE TABLE IF NOT EXISTS ${DEPLOY_HISTORY_TABLE} (id TEXT PRIMARY KEY, started_at TEXT NOT NULL, bookmark TEXT NOT NULL, from_version_id TEXT, to_version_id TEXT, last_good_version_id TEXT, status TEXT NOT NULL)`;
  const withQueries = (client: Client, hook: (sql: string) => Promise<"skip" | void>): Client => ({
    ...client,
    async queryDatabase(id, statements) {
      if ((await hook(statements.map((s) => s.sql).join(";"))) === "skip") return [{ results: [], meta: {} }];
      return client.queryDatabase(id, statements);
    },
  });

  test("a table created by someone else, without lock_json, between the read and the CREATE gets the column", async () => {
    const { fake, client, names, inputFor } = setup();
    let raced = false;
    const racing = withQueries(client, async (sql) => {
      if (!raced && sql.startsWith("SELECT name FROM pragma_table_info")) {
        raced = true;
        // the other deploy creates the table without lock_json right after this read saw nothing
        fake.exec(names.database, `DROP TABLE IF EXISTS ${DEPLOY_HISTORY_TABLE}`);
        fake.exec(names.database, OLD_HISTORY);
        return "skip";
      }
    });
    await deploy(inputFor(1, { client: racing, lock: { identity: "stub" } as never }));
    expect(raced).toBe(true);
    expect(lockColumn(fake, names.database)).toBe(1);
  });

  test("an ALTER that loses the race to another deploy ('duplicate column name') counts as done; any other ALTER error does not", async () => {
    const { fake, client, names, inputFor } = setup();
    let lost = 0;
    const racing = withQueries(client, async (sql) => {
      if (sql.startsWith(`ALTER TABLE ${DEPLOY_HISTORY_TABLE} ADD COLUMN lock_json`)) {
        lost += 1;
        fake.exec(names.database, sql); // the other deploy adds the column first
      }
    });
    // the history table exists without lock_json (an older deploy made it), so this deploy has to add it
    await deploy(inputFor(1, { client: racing }));
    fake.exec(names.database, OLD_HISTORY);
    expect(lockColumn(fake, names.database)).toBe(0);
    await deploy(inputFor(1, { client: racing, lock: { identity: "stub" } as never }));
    expect(lost).toBe(1);
    expect(lockColumn(fake, names.database)).toBe(1);

    const other = setup();
    await deploy(other.inputFor(1, { client: other.client }));
    other.fake.exec(other.names.database, OLD_HISTORY);
    const failing = withQueries(other.client, async (sql) => {
      if (sql.startsWith(`ALTER TABLE ${DEPLOY_HISTORY_TABLE}`)) throw new Error("D1 is unavailable");
    });
    await expect(deploy(other.inputFor(1, { client: failing, lock: { identity: "stub" } as never }))).rejects.toThrow(/D1 is unavailable/);
  });
});
