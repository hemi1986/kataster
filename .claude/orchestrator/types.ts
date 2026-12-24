/**
 * The orchestrator's data: the state of a run and of each story in it, the events that move a story, and what the
 * steps hand back. Types and the two constant lists they are built from – no logic (`machine.ts` holds that).
 *
 * `OrchestratorConfig` and the scheduler's `Pick` are not here: they belong to the tasks that write `config.ts` and
 * `scheduler.ts`. The harness adapter types are in `harness/types.ts`.
 */
import type { Lane } from "../lib/lane.ts";
import type { StepUsage } from "./harness/types.ts";

export type HarnessName = "opencode" | "claude";
export type ReviewerName = "code-reviewer" | "acceptance-tester";
export type StepName = "implement" | ReviewerName;

/** The reviewers in the order a lane names them (`LANE_REVIEWERS`). */
export const REVIEWERS: readonly ReviewerName[] = ["code-reviewer", "acceptance-tester"];

export const PHASES = ["planned", "implementing", "verifying", "reviewing", "merging", "done", "blocked"] as const;
export type Phase = (typeof PHASES)[number];

export type BlockKind =
  | "question"        // the builder needs a decision
  | "spec"            // the story is wrong – the way back is /review-stories
  | "review-block"    // a reviewer says: cannot be solved within this story
  | "still-open"      // the same finding survived its fix round
  | "fix-rounds"      // maxFixRounds reached
  | "invalid-output"  // JSON still invalid after the retry
  | "step-failed"     // crash or timeout on the second try as well
  | "setup";          // worktree, installation or story status failed

export interface BlockReason { kind: BlockKind; detail: string; from: Phase; at: string }

/** What the next implement step has to do. */
export type WorkOrder =
  | { kind: "build" }
  | { kind: "resume" }
  | { kind: "gates"; failed: GateResult[] }
  | { kind: "findings"; findings: Finding[] }
  /** `answers` only when the conflict is the extra round a user asked for (`answers`): what they said still applies. */
  | { kind: "conflict"; files: string[]; answers?: AnsweredQuestion[] }
  /** `then` is what the story was to do when it stopped: the findings to fix or the checks that were red. */
  | { kind: "answers"; answers: AnsweredQuestion[]; then?: FollowUp };

/** The part of a work order that an answer does not replace. */
export type FollowUp = { kind: "gates"; failed: GateResult[] } | { kind: "findings"; findings: Finding[] };

export interface AnsweredQuestion { id: string; question: string; answer: string }

/**
 * An answer the user gave to a question of this story. It goes into `docs/stories/OPEN_QUESTIONS.md` with the merge of
 * the story, unless `recorded` says it is there already (`kataster staffellauf answers` wrote it).
 */
export interface UserAnswer { id: string; question: string; answer: string; askedAt: string; recorded?: boolean }

/** What a builder or a reviewer found: the work of this story means something for **another** story of the feature. */
export interface Interaction { story: string; effect: string }

/** An `Interaction` as another story of the run sees it: `from` is the story whose builder or reviewer reported it. */
export interface SiblingFinding extends Interaction { from: string }

/**
 * Changes of a builder that are not the builder's to make (the glossary, an ADR, a feature spec, another story, the harness
 * files) and that the orchestrator took off the branch (`proposals.ts`): the patch is the user's to apply.
 */
export interface Proposal {
  /** The patch, relative to the run's directory: `proposals/st-nnn-<n>.patch` (`n`: the gate step that found them). */
  file: string;
  /** The paths in it, repo-relative, sorted. */
  paths: string[];
  at: string;
}

export interface StoryRun {
  id: string;
  title: string;
  type: string;
  lane: Lane;
  /** Set when `riskFound` raised the lane to `full`. */
  laneRaised: string | null;
  phase: Phase;
  branch: string | null;
  worktree: string | null;
  slot: number | null;
  touches: string[];
  conflictKeys: string[];
  order: WorkOrder;
  fixRounds: number;
  /** The one round for `fixNow` minors alone is used up. */
  minorRound: boolean;
  /** Reviewers that still have to run before the merge, in this order. */
  pendingReviewers: ReviewerName[];
  reviews: ReviewRecord[];
  /** The branch holds a merge from a conflict resolution: from now on `merge` instead of `rebase` (E18). */
  mergedIn: boolean;
  builderSession: string | null;
  decisions: Decision[];
  newTerms: { term: string; meaning: string }[];
  adrProposals: { title: string; why: string }[];
  /** The feature of the story (`featureOf`), null for a story without one; absent in a state written before T09b. */
  feature: string | null;
  /** What this story's builder and reviewers found about other stories of its feature; absent in a state written before T09b. */
  interactions: Interaction[];
  /** Minors without `fixNow`, unproven criteria, warnings – for the PR. */
  notes: string[];
  blocked: BlockReason | null;
  mergeCommit: string | null;
  steps: StepRecord[];
  // The four below are written from T12 on; a state from before has none of them.
  /** The builder's questions of the block the story is in (`blocked` / `spec-wrong`). */
  asked?: StepQuestion[];
  /** The work order the story could not get: the round limit blocked it instead (`fix-rounds`). */
  stalled?: WorkOrder;
  /** One return to work may pass the round limit: the user asked for this round (`answers`). */
  extraRound?: boolean;
  /** What the user answered to questions of this story. */
  answered?: UserAnswer[];
  /** The IDs of the findings the user accepted: no later review looks at them again. IDs count per run. */
  accepted?: string[];
  /** What was set aside for the user, one entry per patch file; absent in a state written before. */
  proposals?: Proposal[];
}

export interface RunState {
  version: 1;
  run: string;
  /** `staffellauf/<date>` from runName() (`marathon/<date>` for a run started before the rename). */
  integrationBranch: string;
  integrationWorktree: string;
  /** The ref the run was cut from: `origin/<base branch>`, or the local branch without a remote. */
  base: string;
  /**
   * The branch the run was cut from and its pull request targets (`--base`, else the default branch). Absent in a state
   * written before `--base` – the default branch applies then (`runBase`).
   */
  baseBranch?: string;
  baseCommit: string;
  harness: HarnessName;
  parallel: number;
  limits: Limits;
  /** running: the driver works or has crashed · stopped: `resume` goes on · finished: complete */
  status: "running" | "stopped" | "finished";
  startedAt: string;
  /** Only these stories; null = all that can start. */
  only: string[] | null;
  stories: Record<string, StoryRun>;
  consecutiveBlocked: number;
  stop: { at: string; reason: StopReason; detail: string } | null;
  pr: string | null;
  /**
   * What the finish does, fixed when the run starts (configuration and `--no-push`): a `resume` later pushes only if
   * the start said so. Absent in a state written before T11 – the configuration applies then.
   */
  finish?: { push: boolean; pullRequest: boolean };
}

export type StopReason =
  | "nothing-left" | "max-stories" | "max-failures" | "budget" | "foundation-gate"
  | "integration-red" | "harness-unavailable" | "interrupted"
  /** The push or the pull request failed; `resume` tries only that part again. */
  | "finish-failed";

export interface Limits {
  maxStories: number;
  maxFixRounds: number;
  /** Blocked stories in a row. */
  maxFailures: number;
  gateFoundation: boolean;
  budgetUsd: number | null;
  budgetTokens: number | null;
  stepTimeoutMinutes: number;
  gateTimeoutMinutes: number;
  rateLimitWaitMinutes: number;
  /** The longest wait for a usage limit whose reset time is known. 0 = never wait for one. */
  usageLimitWaitMinutes: number;
}

/** A story the backlog can hand out, in backlog order (`readyInOrder`), as `probe.ts backlog` prints it. */
export interface Candidate {
  id: string;
  title: string;
  type: string;
  status: string;
  lane: Lane;
  aggregate: string | null;
  /** The feature the story belongs to (`featureOf`); null without one. */
  feature: string | null;
  touches: string[];
  /** Dependencies that are not `done`. */
  openDeps: string[];
}

/** One entry of `probe.ts backlog`: the candidate and the branch its story gets (`storyBranch`). */
export interface BacklogEntry extends Candidate {
  branch: string;
  /** The checklist items marked `(human)`, without the marker (`humanItems`). A story with one is never handed out. */
  human: string[];
}

/**
 * What `probe.ts rehearsal` prints – the facts `rehearse` (`rehearsal.ts`) needs, read once from the checkout.
 */
export interface RehearsalProbe {
  /** The `ready` stories in backlog order, as `backlog` prints them. */
  entries: BacklogEntry[];
  /** Every story ID of the checkout → its status. */
  status: Record<string, string>;
  /** Every story ID with a feature → its slug, whatever its status (`--feature`). Missing in a checkout from before it. */
  features?: Record<string, string>;
  /** Per `ready` story the open hotspots that name it, or one of the rules it names (`hotspotsOf`). */
  hotspots: Record<string, { id: string; question: string }[]>;
  /** Per `ready` story: its file (repo-relative) and what it promises – the scenario titles, then the text of every item of the checklist as written (ticked or not, a `(human)` marker stays). */
  details: Record<string, { file: string; criteria: string[] }>;
}

/** What `probe.ts commands` prints: the `commands` of the worktree's project profile that a builder runs, those that are set. */
export interface ProjectCommands {
  test?: string;
  testFile?: string;
  typecheck?: string;
  lint?: string;
}

/** What `probe.ts story ST-NNN` prints: the facts of one story in the worktree it runs in. */
export interface StoryProbe {
  status: string;
  lane: Lane;
  /** Items of the acceptance criteria as `- [ ]` / `- [x]`; `text` is the whole item, `first` its first line when it has more. */
  checklist: { done: boolean; text: string; first?: string }[];
  /** Gherkin scenarios with and without a test titled `ST-NNN: <scenario>`. */
  coverage: { covered: string[]; missing: string[] };
  /** What is left to build before `done` (`buildErrors`). */
  buildErrors: string[];
  /** Every test file of the worktree, repo-relative – what an `evidence` of kind `test` may point into. */
  testFiles: string[];
}

// --------------------------------------------------------------------------
// Gates
// --------------------------------------------------------------------------
export type GateName = "protected-paths" | "committed" | "spec-unchanged" | "criteria" | "verify";

export interface GateResult {
  name: GateName;
  ok: boolean;
  /** One line, e.g. "test: 2 files red". */
  summary: string;
  /** At most 12 000 characters, the end of the output; goes into the next prompt. */
  excerpt: string;
}

export interface GateReport {
  ok: boolean;
  at: string;
  commit: string;
  durationMs: number;
  /** In the order they ran; no gate runs after the first red one. */
  results: GateResult[];
  logFile: string;
  /** Criteria that only a `note` proves. */
  unproven: string[];
  /** Test files that failed in the suite and were green on their own (`flaky` of the verify JSON); empty when none. */
  flaky: string[];
}

// --------------------------------------------------------------------------
// Results of the LLM steps
// --------------------------------------------------------------------------
export interface CriterionEvidence {
  criterion: string;
  kind: "test" | "file" | "note";
  /** test: `path#title` · file: path · note: the reason */
  ref: string;
}
export interface Decision { question: string; decision: string; why: string }
export interface StepQuestion {
  question: string;
  kind: "domain" | "product" | "technical";
  evidence: string;
  /** Keys A, B, C … */
  options: { key: string; answer: string; consequence: string }[];
  recommended: string;
}

export interface ImplementOutput {
  result: "ready" | "blocked" | "spec-wrong";
  summary: string;
  criteria: CriterionEvidence[];
  /** One entry per finding ID of the order. */
  resolved: { id: string; action: "fixed" | "skipped" | "open"; note: string }[];
  decisions: Decision[];
  questions: StepQuestion[];
  newTerms: { term: string; meaning: string }[];
  adrProposals: { title: string; why: string }[];
  /** What the work means for another story of the feature and the context pack does not say yet; empty when nothing. */
  interactions: Interaction[];
  /** Empty, or: what the change touches that the lane does not cover. */
  riskFound: string;
}

export type MergeBlockerKind = "security" | "privacy" | "authorization" | "injection" | "server-error" | "rule-bypass";

export interface ReviewOutput {
  verdict: "pass" | "fix" | "block";
  summary: string;
  /** Re-review only: one entry per old finding ID. */
  previous: { id: string; state: "fixed" | "still-open" }[];
  findings: {
    severity: "blocker" | "major" | "minor";
    fixNow: boolean;
    mergeBlocker: MergeBlockerKind | null;
    area: string;
    file: string;
    line: number | null;
    finding: string;
    source: string;
    suggestion: string;
  }[];
  questions: StepQuestion[];
  /** What the work of this story means for another story of the feature; empty when nothing. */
  interactions: Interaction[];
}

/** A finding with the ID the orchestrator gives it: `CR-1`, `AT-1`, consecutive per story. */
export type Finding = ReviewOutput["findings"][number] & { id: string; agent: ReviewerName; stillOpen: boolean };

export interface ReviewRecord {
  agent: ReviewerName;
  /**
   * The review round: the reviewers of one review phase share it, and the first review after a work pass takes the
   * highest round of the story's earlier reviews plus one. `decideReview` judges the records of the highest round.
   */
  round: number;
  at: string;
  /** The `HEAD` the reviewer looked at – a re-review shows what changed since (`## Changes since your last review`). */
  commit: string;
  verdict: ReviewOutput["verdict"];
  /** The reviewer's own words for the verdict; the rendered review file ends with them. */
  summary?: string;
  findings: Finding[];
  questions: StepQuestion[];
}

// --------------------------------------------------------------------------
// Questions for the user (`<run>/questions.json`, `.kataster/questions-<run>.md`)
// --------------------------------------------------------------------------
/** `round`: one more fix round · `accept`: merge with the findings · `replan`: back to planning (`spec`). */
export type OptionEffect = "round" | "accept" | "replan";

export interface QuestionOption {
  key: string;
  answer: string;
  consequence: string;
  /** Only on the options the orchestrator writes itself; the reviewers' and builder's options change nothing but the answer. */
  effect?: OptionEffect;
}

export interface StoreQuestion {
  /** `Q-001` …, stable over the run. */
  id: string;
  story: string;
  source: "builder" | ReviewerName | "orchestrator";
  /** The story waits for this answer. */
  blocking: boolean;
  kind: StepQuestion["kind"];
  question: string;
  evidence: string;
  options: QuestionOption[];
  recommended: string;
  /** The applied answer as typed; null while the question is open. */
  answer: string | null;
  askedAt: string;
  appliedAt: string | null;
  /** Answers of earlier rounds, when the same question came up again. */
  earlier?: string[];
  /** The new run that continued the story, when the integration branch had been merged. */
  continuedIn?: string;
}

export interface QuestionStore {
  version: 1;
  run: string;
  questions: StoreQuestion[];
}

// --------------------------------------------------------------------------
// Metrics
// --------------------------------------------------------------------------
export interface StepRecord {
  step: StepName | "gates" | "merge";
  /** Running number per story, also in the file name under steps/. */
  n: number;
  round: number;
  harness: HarnessName | null;
  session: string | null;
  model: string | null;
  startedAt: string;
  ms: number;
  /** What of `ms` was waiting for a rate limit, a usage limit or a provider; absent when nothing was. */
  waitedMs?: number;
  usage: StepUsage | null;
  /** e.g. `ready`, `fix`, `red: test`, `invalid-output` */
  result: string;
}
