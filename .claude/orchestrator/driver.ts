/**
 * The driver (plan 5.5, T08, T16): the loop that starts stories, runs their steps, applies the events and saves. Up to
 * `run.parallel` stories run at the same time, each in a runner of its own (`runStory`); with 1 a story is taken from
 * `planned` to `done` or `blocked` before the next one starts.
 *
 * What it decides is never decided here: the next phase is `transition`, whether a story may start is `stopReason`,
 * what a step may return is `runStep`, what a gate says is `runGates`. The driver only builds the event and saves.
 * `store.update` is the only way the state changes; the driver itself holds no state that a restart would lose.
 *
 * Reviews (T09): a story of the light or full lane goes through its reviewers one after the other, each in a new
 * session; `recordReview` turns the answer into a record, `transition` applies `decideReview`, and once the round is
 * decided `writeReviews` renders the review files into the story's worktree.
 *
 * Conflicts and the finish (T11): a merge that conflicts is `merge-conflict` – the builder resolves it in the story's
 * worktree, where the merge stands. When no story is left to start and the run is not stopped, `finishRun` checks the
 * integration branch once more, writes the summary, pushes and opens the pull request (`finish.ts`).
 *
 * Questions (T12): when a story blocks and when the run ends, the store and the document of the questions are written
 * anew (`questions.ts`); `kataster staffellauf answers` (`answers.ts`) reads them and starts this loop again.
 *
 * Interrupting (T13): `drain` (Ctrl+C once) lets the step in hand end and applies its event, then the run stops as
 * `interrupted`; `signal` (twice) ends the children. Ctrl+C reaches the whole process group, so a setup, a merge or a
 * gate that uses `spawnSync` can fail because of it – while draining, such a failure is no event and the story stays
 * in its phase. `resume` and `retry` (`resume.ts`) prepare a run and start this loop again.
 *
 * Parallel (T16): `pickNext` (`scheduler.ts`) chooses which story starts while others run – one whose conflict keys overlap
 * with none that runs. The runners share the process: the merge of a story is one at a time (`merge` lock), the gates too
 * when `gates.exclusive` is set (`gates` lock, always taken after the merge lock), the usage limit is one reset time for all
 * (`UsageGate`), and a halt (`stopped.halt`) lets every other runner end its step and start no new one. `stopReason` keeps
 * only new stories from starting: while any runs, the loop waits for the next to end and chooses again.
 */
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { OrchestratorConfig } from "./config.ts";
import { runLimits, stopReason } from "./decide.ts";
import type { StopFacts } from "./decide.ts";
import { newStory, type StoryEvent, transition } from "./machine.ts";
import { finishRun, type FinishReport } from "./finish.ts";
import { abortMerge, mergeStory } from "./merge.ts";
import { Mutex } from "./mutex.ts";
import { setAside, withProposal } from "./proposals.ts";
import { writeQuestions } from "./questions.ts";
import { nextRound, recordReview, writeReviews } from "./reviews.ts";
import { resetFlakyLog, runGates, runVerify } from "./gates.ts";
import type { FlakyEntry } from "../lib/flaky.ts";
import { loadPrices } from "../lib/metrics.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { defaultSleep, runStep, settle, type StepDone, type UsageGate } from "./step.ts";
import { limitWarning, type SelectionAsk } from "../lib/selection.ts";
import { selectFrom } from "./rehearsal.ts";
import { heldStories, pickNext, pickResumed, touchDeviations } from "./scheduler.ts";
import type { Store } from "./store.ts";
import { OUTSIDE_TOUCHES } from "./summary.ts";
import type { BacklogEntry, CriterionEvidence, GateReport, ImplementOutput, RunState, StepRecord, StopReason, StoryRun } from "./types.ts";
import { createIntegration, createStoryWorktree, dropIntegration, markStarted, type Outcome, prepareWorktree, prepareWorktreeAsync, probeBacklog, probeRehearsal, removeWorktree } from "./worktree.ts";
import { git, lines } from "./git.ts";

export interface DriverDeps {
  adapter: HarnessAdapter;
  store: Store;
  config: OrchestratorConfig;
  root: string;
  now: () => Date;
  signal: AbortSignal;
  /** Ctrl+C once: no new step starts; the step in hand ends, its event is applied, the run stops as `interrupted`. */
  drain?: AbortSignal;
  /** Progress lines for the person at the terminal; default: standard output. */
  say?: (line: string) => void;
  /** How a step waits (`StepDeps.sleep`); default: a timer. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface RunResult {
  status: RunState["status"];
  stop: RunState["stop"];
  pr: string | null;
  /** What the finish did; null when it did not run (the run stopped, the base was red). */
  finish: FinishReport | null;
}

/** Phases in which a story has work the driver does. `planned` counts: it has to be set up. */
export const WORK_PHASES: readonly StoryRun["phase"][] = ["planned", "implementing", "verifying", "reviewing", "merging"];

type Obj = Record<string, unknown>;

/** The project profile (`.claude/project.json`) of the main checkout, `{}` when it is missing or broken. */
export function readProfile(root: string): Obj {
  try {
    const data: unknown = JSON.parse(readFileSync(join(root, ".claude", "project.json"), "utf8"));
    return data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Obj) : {};
  } catch {
    return {};
  }
}

/** The environment of every child of a step: the orchestrated mode, the run, the story and its slot (plan 2). */
export function stepEnv(run: string, story: string, slot: number | null): Record<string, string> {
  return { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: run, KATASTER_STORY: story, KATASTER_SLOT: String(slot ?? 0) };
}

// --------------------------------------------------------------------------
// Starting a run
// --------------------------------------------------------------------------
export interface StartOptions {
  root: string;
  config: OrchestratorConfig;
  profile: Obj;
  now: Date;
  only: string[] | null;
  /**
   * `--stories` or `--feature` of a new run, instead of `only`: resolved in the integration worktree, since the user's
   * checkout can be on another state than the base. A selection that cannot be built starts no run and leaves nothing behind.
   */
  select?: SelectionAsk | null;
  /** `--base`: the branch to cut the run from and to open its pull request against; the default branch when not given. */
  baseBranch?: string;
  /** Flags of the command line, over the configuration. */
  overrides?: { maxStories?: number; budgetUsd?: number; parallel?: number };
}

export type Started = { ok: true; state: RunState; warnings: string[] } | { ok: false; detail: string };

/**
 * The integration branch and its worktree, made ready to run the checkout's scripts in (`.claude/node_modules/yaml`),
 * and the first state of the run. The state is not written – the caller creates the store with the run's name.
 */
export function startRun(opts: StartOptions): Started {
  const { root, config, profile } = opts;
  const made = createIntegration({ root, config, profile, now: opts.now, ...(opts.baseBranch === undefined ? {} : { baseBranch: opts.baseBranch }) });
  if (!made.ok) return { ok: false, detail: made.detail };
  // Scripts only (the probe, `yaml`): the project's install runs later, and only when a story can start (`checkBase`).
  const prepared = prepareWorktree({ root, worktree: made.worktree, config: { ...config, worktree: { ...config.worktree, setup: [], copy: [] } }, profile });
  if (!prepared.ok) return { ok: false, detail: `integration worktree: ${prepared.detail}` };
  const limits = runLimits(config.limits, opts.overrides);
  const warnings = [...made.warnings];
  let only = opts.only;
  if (opts.select) {
    const probed = probeRehearsal(made.worktree);
    const selection = probed.ok ? selectFrom(probed.probe, opts.select) : null;
    if (!selection || selection.errors.length) {
      const detail = probed.ok ? `the selection cannot be built from ${made.base}:\n  - ${selection!.errors.join("\n  - ")}` : probed.detail;
      const dropped = dropIntegration(root, made);
      return { ok: false, detail: dropped.ok ? detail : `${detail}\n(${dropped.detail})` };
    }
    only = selection.ids;
    const limited = limitWarning(selection.ready, limits.maxStories);
    warnings.push(...selection.warnings, ...(limited ? [limited] : []));
  }
  const state: RunState = {
    version: 1,
    run: made.run,
    integrationBranch: made.branch,
    integrationWorktree: made.worktree,
    base: made.base,
    // Fixed for the run: `resume`, `answers` and `retry` go on against it, and the pull request targets it.
    baseBranch: made.baseBranch,
    baseCommit: made.baseCommit,
    harness: config.harness,
    // `--parallel` over `orchestrator.maxParallel`; fixed for the run, a `resume` goes on with it.
    parallel: opts.overrides?.parallel ?? config.maxParallel,
    limits,
    status: "running",
    startedAt: opts.now.toISOString(),
    only,
    stories: {},
    consecutiveBlocked: 0,
    stop: null,
    pr: null,
    // Fixed now (configuration and `--no-push`): a `resume` later must not push when the start said not to.
    finish: { push: config.finish.push, pullRequest: config.finish.pullRequest },
  };
  return { ok: true, state, warnings };
}

// --------------------------------------------------------------------------
// The loop
// --------------------------------------------------------------------------
type Halt = { reason: StopReason; detail: string };

const nextN = (story: StoryRun): number => Math.max(0, ...story.steps.map((s) => s.n)) + 1;

/** What the run has used so far: the tokens and the cost of every step. */
function usageOf(run: RunState): { tokens: number; costUsd: number | null } {
  let tokens = 0;
  let cost = 0;
  let priced = false;
  for (const story of Object.values(run.stories)) {
    for (const step of story.steps) {
      if (!step.usage) continue;
      tokens += step.usage.input + step.usage.output + step.usage.cacheRead + step.usage.cacheWrite;
      if (step.usage.costUsd !== null) {
        cost += step.usage.costUsd;
        priced = true;
      }
    }
  }
  return { tokens, costUsd: priced ? cost : null };
}

export async function drive(initial: RunState, deps: DriverDeps): Promise<RunResult> {
  const { adapter, store, config, root, now, signal } = deps;
  const drain = deps.drain ?? new AbortController().signal;
  const interrupted = (): boolean => signal.aborted || drain.aborted;
  const say = deps.say ?? ((line: string): void => void process.stdout.write(`${line}\n`));
  const iso = (): string => now().toISOString();
  const profile = readProfile(root);
  const { prices } = loadPrices(root);
  const backlog = profile.backlog;
  const noTracker = backlog !== null && typeof backlog === "object" && (backlog as Obj).provider === "jira";
  const commitReviews = (profile.artifacts as Obj | undefined)?.commitReviews !== false;
  /** Flaky files the check of the base found; the first merge writes them to the log (5.8) and clears this. */
  let baseFlaky: FlakyEntry[] = [];
  let baseChecked = false;
  /** The base was red: no story ran, the run is finished – there is nothing to resume (5.5). */
  let baseRed = false;
  /** Why the run cannot go on; set by a step, a merge or the integration worktree, read by the loop. */
  const stopped: { halt: Halt | null } = { halt: null };

  /** Fires with the first halt: waits that nothing else ends (a lock, a usage limit, a rate limit) end with it. */
  const haltAbort = new AbortController();
  /** The first halt counts. Every runner ends the step in hand and starts no new one (T16). */
  const setHalt = (halt: Halt): void => {
    if (stopped.halt) return;
    stopped.halt = halt;
    haltAbort.abort();
  };
  const interrupt = (detail = "the run was interrupted"): void => setHalt({ reason: "interrupted", detail });
  /** What ends a wait of a step: Ctrl+C once, or a halt. The call to the model itself goes on to its end. */
  const stepDrain = AbortSignal.any([drain, haltAbort.signal]);
  const sleep = deps.sleep ?? defaultSleep;

  // ---- what the runners share (T16) ---------------------------------------
  /** The merge of one story at a time; the gates too when `gates.exclusive` (always after the merge lock). */
  const mergeLock = new Mutex();
  const gatesLock = new Mutex();
  /** One reset time of a usage limit for all steps. */
  const usageGate: UsageGate = { until: null };
  /** The runners: a story from where it is to `done`, `blocked` or the halt. */
  const active = new Map<string, Promise<void>>();
  /** The slot of each runner (`KATASTER_SLOT`): 0 to `parallel - 1`, none twice. */
  const slots = new Map<string, number>();
  /** How often a story with `*` was passed by a later one (`pickNext`); kept in memory – a restart begins at 0. */
  let passed = new Map<string, number>();
  /** The first error a runner threw: the others finish their step, then it goes on. */
  let fatal: { error: unknown } | null = null;
  /**
   * A failure that Ctrl+C may have caused is none: it is no event, the story stays where it is. The signal has to reach
   * its handler first (`settle`).
   */
  const brokenByInterrupt = async (what: string): Promise<boolean> => {
    await settle();
    if (!interrupted()) return false;
    interrupt(`the run was interrupted during ${what}`);
    return true;
  };

  const read = (): RunState => {
    const state = store.read();
    if (!state) throw new Error(`the state of run ${initial.run} is gone`);
    return state;
  };

  /** Applies an event to a story and appends what the step left (record, lines) in one saved change. */
  const apply = (id: string, event: StoryEvent | null, extra: { record?: StepRecord; notes?: string[]; also?: (s: StoryRun) => void } = {}): StoryRun => {
    const state = store.update((st) => {
      let story = st.stories[id];
      const before = story.phase;
      if (event) story = transition(story, event, st.limits, iso());
      // In the same write as the event: a crash after it must not lose the count.
      if (story.phase !== before && (story.phase === "blocked" || story.phase === "done")) {
        st.consecutiveBlocked = story.phase === "blocked" ? st.consecutiveBlocked + 1 : 0;
      }
      if (extra.record) story.steps.push(extra.record);
      for (const line of extra.notes ?? []) if (!story.notes.includes(line)) story.notes.push(line);
      extra.also?.(story);
      st.stories[id] = story;
      return st;
    });
    if (event) store.log({ type: "event", story: id, event: event.type, phase: state.stories[id].phase });
    return state.stories[id];
  };

  /**
   * A story that is blocked while a merge of the integration branch stands in its worktree (the conflict round ended, or no
   * round is left) is left as it was, not in the middle of a merge. Anything else stands.
   */
  const abortStandingMerge = (id: string, worktree: string, branch: string): void => {
    if (read().stories[id]?.phase !== "blocked") return;
    const undone = abortMerge(worktree);
    apply(id, null, { notes: [undone.ok ? `the merge with ${branch} was aborted: the story is blocked` : `the merge with ${branch} could not be aborted and stands in ${worktree}: ${undone.detail}`] });
  };

  const leftovers = (step: StepDone): string[] => [...step.notes, ...step.denials.map((d) => `the harness refused: ${d}`)];

  /** What the builder said in a finished pass (`ready`), from its step file; null when the file cannot be read. */
  const builderOutput = (story: StoryRun, n: number): Partial<ImplementOutput> | null => {
    try {
      const file = join(store.dir, "steps", `${story.id.toLowerCase()}-${String(n).padStart(2, "0")}-implement.json`);
      return (JSON.parse(readFileSync(file, "utf8")) as { output?: Partial<ImplementOutput> }).output ?? null;
    } catch {
      return null;
    }
  };
  const readyPasses = (story: StoryRun): StepRecord[] => story.steps.filter((s) => s.step === "implement" && s.result === "ready");

  /** The criteria the builder named in its last finished pass – what the gates check against (E10). */
  const criteriaOf = (story: StoryRun): CriterionEvidence[] => {
    const last = readyPasses(story).at(-1);
    return (last && builderOutput(story, last.n)?.criteria) || [];
  };

  /**
   * What the builder said about the findings of `agent` since this reviewer's last review – a later pass overrides an
   * earlier one. The last review of this reviewer, not of whoever ran last: after a conflict round the code reviewer is
   * due again although the acceptance tester ran after it, and what the builder said to its findings must not be lost.
   */
  const resolvedOf = (story: StoryRun, agent: StepRecord["step"]): ImplementOutput["resolved"] => {
    // Only a step with a verdict is a review: one that was stopped or failed has answered none of the findings.
    const reviews = story.steps.filter((s) => s.step === agent && ["pass", "fix", "block"].includes(s.result));
    const lastReview = Math.max(0, ...reviews.map((s) => s.n));
    const byId = new Map<string, ImplementOutput["resolved"][number]>();
    for (const pass of readyPasses(story).filter((s) => s.n > lastReview)) {
      for (const r of builderOutput(story, pass.n)?.resolved ?? []) byId.set(r.id, r);
    }
    return [...byId.values()];
  };

  const gatesRecord = (story: StoryRun, n: number, report: GateReport): StepRecord => ({
    step: "gates",
    n,
    round: story.fixRounds,
    harness: null,
    session: null,
    model: null,
    startedAt: report.at,
    // A clock that is set back during a step must not make a record the store refuses.
    ms: Math.max(0, Math.round(report.durationMs)),
    usage: null,
    result: report.ok ? "ok" : `red: ${report.results.filter((r) => !r.ok).map((r) => r.name).join(", ")}`,
  });

  // ---- sharing the process (T16) ---------------------------------------------
  /**
   * Waits until the reset of a usage limit that a step is waiting for: no model step and no story starts before. Gates and
   * merges do not call it. False when the run is halted or interrupted meanwhile – the caller does not go on.
   */
  const waitForUsageLimit = async (): Promise<boolean> => {
    const began = now().getTime();
    let slept = 0;
    while (usageGate.until !== null && !stopped.halt && !interrupted()) {
      // Against the clock and in slices (as the step does): a clock that stands still ends it once the slices add up.
      const rest = Math.min(usageGate.until - now().getTime(), usageGate.until - began - slept);
      if (rest <= 0) break;
      const slice = Math.min(60_000, rest);
      await sleep(slice, AbortSignal.any([signal, stepDrain]));
      slept += slice;
    }
    return !stopped.halt && !interrupted();
  };

  /**
   * `work` with the locks, the merge lock first and the gates lock second. After the wait the halt and the abort are looked
   * at again – `work` reads the story anew. Null: the wait was cut short or the run is halted; `work` did not run.
   */
  const withLocks = async <T>(merge: boolean, gates: boolean, work: () => Promise<T>): Promise<{ value: T } | null> => {
    const releases: (() => void)[] = [];
    try {
      for (const lock of [merge ? mergeLock : null, gates ? gatesLock : null]) {
        if (!lock) continue;
        const release = await lock.acquire(stepDrain);
        if (!release) return null;
        releases.push(release);
      }
      if (stopped.halt || interrupted()) return null;
      return { value: await work() };
    } finally {
      for (const release of releases.reverse()) release();
    }
  };

  /**
   * The backlog of the integration branch. A merge writes into that worktree, so a read that fails while one is under way is
   * made again when it is done.
   */
  const probeEntries = async (worktree: string): Promise<ReturnType<typeof probeBacklog>> => {
    const first = probeBacklog(worktree);
    if (first.ok || !mergeLock.busy) return first;
    const again = await mergeLock.run(() => probeBacklog(worktree), stepDrain);
    return again ? again.value : first;
  };

  /**
   * The one note of a story on the files its builder changed that `touches` did not name (planning – it stops nothing):
   * each pass replaces the earlier one, and removes it when nothing lies outside any more.
   */
  const noteDeviations = (id: string): void => {
    const run = read();
    const story = run.stories[id];
    if (!story.touches.length || !story.worktree) return;
    const diff = git(story.worktree, ["diff", "--name-only", `${run.integrationBranch}...HEAD`]);
    if (!diff.ok) return;
    const extra = touchDeviations(lines(diff.stdout), story.touches, id);
    const note = extra.length ? `${OUTSIDE_TOUCHES}${extra.slice(0, 5).join(", ")}${extra.length > 5 ? `, … (${extra.length} files)` : ""}` : null;
    apply(id, null, {
      also: (s) => {
        s.notes = s.notes.filter((n) => !n.startsWith(OUTSIDE_TOUCHES));
        if (note) s.notes.push(note);
      },
    });
  };

  /**
   * Before the gates: what the builder changed that is not the builder's to change goes off the branch into a patch
   * (`proposals.ts`) and the gates look at what is left. A failure is a line and a note; the gate `protected-paths` is red then.
   */
  const setAsideProposals = (id: string, worktree: string, base: string, n: number): void => {
    const patchFile = store.proposalFile(id, n);
    const stateFile = relative(store.dir, patchFile).split(sep).join("/");
    const done = setAside({
      id,
      worktree,
      base,
      patchFile,
      stateFile,
      at: iso(),
      save: (proposal) => void apply(id, null, { also: (s) => void (s.proposals = withProposal(s.proposals, proposal)) }),
      forget: (file) =>
        void apply(id, null, {
          also: (s) => {
            const kept = (s.proposals ?? []).filter((p) => p.file !== file);
            if (kept.length) s.proposals = kept;
            else delete s.proposals;
          },
        }),
    });
    if (!done.ok) {
      say(`warning: ${id}: the proposed changes could not be set aside – ${done.detail}`);
      apply(id, null, { notes: [`the proposed changes could not be set aside: ${done.detail}`] });
      return;
    }
    if (!done.proposal) return;
    store.log({ type: "proposal", story: id, n, file: done.proposal.file, paths: done.proposal.paths });
    say(`${id}: set aside ${done.proposal.paths.length} proposed ${done.proposal.paths.length === 1 ? "change" : "changes"} for you (${done.proposal.paths.slice(0, 3).join(", ")}${done.proposal.paths.length > 3 ? ", …" : ""})`);
  };

  // ---- starting a story ---------------------------------------------------
  /** The story's worktree, ready to work in, and the event `started` – or `setup-failed` with the reason. */
  const setUp = async (entry: BacklogEntry): Promise<void> => {
    const run = read();
    const slot = slots.get(entry.id) ?? 0;
    const env = stepEnv(run.run, entry.id, slot);
    say(`${entry.id}: ${entry.title} – setting up`);
    const failed = async (detail: string): Promise<void> => {
      if (!(await brokenByInterrupt(`the setup of ${entry.id}`))) apply(entry.id, { type: "setup-failed", detail });
    };
    const made = createStoryWorktree({ root, run, story: { id: entry.id, branch: entry.branch } });
    if (!made.ok) return failed(made.detail);
    const left = (detail: string): string => `${detail} (the worktree stays at ${made.worktree})`;
    // Asynchronous: the stories that run meanwhile are not held up by an install.
    const prepared = await prepareWorktreeAsync({ root, worktree: made.worktree, config, profile, env });
    if (!prepared.ok) return failed(left(prepared.detail));
    const marked = markStarted(made.worktree, entry.id, env);
    if (!marked.ok) return failed(left(marked.detail));
    apply(entry.id, { type: "started", branch: made.branch, worktree: made.worktree, slot }, {
      notes: made.renamedTo ? [`an earlier branch '${made.branch}' had work of its own and was renamed to '${made.renamedTo}'`] : [],
    });
  };

  /** A story of the backlog enters the run as `planned`. */
  const register = (entry: BacklogEntry): void => {
    const planned = newStory(entry);
    store.update((st) => {
      st.stories[entry.id] = planned;
      return st;
    });
    store.log({ type: "story", story: entry.id, lane: entry.lane });
  };

  // ---- one phase of one story ---------------------------------------------
  const advance = async (id: string): Promise<void> => {
    const run = read();
    const story = run.stories[id];
    const env = stepEnv(run.run, id, story.slot);
    const deps2 = { adapter, store, config, now, signal, drain: stepDrain, say, sleep: deps.sleep, prices, usageGate };

    switch (story.phase) {
      case "planned": {
        const probed = await probeEntries(run.integrationWorktree);
        const found = probed.ok ? probed.entries.find((e) => e.id === id) : undefined;
        if (!found) {
          if (await brokenByInterrupt(`the setup of ${id}`)) return;
          apply(id, { type: "setup-failed", detail: probed.ok ? `${id} is not ready on ${run.integrationBranch}` : probed.detail });
          return;
        }
        await setUp(found);
        return;
      }

      case "implementing": {
        if (!(await waitForUsageLimit())) return;
        say(`${id}: building (round ${story.fixRounds})`);
        const result = await runStep(deps2, { step: "implement", run, story });
        const extra = { record: result.record, notes: leftovers(result) };
        // A conflict round that ends blocked (a question, a wrong spec, a step that failed) leaves its merge standing.
        const inConflict = story.order.kind === "conflict";
        const worktree = story.worktree ?? "";
        switch (result.kind) {
          case "implemented": {
            const open = result.output.questions.map((q) => `open question (${q.kind}): ${q.question}`);
            apply(id, { type: "implemented", output: result.output, session: result.session }, { ...extra, notes: [...extra.notes, ...(result.output.result === "ready" ? [] : open)] });
            if (inConflict) abortStandingMerge(id, worktree, run.integrationBranch);
            if (result.output.result === "ready") noteDeviations(id);
            return;
          }
          case "failed":
            apply(id, { type: "step-failed", step: "implement", kind: result.failure, detail: result.detail }, extra);
            if (inConflict) abortStandingMerge(id, worktree, run.integrationBranch);
            return;
          case "stop":
            apply(id, null, extra);
            setHalt({ reason: result.reason, detail: result.detail });
            return;
        }
        return;
      }

      case "verifying": {
        // The wait for the lock is no part of the gates' time: the clock of `runGates` starts after it.
        const locked = await withLocks(false, config.gates.exclusive, async () => {
          const now2 = read();
          const current = now2.stories[id];
          if (current.phase !== "verifying") return;
          const n = nextN(current);
          setAsideProposals(id, current.worktree ?? "", now2.integrationBranch, n);
          say(`${id}: running the gates`);
          // Read again: the gates look at the proposals this step has just set aside (a criterion may name one).
          const report = await runGates({
            story: read().stories[id],
            worktree: current.worktree ?? "",
            base: now2.integrationBranch,
            criteria: criteriaOf(current),
            env,
            timeoutMs: now2.limits.gateTimeoutMinutes * 60_000,
            logFile: store.gateLog(id, n),
            signal,
            e2e: config.gates.e2e,
            reuse: false,
            ownVerify: store.path(`verify-${id}.json`),
          });
          if (signal.aborted) return interrupt("the run was interrupted during the gates");
          // `verify` runs in a group of its own and a red one is real; the gates before it use `spawnSync`.
          if (!report.ok && report.results.at(-1)?.name !== "verify" && (await brokenByInterrupt("the gates"))) return;
          store.log({ type: "gates", story: id, n, ok: report.ok, results: report.results.map((r) => `${r.name}: ${r.ok ? "ok" : r.summary}`) });
          apply(id, { type: "gates", report }, { record: gatesRecord(current, n, report) });
        });
        if (!locked) interrupt("the run was interrupted while the gates waited for their turn");
        return;
      }

      case "reviewing": {
        const agent = story.pendingReviewers[0];
        if (!agent) {
          apply(id, { type: "step-failed", step: "code-reviewer", kind: "step-failed", detail: "the story is in review and no reviewer is due" });
          return;
        }
        const round = nextRound(story);
        if (!(await waitForUsageLimit())) return;
        say(`${id}: ${agent} (review round ${round})`);
        const result = await runStep(deps2, { step: agent, run, story, round, resolved: resolvedOf(story, agent) });
        const extra = { record: result.record, notes: leftovers(result) };
        switch (result.kind) {
          case "reviewed": {
            const record = recordReview(story, agent, result.output, { round, at: iso(), commit: result.commit });
            const after = apply(id, { type: "reviewed", review: record, interactions: result.output.interactions ?? [] }, extra);
            // Still `reviewing` means the round goes on with the next reviewer; the files are written when it is decided.
            if (after.phase === "reviewing" || !after.worktree) return;
            const written = writeReviews(after.worktree, after, { base: run.integrationBranch, commit: commitReviews, message: `${id}: review round ${round}` });
            // The merge renders them again (5.8, step 1) and fails there if it cannot – a line is enough here.
            if (!written.ok) apply(id, null, { notes: [`the review files were not written: ${written.detail}`] });
            return;
          }
          case "failed":
            apply(id, { type: "step-failed", step: agent, kind: result.failure, detail: result.detail }, extra);
            return;
          case "stop":
            apply(id, null, extra);
            setHalt({ reason: result.reason, detail: result.detail });
            return;
        }
        return;
      }

      case "merging": {
        // A merge is one at a time, and the gates inside it too when they are exclusive. The wait is no part of its time.
        const locked = await withLocks(true, config.gates.exclusive, async () => {
          const run2 = read();
          const story2 = run2.stories[id];
          // The story is read anew after the wait: `merging` is all that counts.
          if (story2.phase !== "merging") return;
          const n = nextN(story2);
          say(`${id}: merging into ${run2.integrationBranch}`);
          const worktree = story2.worktree ?? "";
          const merged = await mergeStory({
            root,
            baseFlaky,
            run: run2,
            story: story2,
            n,
            worktree,
            criteria: criteriaOf(story2),
            env,
            gateTimeoutMs: run2.limits.gateTimeoutMinutes * 60_000,
            gateLog: store.gateLog(id, n),
            e2e: config.gates.e2e,
            ownVerify: store.path(`verify-${id}.json`),
            noTracker,
            commitReviews,
            signal,
          });
          const record: StepRecord = {
            step: "merge",
            n,
            round: story2.fixRounds,
            harness: null,
            session: null,
            model: null,
            startedAt: iso(),
            ms: merged.ms,
            usage: null,
            result: merged.outcome.kind,
          };
          store.log({ type: "merge", story: id, n, outcome: merged.outcome.kind });
          const outcome = merged.outcome;
          const broken = outcome.kind === "failed" || outcome.kind === "integration-red" || (outcome.kind === "gates" && outcome.report.results.at(-1)?.name !== "verify");
          if (broken && (await brokenByInterrupt("the merge"))) return;
          switch (outcome.kind) {
            case "merged": {
              baseFlaky = [];
              apply(id, { type: "merged", commit: outcome.commit }, { record });
              const removed = removeWorktree(root, worktree);
              if (!removed.ok) apply(id, null, { notes: [`the worktree ${worktree} stays: ${removed.detail}`] });
              return;
            }
            case "gates":
              apply(id, { type: "gates", report: outcome.report }, { record });
              return;
            case "conflict": {
              // The merge stands in the story's worktree with its markers: the builder resolves it (the order `conflict`).
              apply(id, { type: "merge-conflict", files: outcome.files }, { record });
              // No more fix rounds: the story is blocked.
              abortStandingMerge(id, worktree, run2.integrationBranch);
              return;
            }
            case "failed":
              apply(id, { type: "step-failed", step: "implement", kind: "step-failed", detail: outcome.detail }, { record });
              return;
            case "integration-red":
              apply(id, null, { record });
              setHalt({ reason: "integration-red", detail: outcome.detail });
              return;
            case "aborted":
              return interrupt("the run was interrupted during the merge");
          }
          return;
        });
        if (!locked) interrupt("the run was interrupted while the merge waited for its turn");
        return;
      }

      default:
        return;
    }
  };

  /** The questions of the run, written anew. A file that cannot be written is a warning, not the end of a run. */
  const questions = (): void => {
    try {
      const written = writeQuestions(root, store, read(), now());
      for (const warning of written?.warnings ?? []) say(`warning: ${warning}`);
    } catch (error) {
      say(`warning: the questions were not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** A story from where it is to `done` or `blocked`, or until the run has to stop. */
  const runStory = async (id: string): Promise<void> => {
    for (;;) {
      if (stopped.halt) return;
      const story = read().stories[id];
      if (!WORK_PHASES.includes(story.phase)) break;
      if (interrupted()) return interrupt();
      await advance(id);
    }
    const end = read().stories[id];
    say(end.phase === "done" ? `${id}: done` : `${id}: blocked (${end.blocked?.kind}) – ${end.blocked?.detail}`);
    if (end.phase === "blocked") questions();
  };

  let reason: { reason: StopReason; detail: string } | null = null;

  // ---- the base ------------------------------------------------------------------
  /**
   * Once per new run, before the first story: `verify.ts` in the integration worktree. Every story is cut from this
   * base, so a red one turns the verify gate red for each of them and the builder spends its fix rounds on an error
   * that is not its own. Green: go on. Red: no story, no model call.
   */
  const checkBase = async (run: RunState): Promise<"green" | "red" | "interrupted"> => {
    const logFile = join(store.dir, "base-verify.log");
    say(`checking the base ${run.base} before the first story`);
    const started = Date.now();
    const env = { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: run.run, KATASTER_SLOT: "0" };
    // Now, and not in `startRun`: a run without a startable story installs nothing. Without the project's dependencies the
    // base would always be red; an install that fails is a red base as well.
    const prepared = prepareWorktree({ root, worktree: run.integrationWorktree, config, profile, env });
    const r = !prepared.ok
      ? { result: { name: "verify" as const, ok: false, summary: `the setup of the base failed – ${prepared.detail}`, excerpt: prepared.detail }, flaky: [] as string[] }
      : await runVerify({ worktree: run.integrationWorktree, env, e2e: config.gates.e2e, timeoutMs: run.limits.gateTimeoutMinutes * 60_000, logFile, signal });
    // What verify.ts appended to the flaky log is the run's, not the branch's: the books write it with the first story.
    resetFlakyLog(run.integrationWorktree);
    const ms = Math.max(0, Date.now() - started);
    // A setup that Ctrl+C ended says nothing about the base (a red one removes the integration worktree).
    if (!prepared.ok) await settle();
    if (signal.aborted || (drain.aborted && !prepared.ok)) return "interrupted";
    store.log({ type: "base-verify", ok: r.result.ok, ms, flaky: r.flaky });
    if (r.result.ok) {
      const at = iso();
      baseFlaky = r.flaky.map((file) => ({ at, file, branch: run.integrationBranch, commit: run.baseCommit }));
      return "green";
    }
    const detail = `the base is red before the first story: ${r.result.summary}`;
    say(`error: ${detail}`);
    for (const line of r.result.excerpt.split("\n").slice(-40)) say(`  ${line}`);
    say(`log: ${logFile}`);
    const removed = removeWorktree(root, run.integrationWorktree);
    say(`no story was started; fix ${run.base} and start \`kataster staffellauf\` again${removed.ok ? "" : ` (the worktree ${run.integrationWorktree} stays: ${removed.detail})`}`);
    reason = { reason: "integration-red", detail };
    return "red";
  };

  /**
   * Once per new run, before its first story: a run whose stories `answers` put there before it started has not been
   * checked either. False when the run cannot go on.
   */
  const baseIsGood = async (run: RunState): Promise<boolean> => {
    if (baseChecked || Object.values(run.stories).some((s) => s.phase !== "planned" || s.steps.length > 0)) return true;
    baseChecked = true;
    const base = await checkBase(run);
    if (base === "interrupted") interrupt("the run was interrupted while the base was checked");
    if (base === "red") baseRed = true;
    return base === "green";
  };

  // ---- the runners ---------------------------------------------------------------
  /** The lowest slot no runner has. */
  const freeSlot = (parallel: number): number => {
    for (let slot = 0; slot < parallel; slot += 1) if (![...slots.values()].includes(slot)) return slot;
    return 0;
  };

  /** A story from where it is on, in a runner of its own. An error that escapes it halts the run; the others end their step first. */
  const startRunner = (id: string, slot: number): void => {
    slots.set(id, slot);
    const runner = runStory(id)
      .catch((error: unknown) => {
        fatal ??= { error };
        setHalt({ reason: "interrupted", detail: `a runner failed: ${error instanceof Error ? error.message : String(error)}` });
      })
      .finally(() => {
        slots.delete(id);
        active.delete(id);
      });
    active.set(id, runner);
  };

  /**
   * Starts every story that may start now: first those a `resume` found under way, with the slot they had, then what the
   * scheduler picks (`pickNext`) until the run is full or nothing is left to pick. Why nothing more starts is `reason` – it
   * counts only when no story runs any more (the loop below), since a story that ends can make another one startable.
   */
  const startMore = async (): Promise<void> => {
    reason = null;
    for (;;) {
      if (interrupted()) return interrupt();
      if (stopped.halt) return;
      let run = read();
      if (active.size >= run.parallel) return;
      let stories = Object.values(run.stories);
      const runningOf = (state: RunState): StoryRun[] => [...active.keys()].map((id) => state.stories[id]).filter((s) => s && WORK_PHASES.includes(s.phase));

      // A story that is under way (after `resume`, T13) goes on before a new one starts – with the slot it has, and only
      // when it overlaps with none that runs: stories that were blocked one after the other can be under way together now.
      const underWay = stories.filter((s) => WORK_PHASES.includes(s.phase) && s.phase !== "planned" && !active.has(s.id));
      if (underWay.length) {
        // None can start now: a runner has to end first, and nothing new starts in front of the ones that wait.
        const resumed = pickResumed(underWay, runningOf(run), [...slots.values()]);
        if (!resumed) return;
        if (!(await baseIsGood(run))) return;
        if (interrupted()) continue;
        startRunner(resumed.id, resumed.slot ?? freeSlot(run.parallel));
        continue;
      }

      // No story starts while the run waits for a usage limit.
      if (!(await waitForUsageLimit())) continue;
      // Hours may have passed: what `stopReason` looks at (the budget, the blocked stories, the runners) is read again.
      run = read();
      if (active.size >= run.parallel) return;
      stories = Object.values(run.stories);

      const probed = await probeEntries(run.integrationWorktree);
      // A backlog that Ctrl+C kept from being read is not a red integration branch.
      if (!probed.ok && (await brokenByInterrupt("the reading of the backlog"))) return;
      const running = runningOf(run);
      const picked = probed.ok
        ? pickNext({
            entries: probed.entries,
            waiting: stories.filter((s) => s.phase === "planned" && !active.has(s.id)),
            running,
            taken: new Set(Object.keys(run.stories)),
            only: run.only,
            parallel: run.parallel,
            passed,
            // A story another story proposes to change does not start in this run.
            held: new Set(heldStories(run.stories).keys()),
          })
        : null;
      const next = picked ? (picked.kind === "new" ? picked.entry : run.stories[picked.id]) : null;
      const facts: StopFacts = {
        integrationRed: probed.ok ? null : `the backlog of ${run.integrationBranch} cannot be read: ${probed.detail}`,
        harnessUnavailable: null,
        interrupted: interrupted(),
        usage: run.limits.budgetTokens !== null || run.limits.budgetUsd !== null ? usageOf(run) : null,
        next: next ? { id: next.id, type: next.type } : null,
      };
      const stop = stopReason(run, facts);
      if (stop || !picked) {
        reason = stop ?? { reason: "nothing-left", detail: "no story is left that can start" };
        return;
      }
      if (!(await baseIsGood(run))) return;
      if (interrupted()) continue;
      passed = picked.passed;
      if (picked.kind === "new") register(picked.entry);
      startRunner(picked.kind === "new" ? picked.entry.id : picked.id, freeSlot(run.parallel));
    }
  };

  // ---- the loop ---------------------------------------------------------------
  try {
    try {
      await adapter.open(root, { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: initial.run });
    } catch (error) {
      setHalt({ reason: "harness-unavailable", detail: `the harness did not start: ${error instanceof Error ? error.message : String(error)}` });
    }
    for (;;) {
      if (!stopped.halt) {
        try {
          await startMore();
        } catch (error) {
          fatal ??= { error };
          setHalt({ reason: "interrupted", detail: `the loop failed: ${error instanceof Error ? error.message : String(error)}` });
        }
      }
      if (!active.size) break;
      // A halt lets the others end their step; they are waited for either way, so no runner is left behind a thrown error.
      await Promise.race(active.values());
    }
    if (fatal) throw (fatal as { error: unknown }).error;
  } finally {
    await adapter.close();
  }

  const final = read();
  const stop = stopped.halt ?? reason;
  // A story that is held stays `planned`: it is waiting for the user, not work this run has left.
  const heldNow = heldStories(final.stories);
  const open = Object.values(final.stories).some((s) => WORK_PHASES.includes(s.phase) && !(s.phase === "planned" && heldNow.has(s.id)));
  const isStopped = !baseRed && (open || (stop !== null && ["harness-unavailable", "interrupted", "integration-red"].includes(stop.reason)));
  let status: RunState["status"] = isStopped ? "stopped" : "finished";
  let ended = stop ? { at: iso(), reason: stop.reason, detail: stop.detail } : null;
  let finished: FinishReport | null = null;

  // The finish runs only for a run that would end as `finished` and whose base was not red (T11).
  if (status === "finished" && !baseRed) {
    const outcome = await finishRun({ root, store, config, profile, signal, drain, now, say, stop });
    finished = outcome.report;
    if (!outcome.ok) {
      status = "stopped";
      ended = { at: iso(), reason: outcome.reason === "interrupted" ? "interrupted" : "finish-failed", detail: outcome.detail };
    }
  }
  const result = store.update((st) => {
    st.status = status;
    st.stop = ended;
    return st;
  });
  store.log({ type: "run-end", status: result.status, reason: result.stop?.reason ?? null });
  questions();
  return { status: result.status, stop: result.stop, pr: result.pr, finish: finished };
}
