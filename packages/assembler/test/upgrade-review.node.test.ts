import { describe, expect, test } from "vitest";
import { assemble, buildUpgradeReview, changelogExcerpt, lockOfFiles, parseChangelog, upgradeAckKey } from "../src/index.ts";
import type { Catalog, ProjectLock } from "../src/index.ts";
import { catalog } from "../catalog.generated.ts";

// Story 6.3: the upgrade review: per brick whose version moves, the version change and its acknowledgement, the
// changelog excerpt, the migrations it adds (destructive ones flagged) and the settings that change or need a value.

const BRICK = "credit-wallet";
const OTHER = "multi-workspace";
const blueprint = {
  project: "review-test",
  identity: "core-auth",
  bricks: ["multi-workspace", "core-auth", BRICK],
  entities: [],
};

function assembled(cat: Catalog): Record<string, string> {
  const res = assemble(blueprint, cat);
  if (!res.ok) throw new Error(res.errors.join("\n"));
  return res.files;
}

/** A release of one brick: a new version, its changelog, and optionally a migration and settings. */
function release(base: Catalog, id: string, version: string, change: (entry: Catalog["bricks"][string]) => void = () => {}): Catalog {
  const copy = structuredClone(base);
  const entry = copy.bricks[id]!;
  entry.manifest.version = version;
  change(entry);
  return copy;
}

const nextOf = (cat: Catalog, ids: readonly string[]) => new Map(ids.map((id) => [id, cat.bricks[id]!.manifest.version]));
const IDS = ["multi-workspace", "core-auth", BRICK];

describe("parseChangelog", () => {
  test("keeps the x.y.z sections (title and notes, newest first), skips the others, and cuts long ones", () => {
    const md = [
      "# Changelog",
      "",
      "## Unreleased — not yet",
      "- pending",
      "## 1.3.1 — a fix",
      "",
      "- fixed <b>this</b>",
      "## 1.3.0",
      "- added",
      "## 1.0.0 — initial versioned release",
    ].join("\r\n");
    const parsed = parseChangelog(md);
    expect(Object.keys(parsed)).toEqual(["1.3.1", "1.3.0", "1.0.0"]);
    expect(parsed["1.3.1"]).toBe("a fix\n\n- fixed <b>this</b>");
    expect(parsed["1.3.0"]).toBe("- added");
    expect(parsed["1.0.0"]).toBe("initial versioned release");
    const long = parseChangelog(`## 2.0.0\n${"x".repeat(5000)}`, 100)["2.0.0"]!;
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long.endsWith("[…]")).toBe(true);
  });

  test("the catalog carries every brick's changelog, bounded", () => {
    for (const [id, entry] of Object.entries(catalog.bricks)) {
      expect(entry.changelog, id).toBeDefined();
      expect(entry.changelog![entry.manifest.version], `${id} notes for its own version`).toBeDefined();
      for (const text of Object.values(entry.changelog!)) expect(text.length).toBeLessThanOrEqual(2000);
    }
  });

  test("an excerpt lists the versions after from up to to, oldest first, and to with no notes when missing", () => {
    const log = { "2.0.0": "major", "1.4.0": "minor", "1.3.1": "patch", "1.3.0": "base" };
    expect(changelogExcerpt(log, "1.3.0", "1.4.0")).toEqual([
      { version: "1.3.1", notes: "patch" },
      { version: "1.4.0", notes: "minor" },
    ]);
    expect(changelogExcerpt(log, "1.4.0", "1.5.0")).toEqual([{ version: "1.5.0", notes: null }]);
    expect(changelogExcerpt(undefined, "1.0.0", "1.0.1")).toEqual([{ version: "1.0.1", notes: null }]);
  });
});

describe("buildUpgradeReview", () => {
  const filesA = assembled(catalog);
  const lockA = lockOfFiles(filesA)!;
  const from = lockA.bricks!.find((b) => b.id === BRICK)!.version;
  const [maj, min, pat] = from.split(".").map(Number) as [number, number, number];

  test("nothing deployed, or nothing moving: an empty review", () => {
    expect(buildUpgradeReview({ baseline: null, next: nextOf(catalog, IDS), catalog })).toEqual({ bricks: [] });
    expect(buildUpgradeReview({ baseline: lockA, next: nextOf(catalog, IDS), catalog, previousFiles: filesA })).toEqual({ bricks: [] });
  });

  test("a patch of one brick: its version change and notes, no migrations, no settings changes", () => {
    const to = `${maj}.${min}.${pat + 1}`;
    const cat = release(catalog, BRICK, to, (e) => {
      e.changelog = { [to]: "fixes a rounding error", ...e.changelog };
    });
    const review = buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA, nextFiles: assembled(cat) });
    expect(review.bricks).toEqual([
      {
        id: BRICK,
        from,
        to,
        kind: "patch",
        acknowledgement: null,
        changelog: [{ version: to, notes: "fixes a rounding error" }],
        migrations: [],
        settings: [],
        settingErrors: [],
      },
    ]);
  });

  test("a minor adding a migration and a setting with no valid default: the migration by name, the setting as needing a value", () => {
    const to = `${maj}.${min + 1}.0`;
    const cat = release(catalog, BRICK, to, (e) => {
      e.manifest.migrations = [...e.manifest.migrations, "migrations/0099_review_column.sql"];
      e.files["migrations/0099_review_column.sql"] = "ALTER TABLE cw_wallets ADD COLUMN review_note TEXT;\n";
      e.manifest.settings = {
        ...e.manifest.settings,
        reviewContact: { type: "string", default: "", maxLength: 100, pattern: "^[a-z]+@[a-z.]+$", since: to },
        reviewLimit: { type: "integer", min: 0, max: 10, default: 3, since: to },
      };
      // no changelog section for `to`
    });
    const review = buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA });
    const brick = review.bricks[0]!;
    expect(brick).toMatchObject({ id: BRICK, from, to, kind: "minor", acknowledgement: null });
    expect(brick.changelog).toEqual([{ version: to, notes: null }]);
    expect(brick.migrations).toEqual([{ name: "0099_review_column.sql" }]);
    expect(brick.settings).toEqual([
      { setting: "reviewContact", change: "added", to: "", needsValue: true },
      { setting: "reviewLimit", change: "added", to: 3 },
    ]);
    // with the next build, the migration is named as the build runs it; the blueprint sets the contact, so the build
    // assembles and nothing needs a value
    const configured = assemble({ ...blueprint, bricks: [...blueprint.bricks.slice(0, 2), { id: BRICK, config: { reviewContact: "ops@example.com" } }] }, cat);
    if (!configured.ok) throw new Error(configured.errors.join("\n"));
    const withBuild = buildUpgradeReview({
      baseline: lockA,
      next: nextOf(cat, IDS),
      catalog: cat,
      previousFiles: filesA,
      nextFiles: configured.files,
      blueprintConfig: { [BRICK]: { reviewContact: "ops@example.com" } },
    });
    expect(withBuild.bricks[0]!.migrations).toEqual([{ name: expect.stringMatching(new RegExp(`^\\d{4}_${BRICK}__0099_review_column\\.sql$`)) }]);
    expect(withBuild.bricks[0]!.settings.find((s) => s.setting === "reviewContact")).toEqual({ setting: "reviewContact", change: "added", to: "" });
  });

  test("a destructive migration is flagged; a default that changes and a removed setting are listed", () => {
    const to = `${maj}.${min + 1}.0`;
    const [firstSetting, firstDef] = Object.entries(catalog.bricks[BRICK]!.manifest.settings)[0]!;
    const cat = release(catalog, BRICK, to, (e) => {
      e.manifest.migrations = [...e.manifest.migrations, "migrations/0099_drop.sql"];
      e.files["migrations/0099_drop.sql"] = "DROP TABLE cw_wallets;\n";
      const settings = { ...e.manifest.settings };
      delete settings[firstSetting];
      const [secondSetting, secondDef] = Object.entries(settings)[0]!;
      if (secondDef.type !== "integer" && secondDef.type !== "string") throw new Error(`unexpected setting type ${secondDef.type}`);
      settings[secondSetting] =
        secondDef.type === "integer"
          ? { ...secondDef, default: secondDef.min === secondDef.default ? secondDef.max : secondDef.min }
          : { ...secondDef, default: `${secondDef.default}x` };
      e.manifest.settings = settings;
    });
    const review = buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA });
    const brick = review.bricks[0]!;
    expect(brick.migrations).toHaveLength(1);
    expect(brick.migrations![0]!.name).toBe("0099_drop.sql");
    expect(brick.migrations![0]!.destructive).toBeTruthy();
    expect(brick.settings.find((s) => s.setting === firstSetting)).toEqual({ setting: firstSetting, change: "removed", from: firstDef.default });
    expect(brick.settings.some((s) => s.change === "default-changed")).toBe(true);
    // the removed setting is refused by the settings check (story 6.1's UPGRADE_REFUSED), and the review says so
    expect(brick.settingErrors.join("\n")).toContain(`setting ${BRICK}.${firstSetting}`);
    // a caller's own analysis (Studio's deploy plan) decides what is destructive
    const custom = buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA, destructive: () => null });
    expect(custom.bricks[0]!.migrations).toEqual([{ name: "0099_drop.sql" }]);
  });

  test("a major shows its acknowledgement, needed or given; notes with markup stay plain text", () => {
    const to = `${maj + 1}.0.0`;
    const notes = '<script>alert("x")</script> breaking: <img src=x onerror=alert(1)>';
    const cat = release(catalog, BRICK, to, (e) => {
      e.changelog = { [to]: notes, ...e.changelog };
    });
    const needed = buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA });
    expect(needed.bricks[0]).toMatchObject({ kind: "major", acknowledgement: { key: upgradeAckKey(BRICK, to), acknowledged: false } });
    expect(needed.bricks[0]!.changelog).toEqual([{ version: to, notes }]);
    const given = buildUpgradeReview({
      baseline: lockA,
      next: nextOf(cat, IDS),
      catalog: cat,
      previousFiles: filesA,
      acknowledgeUpgrades: [upgradeAckKey(BRICK, to)],
    });
    expect(given.bricks[0]!.acknowledgement).toEqual({ key: upgradeAckKey(BRICK, to), acknowledged: true });
    // MCP's compact form cuts the notes harder
    expect(
      buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat, notesMax: 20 }).bricks[0]!.changelog[0]!.notes!.length,
    ).toBeLessThanOrEqual(20);
  });

  test("without the deployed build the migrations are unknown; a brick of another lock is reviewed from that lock", () => {
    const to = `${maj}.${min}.${pat + 1}`;
    const cat = release(catalog, BRICK, to);
    expect(buildUpgradeReview({ baseline: lockA, next: nextOf(cat, IDS), catalog: cat }).bricks[0]!.migrations).toBeNull();
    // a removed-and-re-added brick appears in the baseline with its version only (a high-water mark): no settings diff
    const baseline: ProjectLock = { bricks: [...lockA.bricks!.filter((b) => b.id !== OTHER), { id: OTHER, version: "0.9.0" }] };
    const review = buildUpgradeReview({ baseline, next: nextOf(cat, IDS), catalog: cat, previousFiles: filesA });
    expect(review.bricks.map((b) => b.id).sort()).toEqual([BRICK, OTHER].sort());
    expect(review.bricks.find((b) => b.id === OTHER)).toMatchObject({ from: "0.9.0", settings: [] });
  });
});
