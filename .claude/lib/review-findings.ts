/**
 * The marks a reviewer leaves in its review file besides the merge-blocker tag – read by `marathon-state.ts review`,
 * so the triage and the escalation follow the reviewer's mark in the file and not an orchestrator's judgement.
 *
 * `fix now` – a minor gets no fix pass: it is noted for the user. The one exception is a minor whose severity cell
 * says `fix now` (`minor · fix now`); those go to a worker with the blockers and majors.
 *
 * `still open` – in a re-review, the row of a finding the fix pass was to fix and did not. That is what escalates a
 * story; a finding that is new in the re-review gets one more pass.
 *
 * Pure and dependency-free, like `lib/merge-blockers.ts`.
 */

/** The severity cell of a minor: `minor`, `minor · fix now`, `**minor** (fix now)`. */
const MINOR_CELL = /^[*_`]*minor\b/i;
const FIX_NOW = /\bfix[- ]now\b/i;

/** The cells of the table rows whose severity cell says `minor`. */
function minorRows(reviewText: string): { severity: string; cells: string[] }[] {
  const out: { severity: string; cells: string[] }[] = [];
  for (const line of reviewText.split("\n")) {
    const row = line.trim();
    if (!row.startsWith("|") || /^\|[\s:|-]+\|$/.test(row)) continue;
    const cells = row.split("|").map((c) => c.trim()).filter(Boolean);
    const severity = cells.find((c) => MINOR_CELL.test(c));
    if (severity) out.push({ severity, cells });
  }
  return out;
}

/** How many minors of a review file the reviewer marks `fix now` in the severity cell. */
export function countFixNow(reviewText: string): number {
  return minorRows(reviewText).filter((r) => FIX_NOW.test(r.severity)).length;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The minors without the mark, one line each – what the run's summary shows the user instead of fixing them. */
export function notedMinors(reviewText: string, max = 12): string[] {
  return minorRows(reviewText)
    .filter((r) => !FIX_NOW.test(r.severity))
    .slice(0, max)
    .map((r) => clip(r.cells.filter((c) => c !== r.severity && !/^\d+$/.test(c)).join(" · "), 220));
}

const STILL_OPEN = /\bstill[- ]open\b/i;
const QUESTION_CELL = /^[*_`]*question\b/i;

/**
 * How many findings of a re-review the reviewer marks `still open`: table rows that carry the mark, without the
 * rows nobody was to fix – a minor without `fix now`, a question.
 */
export function countStillOpen(reviewText: string): number {
  let n = 0;
  for (const line of reviewText.split("\n")) {
    const row = line.trim();
    if (!row.startsWith("|") || !STILL_OPEN.test(row)) continue;
    const cells = row.split("|").map((c) => c.trim()).filter(Boolean);
    const minor = cells.find((c) => MINOR_CELL.test(c));
    if ((minor && !FIX_NOW.test(minor)) || cells.some((c) => QUESTION_CELL.test(c))) continue;
    n += 1;
  }
  return n;
}
