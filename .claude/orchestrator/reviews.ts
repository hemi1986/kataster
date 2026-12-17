/**
 * Reviews as data (plan 4.4, T09): what the orchestrator does with what a reviewer says besides deciding on it.
 *
 *   recordReview   the reviewer's JSON becomes a `ReviewRecord`: findings get their IDs (`CR-1`, `AT-1`, … per story), a
 *                  finding the reviewer calls `still-open` in `previous` is the old one again with `stillOpen: true`
 *   nextRound      the round a new review belongs to
 *   renderReview   `docs/reviews/ST-NNN-code-review.md` / `-acceptance.md` in the table form the agents wrote before,
 *                  so `countTagged`, `countFixNow` and `countStillOpen` (and the summary built on them) count in the
 *                  file what is in the JSON
 *   writeReviews   writes the files of a story's latest reviews and commits what changed
 *
 * The file is a view: `run.json` is the source, and the merge renders it again (5.8, step 1). Pure apart from
 * `writeReviews`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, lines, why } from "./git.ts";
import type { Finding, ReviewerName, ReviewOutput, ReviewRecord, StoryRun } from "./types.ts";

export const REVIEW_PREFIX: Record<ReviewerName, string> = { "code-reviewer": "CR", "acceptance-tester": "AT" };
const FILE_SUFFIX: Record<ReviewerName, string> = { "code-reviewer": "code-review", "acceptance-tester": "acceptance" };
const REVIEW_DIR = "docs/reviews";

/** The path of a story's review file of one reviewer, relative to the repository. */
export const reviewPath = (story: string, agent: ReviewerName): string => `${REVIEW_DIR}/${story}-${FILE_SUFFIX[agent]}.md`;

// --------------------------------------------------------------------------
// Records
// --------------------------------------------------------------------------
const idNumber = (id: string): number => {
  const n = Number(id.replace(/^[A-Z]+-/, ""));
  return Number.isInteger(n) ? n : 0;
};

/**
 * The record of a review the reviewer gave. IDs run on per reviewer and story. A finding named `still-open` in `previous`
 * is the earlier finding with its ID and `stillOpen: true`; everything in `findings` is new. Both are listed, the old
 * ones first.
 */
export function recordReview(
  story: Pick<StoryRun, "reviews">,
  agent: ReviewerName,
  output: ReviewOutput,
  facts: { round: number; at: string; commit: string },
): ReviewRecord {
  const earlier = story.reviews.filter((r) => r.agent === agent).flatMap((r) => r.findings);
  const survivors: Finding[] = [];
  for (const p of output.previous) {
    if (p.state !== "still-open") continue;
    const old = [...earlier].reverse().find((f) => f.id === p.id);
    if (old) survivors.push({ ...old, stillOpen: true });
  }
  let next = Math.max(0, ...earlier.map((f) => idNumber(f.id)));
  const fresh: Finding[] = output.findings.map((f) => ({ ...f, id: `${REVIEW_PREFIX[agent]}-${(next += 1)}`, agent, stillOpen: false }));
  return { agent, round: facts.round, at: facts.at, commit: facts.commit, verdict: output.verdict, summary: output.summary, findings: [...survivors, ...fresh], questions: output.questions };
}

const REVIEW_STEPS: readonly string[] = ["code-reviewer", "acceptance-tester"];

/**
 * The round the story's next review belongs to. The reviewers of one review phase share a round; the first review after a
 * pass of the builder takes the highest round so far plus one (`decideReview` judges the highest). A review the run
 * stopped in the middle of (`result: "stopped: …"`) gave no verdict and is not the last review: counted, it would hide
 * the builder pass before it, and the review after `resume` would join the round that asked for the fix.
 */
export function nextRound(story: Pick<StoryRun, "reviews" | "steps">): number {
  const top = Math.max(0, ...story.reviews.map((r) => r.round));
  if (top === 0) return 1;
  const lastReview = Math.max(0, ...story.steps.filter((s) => REVIEW_STEPS.includes(s.step) && !s.result.startsWith("stopped:")).map((s) => s.n));
  return story.steps.some((s) => s.step === "implement" && s.n > lastReview) ? top + 1 : top;
}

/** The latest review of an agent, or undefined. */
export const lastReview = (story: Pick<StoryRun, "reviews">, agent: ReviewerName): ReviewRecord | undefined =>
  [...story.reviews].reverse().find((r) => r.agent === agent);

// --------------------------------------------------------------------------
// Rendering
// --------------------------------------------------------------------------
/**
 * A cell of free text on one line, with nothing in it that the readers of the file would take for a mark of theirs:
 * `merge-blocker: <kind>`, `still open`, and a cell that starts with `minor`. The JSON keeps the words as they were.
 */
function cell(text: string): string {
  return text
    .replace(/\s*\n\s*/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/\bmerge[- ]blocker(\s*):/gi, "merge-blocker –")
    .replace(/\bstill[- ]open\b/gi, "still_open")
    .replace(/^([*_`]*)(minor)\b/i, "$1the $2")
    .trim();
}

const severityCell = (f: Finding): string =>
  [f.severity, f.severity === "minor" && f.fixNow ? "fix now" : "", f.stillOpen ? "still open" : ""].filter(Boolean).join(" · ");

const areaCell = (f: Finding): string => (f.mergeBlocker ? `merge-blocker: ${f.mergeBlocker} – ${cell(f.area)}` : cell(f.area));

const where = (f: Finding): string => `${cell(f.file)}${f.line === null ? "" : `:${f.line}`}`;

export const verdictWords = (record: ReviewRecord): string => {
  if (record.agent === "code-reviewer") return record.verdict === "pass" ? "ready to merge" : "fix blockers first";
  if (record.verdict !== "pass") return "not accepted";
  return record.findings.length ? "accepted with remarks" : "accepted";
};

/** The review file of one record, in the table form the agents write. */
export function renderReview(record: ReviewRecord, story: Pick<StoryRun, "id" | "title">, base: string): string {
  const title = record.agent === "code-reviewer" ? "Code review" : "Acceptance";
  const out = [
    `# ${title} – ${story.id}: ${story.title}`,
    `Base: ${base} · Round: ${record.round} · Reviewed commit: ${record.commit.slice(0, 12)} · Date: ${record.at.slice(0, 10)}`,
    "",
    "_Rendered by `kataster staffellauf` from the run's state; the findings in it are the reviewer's JSON._",
    "",
  ];
  out.push("| # | Severity | Area | File:line | Finding | Source (ADR, rule, glossary, smell) | Suggested direction |", "|---|---|---|---|---|---|---|");
  for (const f of record.findings) {
    out.push(`| ${f.id} | ${severityCell(f)} | ${areaCell(f)} | ${where(f)} | ${cell(f.finding)} | ${cell(f.source)} | ${cell(f.suggestion)} |`);
  }
  if (!record.findings.length) out.push("", "No open finding.");
  if (record.questions.length) {
    out.push("", "## Questions", "");
    for (const q of record.questions) {
      out.push(`- (${q.kind}) ${cell(q.question)} – evidence: ${cell(q.evidence)}`);
      for (const o of q.options) out.push(`  - ${o.key}${o.key === q.recommended ? " (recommended)" : ""}: ${cell(o.answer)} – ${cell(o.consequence)}`);
    }
  }
  out.push("", `Verdict: ${verdictWords(record)}`);
  if (record.summary) out.push("", cell(record.summary));
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}

/** What `writeReviews` writes for a story: the file of each reviewer's latest review. */
export function reviewFiles(story: Pick<StoryRun, "id" | "title" | "reviews">, base: string): { path: string; text: string }[] {
  const files: { path: string; text: string }[] = [];
  for (const agent of ["code-reviewer", "acceptance-tester"] as const) {
    const record = lastReview(story, agent);
    if (record) files.push({ path: reviewPath(story.id, agent), text: renderReview(record, story, base) });
  }
  return files;
}

/**
 * Writes the review files of a story into its worktree and – with `commit` – commits what changed as `message`. A file
 * that already holds the text is left alone, so a second call changes nothing. With `commit: false`
 * (`artifacts.commitReviews: false`) the files are only written: git ignores the directory then.
 */
export function writeReviews(
  worktree: string,
  story: Pick<StoryRun, "id" | "title" | "reviews">,
  opts: { base: string; commit: boolean; message: string },
): { ok: true; changed: string[] } | { ok: false; detail: string } {
  const changed: string[] = [];
  try {
    for (const file of reviewFiles(story, opts.base)) {
      const target = join(worktree, file.path);
      let current: string | null = null;
      try {
        current = readFileSync(target, "utf8");
      } catch {
        current = null;
      }
      if (current === file.text) continue;
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.text, "utf8");
      changed.push(file.path);
    }
  } catch (error) {
    return { ok: false, detail: `writing the review files: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!opts.commit || !changed.length) return { ok: true, changed };
  const added = git(worktree, ["add", "--", ...changed]);
  if (!added.ok) return { ok: false, detail: `git add ${changed.join(" ")}: ${why(added)}` };
  const staged = git(worktree, ["diff", "--cached", "--name-only", "--", ...changed]);
  if (!staged.ok) return { ok: false, detail: `git diff --cached: ${why(staged)}` };
  if (!lines(staged.stdout).length) return { ok: true, changed };
  const committed = git(worktree, ["commit", "-q", "-m", opts.message, "--", ...changed]);
  if (!committed.ok) return { ok: false, detail: `git commit '${opts.message}': ${why(committed)}` };
  return { ok: true, changed };
}
