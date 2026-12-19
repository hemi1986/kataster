/**
 * The state machine of one story: the only place that changes `StoryRun.phase`. `transition` takes a story and an
 * event and returns the next story; a pair the table in the plan (5.2) does not name throws `TransitionError`.
 *
 * Pure: the input is never changed, nothing is read or written, the clock arrives as `now`.
 */
import { LANE_REVIEWERS } from "../lib/lane.ts";
import { currentRound, decideReview, isMinorRound, openFindings } from "./decide.ts";
import { conflictKeys } from "./scheduler.ts";
import type {
  AnsweredQuestion, BlockKind, Candidate, Finding, FollowUp, GateReport, ImplementOutput, Interaction, Limits, ReviewerName, ReviewRecord, StepName, StepQuestion,
  StoryRun, WorkOrder,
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
  /** The user accepts the open findings of a blocked story: it is merged with them. */
  | { type: "accepted" }
  /** The user sends a blocked story back to planning: it stays blocked, as `spec`. */
  | { type: "replanned"; detail: string }
  /** `kataster staffellauf resume`: a story under way is taken up again where it is. */
  | { type: "resumed" }
  /** `kataster staffellauf retry`: a blocked story is tried again without an answer. */
  | { type: "retry" };

/** The blocks in which a review or a round limit stopped the story – an answer there is one more round, not a new start. */
export const LIMIT_BLOCKS: readonly BlockKind[] = ["still-open", "fix-rounds", "review-block"];

export class TransitionError extends Error {}

/** The reviewers a lane starts, in the order the lane names them. */
const laneReviewers = (lane: StoryRun["lane"]): ReviewerName[] => REVIEWERS.filter((r) => LANE_REVIEWERS[lane].includes(r));

/**
 * A story the run has not started yet. Its conflict keys are fixed here (`conflictKeys`, T16): they stay what they were when
 * the story entered the run, whatever the file says later.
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
    conflictKeys: conflictKeys(candidate),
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
  const extra = s.extraRound === true;
  delete s.extraRound;
  if (!extra && s.fixRounds >= limits.maxFixRounds) {
    s.stalled = order;
    return block(s, "fix-rounds", `${s.fixRounds} fix round${s.fixRounds === 1 ? "" : "s"} used (limit ${limits.maxFixRounds}) and the story is not through yet`, now);
  }
  s.phase = "implementing";
  // A conflict that is the round the user asked for: what they said goes with it.
  s.order = extra && order.kind === "conflict" && s.order.kind === "answers" ? { ...order, answers: s.order.answers } : order;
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

/** What belongs to the block the story was in goes with it. */
function unblock(s: StoryRun): void {
  s.blocked = null;
  delete s.asked;
  delete s.stalled;
  delete s.extraRound;
}

/**
 * What the story was to do when the block came, for the prompt of the round an answer starts: the findings of the review
 * or the red checks. A conflict is not here: its merge was aborted, `merging` makes it again.
 */
function followUp(s: StoryRun): FollowUp | undefined {
  const pending = s.blocked?.kind === "fix-rounds" ? s.stalled : s.blocked?.kind === "question" ? s.order : undefined;
  if (pending?.kind === "gates" || pending?.kind === "findings") return pending;
  if (pending?.kind === "answers") return pending.then;
  if (s.blocked?.kind === "still-open" || s.blocked?.kind === "review-block") {
    const findings = openFindings(s);
    if (findings.length) return { kind: "findings", findings };
  }
  return undefined;
}

/**
 * The work a blocked story still owes, for `retry`: without it the builder would only be told to go on, and findings
 * that no reviewer looks at again would be merged unfixed. Undefined: nothing but to go on.
 */
function pendingWork(s: StoryRun): WorkOrder | undefined {
  const kind = s.blocked!.kind;
  if (kind === "fix-rounds") return s.stalled;
  if (kind === "still-open" || kind === "review-block") return followUp(s);
  // A builder step that failed: its order was not done. A step of a later phase leaves nothing of the order open.
  if (s.blocked!.from !== "implementing" || s.order.kind === "build") return undefined;
  return s.order;
}

/** The same text for a person: white space and case do not count. */
const same = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** What of `found` the story does not hold yet joins `have`, once each – `key` says what makes two entries equal. */
function addNew<T>(have: T[], found: readonly T[], key: (entry: T) => string): void {
  const held = new Set(have.map(key));
  for (const entry of found) {
    if (held.has(key(entry))) continue;
    held.add(key(entry));
    have.push({ ...entry });
  }
}

/** What a builder or a reviewer found joins the story's, once each: the same story and the same text is one finding. */
function addInteractions(s: StoryRun, found: Interaction[]): void {
  addNew((s.interactions ??= []), found, (i) => JSON.stringify([i.story, same(i.effect)]));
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
      if (out.result !== "ready") {
        s.asked = structuredClone(out.questions);
        return block(s, out.result === "blocked" ? "question" : "spec", out.summary, now);
      }
      // A later pass may name again what an earlier one did: it is held once.
      addNew(s.decisions, out.decisions, (d) => JSON.stringify([same(d.question), same(d.decision)]));
      addNew(s.newTerms, out.newTerms, (t) => same(t.term));
      addNew(s.adrProposals, out.adrProposals, (a) => same(a.title));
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

    case "answered": {
      only("blocked");
      const kind = story.blocked!.kind;
      const again = !event.fresh && s.branch !== null;
      const then = again ? followUp(s) : undefined;
      // The merge was aborted with the block: the story goes to `merging`, which meets the conflict again.
      const conflict = again && kind === "fix-rounds" && s.stalled?.kind === "conflict";
      s.order = { kind: "answers", answers: event.answers, ...(then ? { then } : {}) };
      unblock(s);
      if (!again) {
        s.fixRounds = 0;
        return restart(s);
      }
      if (!LIMIT_BLOCKS.includes(kind)) {
        s.fixRounds = 0;
        s.phase = "implementing";
        return s;
      }
      // One more round, which the limit does not stop; the rounds used stay used.
      if (conflict) {
        s.phase = "merging";
        s.extraRound = true;
        return s;
      }
      s.phase = "implementing";
      s.fixRounds += 1;
      return s;
    }

    case "accepted": {
      only("blocked");
      if (!LIMIT_BLOCKS.includes(story.blocked!.kind)) throw refuse(`a ${story.blocked!.kind} block has no finding to accept`);
      const open = openFindings(s);
      if (!open.length) throw refuse("there is no open finding to accept");
      if (open.some((f) => f.mergeBlocker !== null)) throw refuse("a merge blocker is never accepted");
      unblock(s);
      s.accepted = [...new Set([...(s.accepted ?? []), ...open.map((f) => f.id)])];
      s.pendingReviewers = [];
      s.phase = "merging";
      return s;
    }

    case "replanned":
      only("blocked");
      s.blocked = { ...s.blocked!, kind: "spec", detail: event.detail };
      delete s.asked;
      delete s.stalled;
      return s;

    case "resumed":
      only("planned", "implementing", "verifying", "reviewing", "merging");
      if (s.phase === "implementing") {
        // The session the pass was cut off in is not continued: the new one gets the full prompt.
        if (s.order.kind === "build") s.order = { kind: "resume" };
        s.builderSession = null;
      }
      return s;

    case "retry": {
      only("blocked");
      const pending = pendingWork(s);
      s.fixRounds = 0;
      unblock(s);
      s.builderSession = null;
      if (s.branch === null) {
        s.order = { kind: "build" };
        return restart(s);
      }
      // The merge was aborted with the block: `merging` meets the conflict again.
      if (pending?.kind === "conflict") {
        s.order = { kind: "resume" };
        s.phase = "merging";
        return s;
      }
      s.order = pending ?? { kind: "resume" };
      s.phase = "implementing";
      return s;
    }
  }
}
