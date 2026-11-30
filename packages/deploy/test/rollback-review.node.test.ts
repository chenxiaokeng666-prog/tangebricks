import { describe, expect, test } from "vitest";
import { D1_TIME_TRAVEL_RETENTION_DAYS, describeDataRestoreWindow, reviewRollbackSchema } from "../src/rollback-review.ts";

// Story 6.4: a rollback restores the code by default and keeps the data. Whether older code fits the schema is judged on
// the migrations since the target; a data restore states its loss window in plain words.

const side = (migrations: Record<string, string>) => ({ appliedMigrations: Object.keys(migrations), appliedMigrationSql: migrations });
const BASE = { "0001_app__0001_orders.sql": "CREATE TABLE orders (id TEXT PRIMARY KEY, total REAL);" };

describe("reviewRollbackSchema", () => {
  test("no migration since the target: code only, the data is kept as it is", () => {
    const review = reviewRollbackSchema(side(BASE), side(BASE));
    expect(review).toMatchObject({ codeOnlyAllowed: true, migrationsSinceTarget: [] });
    expect(review.note).toContain("data is kept");
  });

  test("additive migrations since the target (a table, a nullable or defaulted column, an index): allowed, and the note says older code runs on the newer schema", () => {
    const current = side({
      ...BASE,
      "0002_app__0002_invoices.sql": "CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY);",
      "0003_app__0003_note.sql": "ALTER TABLE orders ADD COLUMN note TEXT;\nALTER TABLE orders ADD COLUMN flags INTEGER NOT NULL DEFAULT 0;",
      "0004_app__0004_idx.sql": "CREATE INDEX IF NOT EXISTS orders_total_idx ON orders(total);",
    });
    const review = reviewRollbackSchema(current, side(BASE));
    expect(review.codeOnlyAllowed).toBe(true);
    expect(review.migrationsSinceTarget.map((m) => [m.name, m.additive])).toEqual([
      ["0002_app__0002_invoices.sql", true],
      ["0003_app__0003_note.sql", true],
      ["0004_app__0004_idx.sql", true],
    ]);
    expect(review.note).toMatch(/older code runs on the current schema, which has 3 newer migration/);
  });

  test("a migration since the target that drops or rewrites is not additive: code-only refused, with the reason", () => {
    const current = side({ ...BASE, "0002_app__0002_drop_total.sql": "ALTER TABLE orders DROP COLUMN total;" });
    const review = reviewRollbackSchema(current, side(BASE));
    expect(review.codeOnlyAllowed).toBe(false);
    expect(review.migrationsSinceTarget).toEqual([{ name: "0002_app__0002_drop_total.sql", additive: false, reason: expect.stringContaining('"total"') }]);
    expect(review.note).toMatch(/code-only rollback is refused/);
    const backfill = reviewRollbackSchema(side({ ...BASE, "0002_app__0002_backfill.sql": "UPDATE orders SET total = 0 WHERE total IS NULL;" }), side(BASE));
    expect(backfill.codeOnlyAllowed).toBe(false);
  });

  test("a migration whose SQL is not on record cannot be shown to only add", () => {
    const review = reviewRollbackSchema({ appliedMigrations: [...Object.keys(BASE), "0002_x.sql"], appliedMigrationSql: BASE }, side(BASE));
    expect(review.codeOnlyAllowed).toBe(false);
    expect(review.migrationsSinceTarget[0]!.reason).toMatch(/not on record/);
  });

  test("keyed: a migration renumbered by a later brick migration is the same one, not a newer one", () => {
    const target = side({ "0001_a__0001_x.sql": "CREATE TABLE x (id TEXT);", "0002_b__0001_y.sql": "CREATE TABLE y (id TEXT);" });
    const current = side({
      "0001_a__0001_x.sql": "CREATE TABLE x (id TEXT);",
      "0002_a__0002_z.sql": "CREATE TABLE z (id TEXT);",
      "0003_b__0001_y.sql": "CREATE TABLE y (id TEXT);",
    });
    expect(reviewRollbackSchema(current, target).migrationsSinceTarget.map((m) => m.name)).toEqual(["0002_a__0002_z.sql"]);
  });
});

describe("describeDataRestoreWindow", () => {
  const now = Date.parse("2026-11-30T14:39:30.000Z");

  test("states the loss window in plain words: the bookmark's time, and how long ago", () => {
    const w = describeDataRestoreWindow("2026-11-30T14:02:00.000Z", now);
    expect(w).toMatchObject({ takenAt: "2026-11-30T14:02:00.000Z", minutesAgo: 37, ago: "about 37 minutes ago", expired: false, pastFreePlanRetention: false });
    expect(w.sentence).toBe("Restoring data loses every write made since 14:02 UTC on 2026-11-30 (about 37 minutes ago).");
    expect(describeDataRestoreWindow("2026-11-30T14:39:10.000Z", now).ago).toBe("less than a minute ago");
    expect(describeDataRestoreWindow("2026-11-30T10:00:00.000Z", now).ago).toBe("about 5 hours ago");
    expect(describeDataRestoreWindow("2026-11-25T10:00:00.000Z", now).ago).toBe("about 5 days ago");
  });

  test("retention: past 7 days only a Workers Paid account still has it; past 30 days it is expired", () => {
    expect(D1_TIME_TRAVEL_RETENTION_DAYS).toEqual({ paid: 30, free: 7 });
    const day = 24 * 60 * 60 * 1000;
    expect(describeDataRestoreWindow(new Date(now - 6 * day).toISOString(), now)).toMatchObject({ pastFreePlanRetention: false, expired: false });
    expect(describeDataRestoreWindow(new Date(now - 8 * day).toISOString(), now)).toMatchObject({ pastFreePlanRetention: true, expired: false });
    expect(describeDataRestoreWindow(new Date(now - 31 * day).toISOString(), now)).toMatchObject({ pastFreePlanRetention: true, expired: true });
    expect(() => describeDataRestoreWindow("not a time", now)).toThrow();
  });
});
