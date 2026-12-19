/**
 * The orchestrator's two decisions that read a whole story or run and give a verdict: what follows a review round
 * (`decideReview`, table 5.4) and whether a run may start another story (`stopReason`, 5.5).
 *
 * Pure: no file, no process, no clock. The code judges the reviewers' judgement (E12): the `verdict` a reviewer
 * gives can only make the outcome stricter than the findings do, never milder.
 */
import type { BacklogEntry, BlockKind, Finding, Limits, ReviewerName, ReviewRecord, RunState, SiblingFinding, StopReason, StoryRun } from "./types.ts";
import { pickNext } from "./scheduler.ts";
import { REVIEWERS } from "./types.ts";

export type ReviewDecision =
  | { next: "merge" }
  | { next: "fix"; findings: Finding[]; again: ReviewerName[] }
  | { next: "block"; kind: BlockKind; detail: string };

/** The reviews of the current round: the records with the highest `round`. Empty when the story has none. */
export function currentRound(story: Pick<StoryRun, "reviews">): ReviewRecord[] {
  const top = Math.max(0, ...story.reviews.map((r) => r.round));
  return story.reviews.filter((r) => r.round === top);
}

const blocking = (f: Finding): boolean => f.severity === "blocker" || f.severity === "major" || f.mergeBlocker !== null;

/**
 * The findings a blocked story has open, the ones a user can accept (unless one is a merge blocker) or send back for one
 * more round: those of the order the round limit held back, else the blocking ones of the last review round. A story that
 * the limit stopped over red checks or a conflict has none.
 */
export function openFindings(story: Pick<StoryRun, "reviews" | "stalled" | "blocked">): Finding[] {
  if (story.blocked?.kind === "fix-rounds") return story.stalled?.kind === "findings" ? story.stalled.findings : [];
  return currentRound(story).flatMap((r) => r.findings).filter(blocking);
}
const fixNowMinor = (f: Finding): boolean => f.severity === "minor" && f.fixNow && f.mergeBlocker === null;
const where = (f: Finding): string => `${f.id} (${f.file}${f.line === null ? "" : `:${f.line}`})`;

/**
 * What follows the last review of a round. The first row that applies decides:
 *
 *   1  a finding is `stillOpen` and is a blocker, a major or a merge blocker            → block `still-open`
 *   2  a reviewer says `block`                                                          → block `review-block`
 *   3  a blocker, a major or a merge blocker, or the acceptance tester says `fix`        → fix with these findings
 *      and every `fixNow` minor; `again` – every reviewer who found a merge blocker, and the acceptance tester
 *      unless it says `pass` – runs again before the merge
 *   4  `fixNow` minors and the round for them is not used up (`minorRound`)               → fix with them alone,
 *      `again` empty. At `maxFixRounds` the story merges instead and the minors are noted: no story is blocked
 *      for a minor
 *   5  otherwise                                                                         → merge
 *
 * Row 3 holds also when the acceptance tester says `fix` for `fixNow` minors alone: the code cannot see whether the verdict
 * or the rating is wrong, and a wrongly rated rule break must not pass unchecked. That minors alone are a `pass` is said
 * by the prompt (`prompts/review.md`, `REVIEW_FIELDS`), not enforced here.
 *
 * A question alone never blocks, whatever its kind: a reviewer who cannot let the story pass without the answer says
 * `block`. A `technical` one is noted with the reviewer's recommendation (`machine.ts`), as in the marathon.
 *
 * `fix` does not look at `maxFixRounds` (only row 4 does): whoever sends the story back to work does, in
 * `backToWork` (`machine.ts`).
 */
export function decideReview(story: StoryRun, limits: Limits): ReviewDecision {
  const records = currentRound(story);
  if (!records.length) throw new Error(`${story.id}: no review to decide on`);
  const findings = records.flatMap((r) => r.findings);

  const survivors = findings.filter((f) => f.stillOpen && blocking(f));
  if (survivors.length) {
    return { next: "block", kind: "still-open", detail: `${survivors.map(where).join(", ")} still open after the fix round that was to fix ${survivors.length === 1 ? "it" : "them"}` };
  }

  const blocker = records.find((r) => r.verdict === "block");
  if (blocker) {
    return { next: "block", kind: "review-block", detail: `${blocker.agent} says the story cannot be solved as it is${blocker.questions[0] ? `: ${blocker.questions[0].question}` : ""}` };
  }

  const notAccepted = records.some((r) => r.agent === "acceptance-tester" && r.verdict === "fix");
  if (findings.some(blocking) || notAccepted) {
    const again = REVIEWERS.filter((agent) =>
      records.some((r) => r.agent === agent && (r.findings.some((f) => f.mergeBlocker !== null) || (agent === "acceptance-tester" && r.verdict !== "pass"))));
    return { next: "fix", findings: findings.filter((f) => blocking(f) || fixNowMinor(f)), again };
  }

  const minors = findings.filter(fixNowMinor);
  if (minors.length && !story.minorRound && story.fixRounds < limits.maxFixRounds) return { next: "fix", findings: minors, again: [] };
  return { next: "merge" };
}

/** Whether a `fix` decision is the one round for `fixNow` minors alone (row 4) – the story then sets `minorRound`. */
export function isMinorRound(decision: ReviewDecision): boolean {
  return decision.next === "fix" && decision.again.length === 0 && decision.findings.length > 0 && decision.findings.every(fixNowMinor);
}

// --------------------------------------------------------------------------
// Whether the run goes on
// --------------------------------------------------------------------------
/** The tech task that sets up the foundation – the user looks at it before the next stories build on it. */
const FOUNDATION_TYPE = "tech-task";

/** What the run cannot know from its own state; the driver reads it and passes it in. */
export interface StopFacts {
  /** Why the integration branch is red (a merge whose tree differs, a bookkeeping call that failed); null = it is not. */
  integrationRed: string | null;
  /** Why the harness cannot be used (key expired, rate limit waited out); null = it can. */
  harnessUnavailable: string | null;
  /** The user pressed Ctrl+C. */
  interrupted: boolean;
  /** What the run has used; null when it was not read (no budget is set). */
  usage: { tokens: number; costUsd: number | null } | null;
  /** The story that would start next, or null when no story can start. */
  next: { id: string; type: string } | null;
}

const stories = (n: number): string => `${n} ${n === 1 ? "story" : "stories"}`;
const fmtTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

/**
 * Why no further story may start, or null when the next one may. The first reason that applies is returned, in this
 * order: a red integration branch, an unusable harness, an interrupt, the budget, blocked stories in a row, the story
 * limit, the foundation gate, nothing left to start.
 *
 * It only keeps new stories from starting; a story that is under way is finished. (A red integration branch and an
 * unusable harness also keep it from starting new steps – the driver's business.) The story limit and the
 * foundation gate need a next story: without one the reason is `nothing-left`.
 */
export function stopReason(run: Pick<RunState, "limits" | "stories" | "consecutiveBlocked">, facts: StopFacts): { reason: StopReason; detail: string } | null {
  const l = run.limits;
  if (facts.integrationRed !== null) return { reason: "integration-red", detail: facts.integrationRed };
  if (facts.harnessUnavailable !== null) return { reason: "harness-unavailable", detail: facts.harnessUnavailable };
  if (facts.interrupted) return { reason: "interrupted", detail: "the run was interrupted" };
  if (facts.usage) {
    if (l.budgetTokens !== null && facts.usage.tokens >= l.budgetTokens) {
      return { reason: "budget", detail: `the token budget is used up: ${fmtTokens(facts.usage.tokens)} of ${fmtTokens(l.budgetTokens)}` };
    }
    if (l.budgetUsd !== null && facts.usage.costUsd !== null && facts.usage.costUsd >= l.budgetUsd) {
      return { reason: "budget", detail: `the cost budget is used up: $${facts.usage.costUsd.toFixed(2)} of $${l.budgetUsd.toFixed(2)}` };
    }
  }
  if (run.consecutiveBlocked >= l.maxFailures) {
    return { reason: "max-failures", detail: `${stories(run.consecutiveBlocked)} in a row ended blocked (limit ${l.maxFailures})` };
  }
  if (!facts.next) return { reason: "nothing-left", detail: "no story is left that can start" };
  const started = Object.keys(run.stories);
  if (!started.includes(facts.next.id) && started.length >= l.maxStories) {
    return { reason: "max-stories", detail: `the run has started ${stories(started.length)} (limit ${l.maxStories})` };
  }
  if (l.gateFoundation && facts.next.type !== FOUNDATION_TYPE) {
    const foundation = Object.values(run.stories).filter((s) => s.type === FOUNDATION_TYPE && s.phase === "done").map((s) => s.id);
    if (foundation.length) {
      return { reason: "foundation-gate", detail: `${foundation.join(", ")} merged and ${facts.next.id} is no foundation task – the user reviews the foundation before the next stories build on it` };
    }
  }
  return null;
}

/**
 * The limits of a run: the configuration's, with what the command line sets over it. `startRun` and the rehearsal
 * (`rehearse`) both take them from here, so `--max-stories` and `--budget-usd` mean the same in both.
 */
export function runLimits(config: Limits, overrides: { maxStories?: number; budgetUsd?: number } = {}): Limits {
  const limits = { ...config };
  if (overrides.maxStories !== undefined) limits.maxStories = overrides.maxStories;
  if (overrides.budgetUsd !== undefined) limits.budgetUsd = overrides.budgetUsd;
  return limits;
}

/**
 * The story that starts next when nothing runs: the first entry in backlog order that no run has taken (`taken`), that has
 * no open dependency, no checklist item that only a person can do (`human`, I3) and – when `only` is set – is named in it.
 * It is `pickNext` (`scheduler.ts`) with an empty run, kept for callers that have nothing running; the driver and the
 * rehearsal choose with `pickNext` itself.
 */
export function nextEntry(entries: readonly BacklogEntry[], taken: ReadonlySet<string>, only: readonly string[] | null): BacklogEntry | null {
  const picked = pickNext({ entries, waiting: [], running: [], taken, only, parallel: 1 });
  return picked?.kind === "new" ? picked.entry : null;
}

/**
 * What the builders and reviewers of the other stories of the same feature found, for the prompt of `story`: first the
 * findings that name this story, then the rest, each in the order of the run's stories and then of the report. A story
 * without a feature has no siblings. A finding about **another** story is left out once that story is `done` in this run –
 * nobody builds it any more, so the line would only use up the room (`MAX_SIBLINGS`) of those who still can act on it;
 * a finding about this story itself always stays. The prompt cuts the list; the state keeps everything, and the summary
 * of the run lists what is left (`summary.ts`).
 *
 * `earlier` are the findings of earlier runs about this story (`earlierFindings`): they stand after the run's own findings
 * about it and before the rest, without those the run holds itself.
 */
export function siblingFindings(run: Pick<RunState, "stories">, story: Pick<StoryRun, "id" | "feature">, earlier: readonly SiblingFinding[] = []): SiblingFinding[] {
  const feature = story.feature ?? null;
  if (feature === null) return [];
  const all = Object.values(run.stories)
    .filter((other) => other.id !== story.id && (other.feature ?? null) === feature)
    .flatMap((other) => (other.interactions ?? []).map((i) => ({ from: other.id, story: i.story, effect: i.effect })))
    .filter((i) => i.story === story.id || run.stories[i.story]?.phase !== "done");
  const about = all.filter((i) => i.story === story.id);
  const before = earlier.filter((e) => !about.some((i) => i.from === e.from && i.story === e.story && i.effect === e.effect));
  return [...about, ...before, ...all.filter((i) => i.story !== story.id)];
}
