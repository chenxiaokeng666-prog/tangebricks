export interface MigrationStateBadgeProps {
  testId: string;
  state: "app" | "brick" | "shadow" | "unknown";
}

/** Story 2.14: where a connected project's route group answers from, in the maturity badges' colours. */
export function MigrationStateBadge({ testId, state }: MigrationStateBadgeProps) {
  const classes =
    state === "brick"
      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
      : state === "shadow"
        ? "bg-sky-400/15 text-sky-300 border-sky-400/30"
        : state === "app"
          ? "bg-slate-500/20 text-slate-300 border-slate-500/40"
          : "bg-amber-500/15 text-amber-300 border-amber-500/40";
  const label = state === "brick" ? "On bricks" : state === "shadow" ? "Shadow" : state === "app" ? "App" : "Unknown";
  return (
    <span data-testid={testId} className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold uppercase tracking-wider ${classes}`}>
      {label}
    </span>
  );
}
