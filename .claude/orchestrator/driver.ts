/**
 * The driver (plan 5.5, T08): the loop that starts stories, runs their steps, applies the events and saves. One
 * runner for now – a story is taken from `planned` to `done` or `blocked` before the next one starts.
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
 * anew (`questions.ts`); `kataster run answers` (`answers.ts`) reads them and starts this loop again.
 *
 * Interrupting (T13): `drain` (Ctrl+C once) lets the step in hand end and applies its event, then the run stops as
 * `interrupted`; `signal` (twice) ends the children. Ctrl+C reaches the whole process group, so a setup, a merge or a
 * gate that uses `spawnSync` can fail because of it – while draining, such a failure is no event and the story stays
 * in its phase. `resume` and `retry` (`resume.ts`) prepare a run and start this loop again.
 *
 * Not yet (later tasks): metrics (T14), parallelism and the scheduler (T16).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrchestratorConfig } from "./config.ts";
import { nextEntry, runLimits, stopReason } from "./decide.ts";
import type { StopFacts } from "./decide.ts";
import { newStory, type StoryEvent, transition } from "./machine.ts";
import { finishRun, type FinishReport } from "./finish.ts";
import { abortMerge, mergeStory } from "./merge.ts";
import { writeQuestions } from "./questions.ts";
import { nextRound, recordReview, writeReviews } from "./reviews.ts";
import { resetFlakyLog, runGates, runVerify } from "./gates.ts";
import type { FlakyEntry } from "../lib/flaky.ts";
import { loadPrices } from "../lib/metrics.ts";
import type { HarnessAdapter } from "./harness/types.ts";
import { runStep, settle, type StepDone } from "./step.ts";
import type { Store } from "./store.ts";
import type { BacklogEntry, CriterionEvidence, GateReport, ImplementOutput, RunState, StepRecord, StopReason, StoryRun } from "./types.ts";
import { createIntegration, createStoryWorktree, markStarted, type Outcome, prepareWorktree, probeBacklog, removeWorktree } from "./worktree.ts";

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
  /** Flags of the command line, over the configuration. */
  overrides?: { maxStories?: number; budgetUsd?: number };
}

export type Started = { ok: true; state: RunState; warnings: string[] } | { ok: false; detail: string };

/**
 * The integration branch and its worktree, made ready to run the checkout's scripts in (`.claude/node_modules/yaml`),
 * and the first state of the run. The state is not written – the caller creates the store with the run's name.
 */
export function startRun(opts: StartOptions): Started {
  const { root, config, profile } = opts;
  const made = createIntegration({ root, config, profile, now: opts.now });
  if (!made.ok) return { ok: false, detail: made.detail };
  // Scripts only (the probe, `yaml`): the project's install runs later, and only when a story can start (`checkBase`).
  const prepared = prepareWorktree({ root, worktree: made.worktree, config: { ...config, worktree: { ...config.worktree, setup: [], copy: [] } }, profile });
  if (!prepared.ok) return { ok: false, detail: `integration worktree: ${prepared.detail}` };
  const limits = runLimits(config.limits, opts.overrides);
  const state: RunState = {
    version: 1,
    run: made.run,
    integrationBranch: made.branch,
    integrationWorktree: made.worktree,
    base: made.base,
    baseCommit: made.baseCommit,
    harness: config.harness,
    parallel: 1,
    limits,
    status: "running",
    startedAt: opts.now.toISOString(),
    only: opts.only,
    stories: {},
    consecutiveBlocked: 0,
    stop: null,
    pr: null,
    // Fixed now (configuration and `--no-push`): a `resume` later must not push when the start said not to.
    finish: { push: config.finish.push, pullRequest: config.finish.pullRequest },
  };
  return { ok: true, state, warnings: made.warnings };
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

  const interrupt = (detail = "the run was interrupted"): void => {
    stopped.halt ??= { reason: "interrupted", detail };
  };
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

  // ---- starting a story ---------------------------------------------------
  /** The story's worktree, ready to work in, and the event `started` – or `setup-failed` with the reason. */
  const setUp = async (entry: BacklogEntry): Promise<void> => {
    const run = read();
    const env = stepEnv(run.run, entry.id, 0);
    say(`${entry.id}: ${entry.title} – setting up`);
    const failed = async (detail: string): Promise<void> => {
      if (!(await brokenByInterrupt(`the setup of ${entry.id}`))) apply(entry.id, { type: "setup-failed", detail });
    };
    const made = createStoryWorktree({ root, run, story: { id: entry.id, branch: entry.branch } });
    if (!made.ok) return failed(made.detail);
    const left = (detail: string): string => `${detail} (the worktree stays at ${made.worktree})`;
    const prepared = prepareWorktree({ root, worktree: made.worktree, config, profile, env });
    if (!prepared.ok) return failed(left(prepared.detail));
    const marked = markStarted(made.worktree, entry.id, env);
    if (!marked.ok) return failed(left(marked.detail));
    apply(entry.id, { type: "started", branch: made.branch, worktree: made.worktree, slot: 0 }, {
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
    const deps2 = { adapter, store, config, now, signal, drain, say, sleep: deps.sleep, prices };

    switch (story.phase) {
      case "planned": {
        const probed = probeBacklog(run.integrationWorktree);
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
            return;
          }
          case "failed":
            apply(id, { type: "step-failed", step: "implement", kind: result.failure, detail: result.detail }, extra);
            if (inConflict) abortStandingMerge(id, worktree, run.integrationBranch);
            return;
          case "stop":
            apply(id, null, extra);
            stopped.halt = { reason: result.reason, detail: result.detail };
            return;
        }
        return;
      }

      case "verifying": {
        const n = nextN(story);
        say(`${id}: running the gates`);
        const report = await runGates({
          story,
          worktree: story.worktree ?? "",
          base: run.integrationBranch,
          criteria: criteriaOf(story),
          env,
          timeoutMs: run.limits.gateTimeoutMinutes * 60_000,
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
        apply(id, { type: "gates", report }, { record: gatesRecord(story, n, report) });
        return;
      }

      case "reviewing": {
        const agent = story.pendingReviewers[0];
        if (!agent) {
          apply(id, { type: "step-failed", step: "code-reviewer", kind: "step-failed", detail: "the story is in review and no reviewer is due" });
          return;
        }
        const round = nextRound(story);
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
            stopped.halt = { reason: result.reason, detail: result.detail };
            return;
        }
        return;
      }

      case "merging": {
        const n = nextN(story);
        say(`${id}: merging into ${run.integrationBranch}`);
        const worktree = story.worktree ?? "";
        const merged = await mergeStory({
          root,
          baseFlaky,
          run,
          story,
          n,
          worktree,
          criteria: criteriaOf(story),
          env,
          gateTimeoutMs: run.limits.gateTimeoutMinutes * 60_000,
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
          round: story.fixRounds,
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
            abortStandingMerge(id, worktree, run.integrationBranch);
            return;
          }
          case "failed":
            apply(id, { type: "step-failed", step: "implement", kind: "step-failed", detail: outcome.detail }, { record });
            return;
          case "integration-red":
            apply(id, null, { record });
            stopped.halt = { reason: "integration-red", detail: outcome.detail };
            return;
          case "aborted":
            return interrupt("the run was interrupted during the merge");
        }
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

  // ---- the next story -------------------------------------------------------
  /** The first story that can start. */
  const pickNext = (run: RunState): { entry: BacklogEntry | null; red: string | null } => {
    const probed = probeBacklog(run.integrationWorktree);
    if (!probed.ok) return { entry: null, red: `the backlog of ${run.integrationBranch} cannot be read: ${probed.detail}` };
    return { entry: nextEntry(probed.entries, new Set(Object.keys(run.stories)), run.only), red: null };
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
    say(`no story was started; fix ${run.base} and start \`kataster run\` again${removed.ok ? "" : ` (the worktree ${run.integrationWorktree} stays: ${removed.detail})`}`);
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

  // ---- the loop ---------------------------------------------------------------
  try {
    try {
      await adapter.open(root, { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: initial.run });
    } catch (error) {
      stopped.halt = { reason: "harness-unavailable", detail: `the harness did not start: ${error instanceof Error ? error.message : String(error)}` };
    }
    while (!stopped.halt) {
      if (interrupted()) {
        interrupt();
        break;
      }
      const run = read();
      // A story that is under way (after `resume`, T13) is finished before a new one starts.
      const working = Object.values(run.stories).find((s) => WORK_PHASES.includes(s.phase));
      if (working) {
        if (!(await baseIsGood(run))) break;
        if (interrupted()) continue;
        await runStory(working.id);
        if (stopped.halt) break;
        continue;
      }
      const picked = pickNext(run);
      // A backlog that Ctrl+C kept from being read is not a red integration branch.
      if (picked.red !== null && (await brokenByInterrupt("the reading of the backlog"))) break;
      const facts: StopFacts = {
        integrationRed: picked.red,
        harnessUnavailable: null,
        interrupted: interrupted(),
        usage: run.limits.budgetTokens !== null || run.limits.budgetUsd !== null ? usageOf(run) : null,
        next: picked.entry ? { id: picked.entry.id, type: picked.entry.type } : null,
      };
      const stop = stopReason(run, facts);
      if (stop || !picked.entry) {
        reason = stop ?? { reason: "nothing-left", detail: "no story is left that can start" };
        break;
      }
      if (!(await baseIsGood(run))) break;
      if (interrupted()) continue;
      register(picked.entry);
      await runStory(picked.entry.id);
      if (stopped.halt) break;
    }
  } finally {
    await adapter.close();
  }

  const final = read();
  const stop = stopped.halt ?? reason;
  const open = Object.values(final.stories).some((s) => WORK_PHASES.includes(s.phase));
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
