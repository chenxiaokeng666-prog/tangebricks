// Which migrations have run, keyed so that a renumbered migration is recognised. The assembler numbers an app's
// migrations with one counter across all bricks (`0003_credit-wallet__0002_x.sql`), so a brick that adds a migration
// renumbers every later one. "Has this run?" is therefore decided on the name without its leading counter, never on the
// full name: otherwise a renumbered `ALTER TABLE ... ADD COLUMN` runs a second time, fails, and leaves D1 half-migrated.
// No imports: the sandbox dispatcher and the BYOC plan both use it.

/**
 * The stable identity of an emitted migration: its name without the leading counter the assembler gives it
 * (`0003_credit-wallet__0002_x.sql` -> `credit-wallet__0002_x.sql`).
 */
export function migrationKey(name: string): string {
  return name.replace(/^\d+_/, "");
}

/**
 * A set of applied migration names whose `has` matches by `migrationKey`, so a ledger written with full names (every
 * existing one) still recognises a migration that only moved to a new counter. Iterating yields the names as recorded.
 */
export class AppliedMigrationSet extends Set<string> {
  private readonly byKey = new Set<string>();

  constructor(names: Iterable<string> = []) {
    super();
    for (const name of names) this.add(name);
  }

  override add(name: string): this {
    super.add(name);
    this.byKey.add(migrationKey(name));
    return this;
  }

  override has(name: string): boolean {
    return this.byKey.has(migrationKey(name));
  }

  override delete(name: string): boolean {
    const removed = super.delete(name);
    if (removed && ![...this].some((n) => migrationKey(n) === migrationKey(name))) this.byKey.delete(migrationKey(name));
    return removed;
  }

  override clear(): void {
    super.clear();
    this.byKey.clear();
  }
}
