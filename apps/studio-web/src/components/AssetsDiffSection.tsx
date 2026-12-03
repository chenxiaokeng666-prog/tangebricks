import type { AssetsDiff } from "@tangebricks/blueprint";

// Story 3.1: the public page files (static assets) a change adds, removes or edits. They are served to anyone, without the
// access key, on the app's own origin, so a reviewer sees every file with its size and hash and the changed lines, under a
// banner asking for a code review.

const shortHash = (hash: string) => hash.slice(0, 12);
const bytes = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KiB`);

function DiffLines({ text, label }: { text: string; label: string }) {
  return (
    <pre
      aria-label={label}
      tabIndex={0}
      className="mt-1 max-h-72 overflow-auto rounded-sm bg-surface-base border border-border p-2 font-mono text-[11px] leading-snug whitespace-pre"
    >
      {text.split("\n").map((line, i) => {
        const tone =
          line.startsWith("+++") || line.startsWith("---")
            ? "text-text-muted"
            : line.startsWith("+")
              ? "text-emerald-300"
              : line.startsWith("-")
                ? "text-red-300"
                : "text-text-secondary";
        return (
          <div key={i} data-testid="assets-diff-line" className={tone}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

export function AssetsDiffSection({ assets }: { assets: AssetsDiff | undefined }) {
  if (!assets || assets.added.length + assets.removed.length + assets.changed.length === 0) return null;
  return (
    <div data-testid="diff-section-assets" className="space-y-2">
      <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">Public Page Files</div>
      {assets.requiresHumanApproval && (
        <div
          role="alert"
          data-testid="assets-review-banner"
          className="p-2 rounded-sm bg-amber-500/15 border border-amber-400/60 text-amber-200 text-[11px] font-semibold"
        >
          Public page files change — review the code. These files are served to anyone, without the access key, on the app&apos;s own address.
        </div>
      )}
      {assets.added.map((f) => (
        <div
          key={`asset-add-${f.path}`}
          data-testid={`asset-added-${f.path}`}
          className="p-2 rounded-sm bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px]"
        >
          <div className="font-mono">
            + {f.path} ({bytes(f.size)}, sha256 {shortHash(f.sha256)})
          </div>
          <DiffLines
            text={f.preview
              .split("\n")
              .map((l) => `+${l}`)
              .join("\n")}
            label={`New file ${f.path}`}
          />
          {f.truncated && <div className="mt-1 text-text-muted">The file is longer than shown; compare its sha256.</div>}
        </div>
      ))}
      {assets.removed.map((f) => (
        <div
          key={`asset-rem-${f.path}`}
          data-testid={`asset-removed-${f.path}`}
          className="p-2 rounded-sm bg-red-500/10 border border-red-500/30 text-red-300 font-mono text-[11px]"
        >
          - {f.path} ({bytes(f.size)}, sha256 {shortHash(f.sha256)})
        </div>
      ))}
      {assets.changed.map((f) => (
        <div
          key={`asset-chg-${f.path}`}
          data-testid={`asset-changed-${f.path}`}
          className="p-2 rounded-sm bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px]"
        >
          <div className="font-mono">
            ~ {f.path}: {bytes(f.before.size)} → {bytes(f.after.size)}, sha256 {shortHash(f.before.sha256)} → {shortHash(f.after.sha256)}
          </div>
          <DiffLines text={f.diff} label={`Changes to ${f.path}`} />
          {f.truncated && <div className="mt-1 text-text-muted">The diff was cut: not every changed line is shown. Compare the sha256 values.</div>}
        </div>
      ))}
    </div>
  );
}
