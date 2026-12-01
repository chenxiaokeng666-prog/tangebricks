import { describe, expect, test } from "vitest";
import {
  assemble,
  availableUpgrades,
  classifyAssembledFile,
  diffAssembledProjects,
  isReadableLock,
  lockOfFiles,
  lockUpgrades,
  upgradeAckKey,
  upgradeRefusals,
  versionChangeKind,
  withHighWaterMarks,
} from "../src/index.ts";
import type { Catalog, ProjectLock } from "../src/index.ts";
import { catalog } from "../catalog.generated.ts";

// Story 6.1: what a deployed lock would move to under the current catalog, which moves are refused, and whether an
// upgrade's diff touches only the lock and generated files.

/** A copy of the catalog with one brick's version replaced (a patch, minor or major release of that brick). */
function withVersion(base: Catalog, id: string, version: string): Catalog {
  const copy = structuredClone(base);
  copy.bricks[id]!.manifest.version = version;
  return copy;
}

const blueprint = {
  project: "upgrade-test",
  identity: "core-auth",
  bricks: ["multi-workspace", { id: "core-auth", config: { authProfile: "paid" } }, "credit-wallet"],
  entities: [],
};

const assembled = (cat: Catalog, opts?: Parameters<typeof assemble>[2]) => {
  const res = assemble(blueprint, cat, opts);
  if (!res.ok) throw new Error(res.errors.join("\n"));
  return res.files;
};

const bump = (version: string, part: "patch" | "minor" | "major") => {
  const [a, b, c] = version.split(".").map(Number) as [number, number, number];
  return part === "major" ? `${a + 1}.0.0` : part === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
};

const BRICK = "credit-wallet";
const current = catalog.bricks[BRICK]!.manifest.version;

describe("versionChangeKind", () => {
  test.each([
    ["1.0.0", "1.0.0", "same"],
    ["1.0.0", "1.0.1", "patch"],
    ["1.0.9", "1.1.0", "minor"],
    ["1.9.9", "2.0.0", "major"],
    ["1.1.0", "1.0.9", "downgrade"],
    ["2.0.0", "1.9.9", "downgrade"],
    ["1.0", "1.0.0", null],
  ])("%s -> %s is %s", (from, to, kind) => {
    expect(versionChangeKind(from, to)).toBe(kind);
  });
});

describe("availableUpgrades: the deployed lock against the current catalog", () => {
  const lockA = lockOfFiles(assembled(catalog))!;

  test("a lock equal to the catalog: no upgrade available", () => {
    const report = availableUpgrades(lockA, catalog);
    expect(report).toMatchObject({ upgradeAvailable: false, highest: null, bricks: [], requiresAcknowledgement: [], downgrades: [] });
  });

  test("a lock with an older patch: upgrade available, patch, nothing to acknowledge", () => {
    const report = availableUpgrades(lockA, withVersion(catalog, BRICK, bump(current, "patch")));
    expect(report.upgradeAvailable).toBe(true);
    expect(report.highest).toBe("patch");
    expect(report.bricks).toEqual([{ id: BRICK, from: current, to: bump(current, "patch"), kind: "patch" }]);
    expect(report.requiresAcknowledgement).toEqual([]);
  });

  test("a major in the catalog: upgrade available, major, and the acknowledgement it needs", () => {
    const to = bump(current, "major");
    const report = availableUpgrades(lockA, withVersion(catalog, BRICK, to));
    expect(report.highest).toBe("major");
    expect(report.requiresAcknowledgement).toEqual([upgradeAckKey(BRICK, to)]);
  });

  test("a lock newer than the catalog: listed as a downgrade, not as an upgrade", () => {
    const report = availableUpgrades(lockA, withVersion(catalog, BRICK, "0.1.0"));
    expect(report.upgradeAvailable).toBe(false);
    expect(report.downgrades.map((d) => d.id)).toEqual([BRICK]);
  });

  test("no deployed lock: nothing to compare, nothing available", () => {
    expect(availableUpgrades(null, catalog).upgradeAvailable).toBe(false);
  });
});

describe("upgradeRefusals: deploying a new lock over the deployed one", () => {
  const lockA = lockOfFiles(assembled(catalog))!;
  const lockOf = (cat: Catalog) => lockOfFiles(assembled(cat))!;

  test("a fresh deploy (no previous lock) is never refused", () => {
    expect(upgradeRefusals(null, lockOf(withVersion(catalog, BRICK, bump(current, "major"))))).toEqual([]);
  });

  test("a patch or a minor passes", () => {
    expect(upgradeRefusals(lockA, lockOf(withVersion(catalog, BRICK, bump(current, "patch"))))).toEqual([]);
    expect(upgradeRefusals(lockA, lockOf(withVersion(catalog, BRICK, bump(current, "minor"))))).toEqual([]);
  });

  test("a major without acknowledgement is refused with UPGRADE_MAJOR_REQUIRES_ACK; acknowledged, it passes", () => {
    const to = bump(current, "major");
    const next = lockOf(withVersion(catalog, BRICK, to));
    const refused = upgradeRefusals(lockA, next);
    expect(refused).toEqual([
      expect.objectContaining({ code: "UPGRADE_MAJOR_REQUIRES_ACK", brick: BRICK, from: current, to, acknowledge: upgradeAckKey(BRICK, to) }),
    ]);
    expect(upgradeRefusals(lockA, next, [upgradeAckKey(BRICK, to)])).toEqual([]);
    expect(upgradeRefusals(lockA, next, [`${BRICK}@${to}`])).toEqual([]);
    // an acknowledgement of another major does not count
    expect(upgradeRefusals(lockA, next, [`${BRICK}@${Number(to.split(".")[0]) + 1}`])).toHaveLength(1);
  });

  test("a downgrade is refused, acknowledged or not", () => {
    const next = lockOf(withVersion(catalog, BRICK, "0.1.0"));
    expect(upgradeRefusals(lockA, next, [`${BRICK}@0`]).map((r) => r.code)).toEqual(["BRICK_DOWNGRADE_REFUSED"]);
  });

  test("the assembler itself refuses the same major without acknowledgement when given the previous lock", () => {
    const to = bump(current, "major");
    const res = assemble(blueprint, withVersion(catalog, BRICK, to), { previousLock: lockA });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join("\n")).toMatch(/UPGRADE_MAJOR_REQUIRES_ACK/);
    expect(assemble(blueprint, withVersion(catalog, BRICK, to), { previousLock: lockA, acknowledgeUpgrades: [upgradeAckKey(BRICK, to)] }).ok).toBe(true);
  });

  test("lockUpgrades lists exactly the moved bricks", () => {
    const next = lockOf(withVersion(catalog, BRICK, bump(current, "patch")));
    expect(lockUpgrades(lockA, next).bricks).toEqual([{ id: BRICK, from: current, to: bump(current, "patch"), kind: "patch" }]);
  });
});

describe("diffAssembledProjects: an upgrade touches only the lock and generated files", () => {
  test("a brick patch release changes the lock alone, and nothing is hand-merged", () => {
    const before = assembled(catalog);
    const after = assembled(withVersion(catalog, BRICK, bump(current, "patch")), { previousLock: lockOfFiles(before)! });
    const diff = diffAssembledProjects(before, after);
    // the lock, and the entry (its build stamp covers the lock); both written by the assembler
    expect(diff.changed).toEqual([
      { path: "project.json", change: "modified", class: "lock" },
      { path: "src/index.ts", change: "modified", class: "generated" },
    ]);
    expect(diff).toMatchObject({ lockChanged: true, handMerged: [], ok: true });
  });

  test("a changed generated file is allowed; a changed user asset is hand-merged and fails the check", () => {
    const before = { "project.json": "{}", "src/index.ts": "// Assembled by @tangebricks/assembler. Do not edit.\nA", "public/index.html": "<p>a</p>" };
    const generatedOnly = {
      ...before,
      "src/index.ts": "// Assembled by @tangebricks/assembler. Do not edit.\nB",
      "migrations/0002_x.sql": "CREATE TABLE x (id TEXT);",
    };
    expect(diffAssembledProjects(before, generatedOnly)).toMatchObject({ ok: true, lockChanged: false, handMerged: [] });
    const assetChanged = { ...before, "public/index.html": "<p>b</p>" };
    expect(diffAssembledProjects(before, assetChanged)).toMatchObject({ ok: false, handMerged: ["public/index.html"] });
    // a file that loses its generated header in the new build is not generated any more
    const headerLost = { ...before, "src/index.ts": "export const handWritten = 1;" };
    expect(diffAssembledProjects(before, headerLost).handMerged).toEqual(["src/index.ts"]);
  });

  test("classifyAssembledFile knows the lock, the assembler's headers, its JSON and migrations, and nothing else", () => {
    expect(classifyAssembledFile("project.json", "{}")).toBe("lock");
    expect(classifyAssembledFile("src/privacy.generated.ts", "// Emitted by @tangebricks/assembler. Do not edit directly.\n")).toBe("generated");
    // story 6.15: a project assembled before the package rename carries the old headers, and they are still the assembler's
    expect(classifyAssembledFile("src/index.ts", "// Assembled by @poc/assembler. Do not edit: change the blueprint and assemble again.\n")).toBe("generated");
    expect(classifyAssembledFile("src/privacy.generated.ts", "// Emitted by @poc/assembler. Do not edit directly.\n")).toBe("generated");
    expect(classifyAssembledFile("openapi.json", "{}")).toBe("generated");
    expect(classifyAssembledFile("migrations/0001_a.sql", "CREATE TABLE a (id TEXT);")).toBe("generated");
    expect(classifyAssembledFile("public/app.js", "// Assembled by @tangebricks/assembler")).toBe("authored");
    expect(classifyAssembledFile("src/custom.ts", "export {};")).toBe("authored");
  });

  test("every file the assembler emits for a real project is the lock or generated", () => {
    const files = assembled(catalog);
    const authored = Object.entries(files)
      .filter(([path, text]) => classifyAssembledFile(path, text) === "authored")
      .map(([path]) => path);
    expect(authored).toEqual([]);
  });
});

describe("lockOfFiles", () => {
  test("reads project.json; null without it or when it does not parse", () => {
    const lock: ProjectLock = { project: "p", bricks: [{ id: "a", version: "1.0.0" }] };
    expect(lockOfFiles({ "project.json": JSON.stringify(lock) })).toEqual(lock);
    expect(lockOfFiles({})).toBeNull();
    expect(lockOfFiles({ "project.json": "{not json" })).toBeNull();
    expect(lockOfFiles(null)).toBeNull();
  });
});

describe("isReadableLock and withHighWaterMarks", () => {
  test("a readable lock has bricks: [{ id, version x.y.z }]", () => {
    expect(isReadableLock({ bricks: [{ id: "a", version: "1.0.0" }] })).toBe(true);
    expect(isReadableLock({ bricks: [] })).toBe(true);
    for (const bad of [null, [], {}, { bricks: "a" }, { bricks: [{ id: "a" }] }, { bricks: [{ id: "a", version: "1.0" }] }, { bricks: [null] }])
      expect(isReadableLock(bad)).toBe(false);
  });

  test("a brick missing from the live lock is checked against the highest version it ever ran; present ones against the live lock", () => {
    const live: ProjectLock = { bricks: [{ id: "a", version: "1.0.0" }] };
    const history: ProjectLock[] = [
      {
        bricks: [
          { id: "a", version: "1.2.0" },
          { id: "b", version: "1.4.0" },
        ],
      },
      { bricks: [{ id: "b", version: "1.10.0" }] },
    ];
    expect(withHighWaterMarks(live, history, ["a", "b", "c"]).bricks).toEqual([
      { id: "a", version: "1.0.0" },
      { id: "b", version: "1.10.0" },
    ]);
    // added back at the next major: refused like a direct major; older: a downgrade
    const effective = withHighWaterMarks(live, history, ["a", "b"]);
    expect(
      upgradeRefusals(effective, {
        bricks: [
          { id: "a", version: "1.0.0" },
          { id: "b", version: "2.0.0" },
        ],
      }).map((r) => r.code),
    ).toEqual(["UPGRADE_MAJOR_REQUIRES_ACK"]);
    expect(
      upgradeRefusals(effective, {
        bricks: [
          { id: "a", version: "1.0.0" },
          { id: "b", version: "1.4.0" },
        ],
      }).map((r) => r.code),
    ).toEqual(["BRICK_DOWNGRADE_REFUSED"]);
    // a brick not asked for adds nothing
    expect(withHighWaterMarks(live, history, ["a"])).toBe(live);
  });
});
