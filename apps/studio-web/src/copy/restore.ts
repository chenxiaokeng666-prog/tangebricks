// Story 6.4 (moved here in story 8.5 from the rollback dialog, so the rollback sheet (story 11.5) and the Inbox's approval request share it).

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Story 6.4 review: a restore point's time for people ("14:02 UTC on 30 Nov 2026"), how long ago that is now, and the
 * loss-window sentence, worked out when shown (the dialog and the pending approval), never copied from an older answer.
 */
export function describeRestoreWindow(takenAt: string, now: number = Date.now()): { when: string; ago: string; sentence: string } {
  const at = new Date(takenAt);
  if (Number.isNaN(at.getTime())) return { when: takenAt, ago: "time unknown", sentence: `Restoring data loses every write made since ${takenAt}.` };
  const pad = (n: number) => String(n).padStart(2, "0");
  const when = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC on ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
  const minutes = Math.max(0, Math.floor((now - at.getTime()) / 60_000));
  const hours = Math.round(minutes / 60);
  const ago =
    minutes < 1
      ? "less than a minute ago"
      : minutes < 90
        ? `about ${minutes} minute${minutes === 1 ? "" : "s"} ago`
        : hours < 48
          ? `about ${hours} hours ago`
          : `about ${Math.round(hours / 24)} days ago`;
  return { when, ago, sentence: `Restoring data loses every write made since ${when} (${ago}).` };
}
