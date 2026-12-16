/**
 * The state machine of one story: the only place that changes `StoryRun.phase`. `transition` takes a story and an
 * event and returns the next story; a pair the table in the plan (5.2) does not name throws `TransitionError`.
 *
 * Pure: the input is never changed, nothing is read or written, the clock arrives as `now`.
 */
import { LANE_REVIEWERS } from "../lib/lane.ts";
import { currentRound, decideReview, isMinorRound } from "./decide.ts";
import type {
  AnsweredQuestion, BlockKind, Candidate, Finding, GateReport, ImplementOutput, Interaction, Limits, ReviewerName, ReviewRecord, StepName, StepQuestion, StoryRun, WorkOrder,
} from "./types.ts";
import { REVIEWERS } from "./types.ts";

export type StoryEvent =
  | { type: "started"; branch: string; worktree: string; slot: number }
  | { type: "setup-failed"; detail: string }
  | { type: "implemented"; output: ImplementOutput; session: string }
  | { type: "step-failed"; step: StepName; kind: "invalid-output" | "step-failed"; detail: string }
  | { type: "gates"; report: GateReport }
  | { type: "reviewed"; review: ReviewRecord; interactions?: Interaction[] }
  | { type: "merge-conflict"; files: string[] }
  | { type: "merged"; commit: string }
  | { type: "answered"; answers: AnsweredQuestion[]; fresh: boolean }
  | { type: "retry" };

export class TransitionError extends Error {}

/** The reviewers a lane starts, in the order the lane names them. */
const laneReviewers = (lane: StoryRun["lane"]): ReviewerName[] => REVIEWERS.filter((r) => LANE_REVIEWERS[lane].includes(r));

/**
 * A story the run has not started yet. `conflictKeys` stays empty until the scheduler (T16) computes them.
 */
export function newStory(candidate: Candidate): StoryRun {
  return {
    id: candidate.id,
    title: candidate.title,
    type: candidate.type,
    lane: candidate.lane,
    laneRaised: null,
    phase: "planned",
    branch: null,
    worktree: null,
    slot: null,
    touches: [...candidate.touches],
    conflictKeys: [],
    order: { kind: "build" },
    fixRounds: 0,
    minorRound: false,
    pendingReviewers: laneReviewers(candidate.lane),
    reviews: [],
    mergedIn: false,
    builderSession: null,
    decisions: [],
    newTerms: [],
    adrProposals: [],
    feature: candidate.feature ?? null,
    interactions: [],
    notes: [],
    blocked: null,
    mergeCommit: null,
    steps: [],
  };
}

// --------------------------------------------------------------------------
// Helpers – they change the clone `transition` made, never an input
// --------------------------------------------------------------------------
function block(s: StoryRun, kind: BlockKind, detail: string, now: string): StoryRun {
  s.blocked = { kind, detail, from: s.phase, at: now };
  s.phase = "blocked";
  return s;
}

/**
 * Every return to `implementing` from `verifying`, `reviewing` or `merging` goes through here: at `maxFixRounds` the
 * story is blocked instead (`fix-rounds`), otherwise the round counts.
 */
function backToWork(s: StoryRun, order: WorkOrder, limits: Limits, now: string): StoryRun {
  if (s.fixRounds >= limits.maxFixRounds) {
    return block(s, "fix-rounds", `${s.fixRounds} fix round${s.fixRounds === 1 ? "" : "s"} used (limit ${limits.maxFixRounds}) and the story is not through yet`, now);
  }
  s.phase = "implementing";
  s.order = order;
  s.fixRounds += 1;
  return s;
}

/** A story without a branch to build on starts again from `planned`; nothing of an earlier build is left. */
function restart(s: StoryRun): StoryRun {
  s.phase = "planned";
  s.branch = null;
  s.worktree = null;
  s.slot = null;
  s.builderSession = null;
  s.pendingReviewers = laneReviewers(s.lane);
  s.minorRound = false;
  s.mergedIn = false;
  return s;
}

/** What a builder or a reviewer found joins the story's, once each: the same story and the same text is one finding. */
function addInteractions(s: StoryRun, found: Interaction[]): void {
  const have = s.interactions ?? [];
  for (const f of found) if (!have.some((h) => h.story === f.story && h.effect === f.effect)) have.push({ ...f });
  s.interactions = have;
}

function addNotes(s: StoryRun, lines: string[]): void {
  for (const line of lines) if (!s.notes.includes(line)) s.notes.push(line);
}

const minorNote = (f: Finding): string => `minor ${f.id} ${f.file}${f.line === null ? "" : `:${f.line}`}: ${f.finding}`;

/** A reviewer's technical question stops nothing: it is noted with the answer the reviewer recommends. */
const questionNote = (q: StepQuestion): string => `question noted: ${q.question} – ${q.options.find((o) => o.key === q.recommended)?.answer ?? q.recommended}`;

// --------------------------------------------------------------------------
// The transition table (plan 5.2)
// --------------------------------------------------------------------------
export function transition(story: StoryRun, event: StoryEvent, limits: Limits, now: string): StoryRun {
  const s = structuredClone(story);
  const refuse = (why = ""): TransitionError =>
    new TransitionError(`${story.id}: '${event.type}' is not allowed in phase '${story.phase}'${why ? ` (${why})` : ""}`);
  const only = (...phases: StoryRun["phase"][]): void => {
    if (!phases.includes(story.phase)) throw refuse();
  };

  switch (event.type) {
    case "started":
      only("planned");
      s.phase = "implementing";
      s.branch = event.branch;
      s.worktree = event.worktree;
      s.slot = event.slot;
      return s;

    case "setup-failed":
      only("planned");
      return block(s, "setup", event.detail, now);

    case "implemented": {
      only("implementing");
      const out = event.output;
      // Every result carries them – a blocked story's findings are no less true, and the run's other stories read them.
      addInteractions(s, out.interactions ?? []);
      if (out.result === "blocked") return block(s, "question", out.summary, now);
      if (out.result === "spec-wrong") return block(s, "spec", out.summary, now);
      s.decisions.push(...out.decisions);
      s.newTerms.push(...out.newTerms);
      s.adrProposals.push(...out.adrProposals);
      s.builderSession = event.session;
      if (out.riskFound.trim() !== "" && s.lane !== "full") {
        s.lane = "full";
        s.laneRaised = out.riskFound;
        s.pendingReviewers = [...REVIEWERS];
      }
      if (s.order.kind === "conflict") {
        s.mergedIn = true;
        if (s.lane !== "fast" && !s.pendingReviewers.includes("code-reviewer")) s.pendingReviewers = ["code-reviewer", ...s.pendingReviewers];
      }
      s.phase = "verifying";
      return s;
    }

    case "step-failed":
      // `merging` is not in plan 5.2: a merge that fails for another reason than a conflict (an update that cannot be made,
      // the story has no branch) ends here. A conflict is `merge-conflict`, the conflict round.
      only("implementing", "reviewing", "merging");
      // A round that stopped half way is judged as a whole after a retry or an answer: the reviewers who gave their review
      // look at the story again, or the next round would not hold their findings.
      if (story.phase === "reviewing") s.pendingReviewers = REVIEWERS.filter((a) => s.pendingReviewers.includes(a) || currentRound(s).some((r) => r.agent === a));
      return block(s, event.kind, event.detail, now);

    case "gates": {
      only("verifying", "merging");
      // A flaky test is no reason to stop; the story's notes keep which one (and the books log it once, 5.8).
      addNotes(s, (event.report.flaky ?? []).map((f) => `flaky: ${f}`));
      if (!event.report.ok) return backToWork(s, { kind: "gates", failed: event.report.results.filter((r) => !r.ok) }, limits, now);
      // A green run is no event in `merging`: the merge queue goes straight on to the merge.
      if (story.phase === "merging") throw refuse("a green run in merging is no event");
      addNotes(s, event.report.unproven.map((c) => `criterion proven by a note only: ${c}`));
      s.phase = s.pendingReviewers.length ? "reviewing" : "merging";
      return s;
    }

    case "reviewed": {
      only("reviewing");
      const review = event.review;
      if (!s.pendingReviewers.includes(review.agent)) throw refuse(`${review.agent} is not due`);
      s.reviews.push(review);
      // Every verdict carries them – also `block`, and also while another reviewer is still due.
      addInteractions(s, event.interactions ?? []);
      s.pendingReviewers = s.pendingReviewers.filter((a) => a !== review.agent);
      if (s.pendingReviewers.length) return s;

      const round = currentRound(s);
      const minors = round.flatMap((r) => r.findings).filter((f) => f.severity === "minor");
      const decision = decideReview(s, limits);
      if (decision.next !== "block") addNotes(s, round.flatMap((r) => r.questions).filter((q) => q.kind === "technical").map(questionNote));
      switch (decision.next) {
        case "merge":
          addNotes(s, minors.map(minorNote));
          s.phase = "merging";
          return s;
        case "fix":
          // A minor the fix pass does not take is noted – the re-review may not list it again.
          addNotes(s, minors.filter((m) => !decision.findings.includes(m)).map(minorNote));
          if (isMinorRound(decision)) s.minorRound = true;
          s.pendingReviewers = decision.again;
          return backToWork(s, { kind: "findings", findings: decision.findings }, limits, now);
        case "block":
          // After an answer or a retry the reviewers who blocked look at the story again.
          s.pendingReviewers = REVIEWERS.filter((a) => round.some((r) => r.agent === a));
          return block(s, decision.kind, decision.detail, now);
      }
    }

    case "merge-conflict":
      only("merging");
      return backToWork(s, { kind: "conflict", files: [...event.files] }, limits, now);

    case "merged":
      only("merging");
      s.phase = "done";
      s.mergeCommit = event.commit;
      s.worktree = null;
      s.slot = null;
      return s;

    case "answered":
      only("blocked");
      s.order = { kind: "answers", answers: event.answers };
      s.fixRounds = 0;
      s.blocked = null;
      if (!event.fresh && s.branch !== null) {
        s.phase = "implementing";
        return s;
      }
      return restart(s);

    case "retry":
      only("blocked");
      s.fixRounds = 0;
      s.blocked = null;
      if (s.branch !== null) {
        s.phase = "implementing";
        s.order = { kind: "resume" };
        return s;
      }
      s.order = { kind: "build" };
      return restart(s);
  }
}
