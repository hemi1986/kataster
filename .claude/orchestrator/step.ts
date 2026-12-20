/**
 * One LLM step, from the prompt to a checked result (plan 5.6): `runStep` builds the prompt, calls the harness adapter,
 * deals with what can go wrong at the harness, checks the answer against the schema and the rules a schema cannot
 * say, and returns either a result the driver turns into an event, or the reason the run has to stop.
 *
 * What it does not do: it applies no event (`machine.ts` does), writes no `run.json` (the caller appends the
 * `StepRecord` it returns), sets no metrics marker (T14) and renders no review file (`reviews.ts` does, T09). It writes the step file
 * under `steps/` – first with the prompt, at the end with everything.
 *
 * Failure handling, in the order of the plan:
 *   auth               the run stops (`harness-unavailable`); no story is blocked for it
 *   rate-limit         wait (`retryAfterMs`, else 1, 2, 4, 8 … minutes) up to `rateLimitWaitMinutes` in all, then stop;
 *                      it is no attempt. A reply that had a session goes on in a new one with the full prompt (`build`
 *                      as `resume`, a review from scratch), else the same prompt is sent again
 *   usage limit        a rate limit whose `retryAfterMs` is longer than what is left of that: wait until the reset, up
 *                      to `usageLimitWaitMinutes`; longer, 0, or back right after such a wait: stop
 *   unavailable        the provider is down: waits like a rate limit, on the same limit, and is no attempt; then the same
 *                      session goes on with a short prompt – or the same prompt again when no session has it yet
 *   budget / aborted   the run stops (`budget` / `interrupted`); the story stays in its phase
 *   session-not-found  at once a new session with the full prompt; no attempt
 *   timeout / crash    one second attempt – implement as `resume` in a new session, a review from scratch – then
 *                      `step-failed`
 *   a bad answer       one retry in the same session with the list of what is wrong, then `invalid-output`
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { matchesAny } from "../lib/glob.ts";
import { costOf, resolvePrice, totalTokens } from "../lib/metrics.ts";
import type { Price, PriceTable } from "../lib/metrics.ts";
import { schemaErrors } from "../lib/json-schema.ts";
import type { OrchestratorConfig } from "./config.ts";
import { siblingFindings } from "./decide.ts";
import { earlierFindings } from "./store.ts";
import { probeCommands } from "./worktree.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import type { FailureKind, HarnessAdapter, ModelChoice, StepReply, StepRequest, StepUsage } from "./harness/types.ts";
import {
  chooseDiff, continuePrompt, decidedAnswers, DIFF_EXCLUDES, implementPrompt, isFullPrompt, loadRules, MAX_DIFF, retryPrompt, reviewPrompt, sayOf,
} from "./prompts.ts";
import type { AsideFact, PreviousFinding, PromptFacts } from "./prompts.ts";
import { patchText } from "./proposals.ts";
import { lastReview } from "./reviews.ts";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "./schemas.ts";
import type { Store } from "./store.ts";
import type { Finding, HarnessName, ImplementOutput, ReviewerName, ReviewOutput, RunState, StepName, StepRecord, StoryRun, WorkOrder } from "./types.ts";

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Collected metrics never make a tree dirty (the convention of `lib/git.ts`); they are not a reviewer's work. */
const METRICS_DIR = "docs/stories/metrics/";
const MINUTE = 60_000;
const NO_USAGE: StepUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null };

// --------------------------------------------------------------------------
// What a schema cannot say (plan 4.4)
// --------------------------------------------------------------------------
/**
 * What the code can set right itself, so it costs no retry: a merge blocker is a blocker, and `fixNow` on a blocker or
 * a major means nothing – those are fixed anyway (models set it there). Returns a new value; anything that does not
 * look like a review is returned as it is, for the schema to refuse.
 */
export function normalizeReview(output: unknown): unknown {
  if (!isObject(output) || !Array.isArray(output.findings)) return output;
  const findings = output.findings.map((f) => {
    if (!isObject(f)) return f;
    const next: Obj = { ...f };
    if (next.mergeBlocker !== null && next.mergeBlocker !== undefined) next.severity = "blocker";
    if (next.fixNow === true && (next.severity === "blocker" || next.severity === "major")) next.fixNow = false;
    return next;
  });
  return { ...output, findings };
}

export interface SemanticContext {
  /** An implement step: the order it works on. */
  order?: WorkOrder;
  /** The story of the step, builder or reviewer – a finding about the story itself is no interaction. */
  story?: string;
  /** A review: the IDs of the earlier findings it has to name in `previous`; empty for a first review. */
  previousIds?: string[];
}

const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x));

/** The rules of the table in 4.4. Every hit counts like a schema error. Expects a value that passed the schema. */
export function semanticErrors(step: StepName, output: unknown, ctx: SemanticContext): string[] {
  const errs: string[] = [];
  const o = output as Partial<ImplementOutput & ReviewOutput>;
  if (ctx.story !== undefined) {
    for (const [i, x] of (o.interactions ?? []).entries()) {
      if (x.story === ctx.story) errs.push(`interactions[${i}].story: ${x.story} is the story of this step – only a finding about another story of the feature belongs in interactions`);
    }
  }
  for (const [i, q] of (o.questions ?? []).entries()) {
    if (!q.options.some((opt) => opt.key === q.recommended)) errs.push(`questions[${i}].recommended: "${q.recommended}" is not a key of its options (${q.options.map((x) => x.key).join(", ")})`);
  }

  if (step === "implement") {
    const out = output as ImplementOutput;
    if (out.result === "ready") {
      if (out.questions.length) errs.push("result is ready, but questions is not empty – a question means blocked or spec-wrong");
      if (out.resolved.some((r) => r.action === "open")) errs.push("result is ready, but a finding in resolved is still open");
    } else if (!out.questions.length) {
      errs.push(`result is ${out.result}: name the question that blocks you in questions`);
    }
    if (ctx.order?.kind === "findings") {
      const ids = ctx.order.findings.map((f) => f.id);
      const named = out.resolved.map((r) => r.id);
      if (!sameSet(named, ids)) errs.push(`resolved must name exactly the findings of the task (${ids.join(", ")}), once each – it names ${named.length ? named.join(", ") : "none"}`);
      for (const f of ctx.order.findings) {
        if (f.mergeBlocker !== null && out.resolved.some((r) => r.id === f.id && r.action === "skipped")) errs.push(`${f.id} is a merge blocker (${f.mergeBlocker}) and is never skipped – fix it`);
      }
    }
    return errs;
  }

  const out = output as ReviewOutput;
  const ids = ctx.previousIds ?? [];
  const named = out.previous.map((p) => p.id);
  if (!sameSet(named, ids)) {
    errs.push(ids.length
      ? `previous must name exactly the earlier findings (${ids.join(", ")}), once each – it names ${named.length ? named.join(", ") : "none"}`
      : "previous must be empty: this is not a re-review");
  }
  if (out.verdict === "fix") {
    const needs = out.findings.some((f) => f.severity === "blocker" || f.severity === "major" || f.mergeBlocker !== null || f.fixNow) || out.previous.some((p) => p.state === "still-open");
    if (!needs) errs.push("verdict is fix, but no finding is a blocker, a major, a merge blocker or fixNow – say pass, or list what has to be fixed");
  }
  if (out.verdict === "block" && !out.questions.length) errs.push("verdict is block: name the question that makes the story unsolvable in questions");
  return errs;
}

/** Normalise, then the schema, then the rules – the problems of an answer, empty when it is good. */
export function checkOutput(step: StepName, output: unknown, ctx: SemanticContext): { output: unknown; errors: string[] } {
  if (output === undefined) return { output, errors: ["the last message holds no JSON object"] };
  const value = step === "implement" ? output : normalizeReview(output);
  const errors = schemaErrors(value, step === "implement" ? IMPLEMENT_SCHEMA : REVIEW_SCHEMA);
  return { output: value, errors: errors.length ? errors : semanticErrors(step, value, ctx) };
}

/**
 * The findings an agent has to look at again: those of its latest review that a fix pass took (the rows of `decideReview`),
 * without the ones the user accepted.
 */
export function previousFindings(story: Pick<StoryRun, "reviews" | "accepted">, agent: ReviewerName): Finding[] {
  const last = [...story.reviews].reverse().find((r) => r.agent === agent);
  if (!last) return [];
  const accepted = new Set(story.accepted ?? []);
  return last.findings.filter((f) => !accepted.has(f.id) && (f.severity === "blocker" || f.severity === "major" || f.mergeBlocker !== null || (f.severity === "minor" && f.fixNow)));
}

/** The wait after the k-th rate limit without a hint: 1, 2, 4, 8 … minutes. */
export const backoffMs = (k: number): number => 2 ** k * MINUTE;

// --------------------------------------------------------------------------
// Prices and times
// --------------------------------------------------------------------------
/** The price of the model a step names (`provider/model` for OpenCode), or null. */
export function priceOfChoice(choice: ModelChoice, harness: HarnessName, prices: PriceTable): Price | null {
  const { model, provider } = splitModel(choice.model, harness);
  return resolvePrice(prices, model, provider).price;
}

/** Provider and model of what a step names: `provider/model` for OpenCode, anything else is an Anthropic model. */
export function splitModel(name: string, harness: HarnessName): { provider: string; model: string } {
  const slash = harness === "opencode" ? name.indexOf("/") : -1;
  return slash > 0 ? { provider: name.slice(0, slash), model: name.slice(slash + 1) } : { provider: "anthropic", model: name };
}

/**
 * The cost of one reply where the harness names none, or 0 for tokens it used (OpenCode with a subscription): from the
 * price of the step's model. Without a model or a price the reply stays as it is.
 */
function withCost(usage: StepUsage, choice: ModelChoice | null, harness: HarnessName, prices: PriceTable): StepUsage {
  if (!choice || (usage.costUsd !== null && usage.costUsd !== 0)) return usage;
  const tokens = { input: usage.input, output: usage.output, reasoning: 0, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cacheWrite1h: 0 };
  if (totalTokens(tokens) === 0) return usage;
  const costUsd = costOf(tokens, priceOfChoice(choice, harness, prices));
  return costUsd === null ? usage : { ...usage, costUsd };
}

/** `2026-12-15 14:30` in the time of this machine. */
export function localTime(date: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

// --------------------------------------------------------------------------
// What a prompt is made from, read in the worktree
// --------------------------------------------------------------------------
type Gathered = { ok: true; facts: PromptFacts } | { ok: false; detail: string };

const tail = (text: string, max = 600): string => (text.length > max ? `…${text.slice(-max)}` : text).trim();

function node(worktree: string, script: string, args: string[]): { ok: true; stdout: string } | { ok: false; detail: string } {
  const r = spawnSync(process.execPath, [join(worktree, script), ...args], { cwd: worktree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { ok: false, detail: `${script}: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, detail: `${script} exited with ${r.status}: ${tail(`${r.stdout}${r.stderr}`)}` };
  return { ok: true, stdout: r.stdout };
}

/**
 * The facts of a full prompt. The context pack and the characterization come from processes in the worktree (E9),
 * the rest from git. The files are read for a builder, the diff for a reviewer.
 */
export function gatherFacts(opts: { worktree: string; story: StoryRun; base: string; rules: "build" | "review"; diff: boolean; since?: string | null; fromSiblings?: PromptFacts["fromSiblings"] }): Gathered {
  const { worktree, story, base } = opts;
  const pack = node(worktree, ".claude/skills/implement/scripts/story-context.ts", [story.id]);
  if (!pack.ok) return { ok: false, detail: `context pack: ${pack.detail}` };

  const merge = git(worktree, ["merge-base", base, "HEAD"]);
  if (!merge.ok) return { ok: false, detail: `git merge-base ${base} HEAD: ${why(merge)}` };
  const from = merge.stdout.trim();
  const log = git(worktree, ["log", "--oneline", `${from}..HEAD`]);
  const status = git(worktree, ["status", "--short"]);
  if (!log.ok || !status.ok) return { ok: false, detail: `git ${log.ok ? "status" : "log"}: ${why(log.ok ? status : log)}` };

  let touched: string[] = [];
  let untested: string[] = [];
  let commands: PromptFacts["commands"];
  if (!opts.diff) {
    // A worktree cut before `probe.ts commands` existed (a run resumed after an upgrade) answers with a failure: the
    // builder is then told no commands.
    const probed = probeCommands(worktree);
    if (probed.ok) commands = probed.commands;
    if (story.touches.length) {
      const tracked = git(worktree, ["ls-files"]);
      if (!tracked.ok) return { ok: false, detail: `git ls-files: ${why(tracked)}` };
      touched = lines(tracked.stdout).filter((f) => matchesAny(f, story.touches)).sort();
    }
    untested = untestedSources(worktree, story.id);
  }

  let diff: PromptFacts["diff"] = { kind: "full", text: "" };
  if (opts.diff) {
    const exclude = DIFF_EXCLUDES.map((d) => `:(exclude)${d}`);
    const text = git(worktree, ["diff", from, "HEAD", "--", ".", ...exclude]);
    const stat = git(worktree, ["diff", "--stat", from, "HEAD", "--", ".", ...exclude]);
    if (!text.ok || !stat.ok) return { ok: false, detail: `git diff: ${why(text.ok ? stat : text)}` };
    diff = chooseDiff(text.stdout, stat.stdout, ["git", "diff", from, "HEAD", "--", ".", ...exclude.map((e) => `'${e}'`)].join(" "));
  }

  const fixDiff = opts.diff && opts.since ? changesSince(worktree, opts.since) : undefined;

  return {
    ok: true,
    facts: {
      id: story.id,
      title: story.title,
      base,
      rules: loadRules(opts.rules),
      contextPack: pack.stdout,
      touched,
      untested,
      ...(commands === undefined ? {} : { commands }),
      log: log.stdout,
      status: status.stdout,
      diff,
      fromSiblings: opts.fromSiblings ?? [],
      reported: story.interactions ?? [],
      decided: decidedAnswers(story.answered),
      ...(fixDiff === undefined ? {} : { fixDiff }),
    },
  };
}

/**
 * What changed between the commit a reviewer looked at and `HEAD`, with the exceptions of the whole diff – or undefined
 * when that is no clear answer: the commit is no ancestor of `HEAD` (a rebase), a merge commit lies between them, git
 * fails, or the diff is longer than `MAX_DIFF`. The whole diff stays in the prompt either way.
 */
function changesSince(worktree: string, since: string): string | undefined {
  if (!git(worktree, ["merge-base", "--is-ancestor", since, "HEAD"]).ok) return undefined;
  const merges = git(worktree, ["rev-list", "--merges", `${since}..HEAD`]);
  if (!merges.ok || lines(merges.stdout).length) return undefined;
  const exclude = DIFF_EXCLUDES.map((d) => `:(exclude)${d}`);
  const text = git(worktree, ["diff", since, "HEAD", "--", ".", ...exclude]);
  if (!text.ok || text.stdout.length > MAX_DIFF) return undefined;
  return text.stdout;
}

/** Source files `characterize.ts --story` finds without a test. A failing script is no reason to stop a step. */
function untestedSources(worktree: string, id: string): string[] {
  const r = node(worktree, ".claude/skills/implement/scripts/characterize.ts", ["--story", id, "--json"]);
  if (!r.ok) return [];
  try {
    const parsed = JSON.parse(r.stdout) as { sources?: { file?: unknown; covered?: unknown }[] };
    return [...new Set((parsed.sources ?? []).filter((s) => s.covered === false && typeof s.file === "string").map((s) => s.file as string))].sort();
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------------
// runStep
// --------------------------------------------------------------------------
export interface StepDeps {
  adapter: HarnessAdapter;
  store: Store;
  config: OrchestratorConfig;
  now: () => Date;
  signal: AbortSignal;
  /** The project's `metrics.prices`; the built-in list applies where they name nothing. */
  prices?: PriceTable;
  /** Ctrl+C once: the step in hand ends, but nothing new starts – a wait ends at once. */
  drain?: AbortSignal;
  /** Waits for a rate limit or a provider that is down; ends at once when the signal fires. Default: a timer. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** A line for the person at the terminal: a wait can take an hour. Default: nothing. */
  say?: (line: string) => void;
  /** The reset time of a usage limit that all steps of the run wait for (T16); without one a step waits alone. */
  usageGate?: UsageGate;
}

/** When the usage limit that holds up the run resets (epoch ms), or null; the driver and every step of it share one. */
export interface UsageGate {
  until: number | null;
}

export interface StepJob {
  step: StepName;
  /** A snapshot of the run and of the story (in its worktree) the step is for. */
  run: RunState;
  story: StoryRun;
  /** A review: the round it belongs to. An implement step takes the story's `fixRounds`. */
  round?: number;
  /** A re-review: what the builder reported for the earlier findings. */
  resolved?: ImplementOutput["resolved"];
}

export interface StepDone {
  /** For `story.steps`; the caller appends it. */
  record: StepRecord;
  /** The step file under `steps/`. */
  file: string;
  /** Commands the harness refused (they feed the summary's list for new allow rules). */
  denials: string[];
  /** Lines for the story's `notes`. */
  notes: string[];
}

export type StepResult =
  | ({ kind: "implemented"; output: ImplementOutput; session: string } & StepDone)
  /** `commit` is the `HEAD` the reviewer looked at (it goes into the `ReviewRecord`). */
  | ({ kind: "reviewed"; agent: ReviewerName; output: ReviewOutput; session: string; commit: string } & StepDone)
  /** The story cannot go on: the event `step-failed`. */
  | ({ kind: "failed"; failure: "invalid-output" | "step-failed"; detail: string; session: string | null } & StepDone)
  /** The run has to stop; the story stays where it is. */
  | ({ kind: "stop"; reason: "harness-unavailable" | "budget" | "interrupted"; detail: string } & StepDone);

interface Attempt { prompt: string; reply: StepReply | null; errors: string[] }

/**
 * Lets a signal that arrived while the process was blocked in `spawnSync` reach its handler: the handler runs only in a
 * later turn of the event loop, and Ctrl+C ends the children of `spawnSync` – their failure must not be taken for one.
 */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

export const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

const addUsage = (a: StepUsage, b: StepUsage): StepUsage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  costUsd: a.costUsd === null && b.costUsd === null ? null : (a.costUsd ?? 0) + (b.costUsd ?? 0),
});

/** What the steps of the run have cost so far, in USD; steps without a price count nothing. */
export const spentUsd = (run: RunState): number =>
  Object.values(run.stories).reduce((sum, s) => sum + s.steps.reduce((x, st) => x + (st.usage?.costUsd ?? 0), 0), 0);

/**
 * What a step that wrote nothing on purpose left in the tree is put aside – after a review, and before `resume` goes on
 * with a story whose review or merge was cut off. The line for the story's `notes`, or null when there was nothing.
 */
export function stashLeftovers(worktree: string, run: string, story: string, step: string): string | null {
  const dirty = dirtyPaths(worktree);
  if (!dirty.ok) return null;
  const work = dirty.paths.filter((p) => !p.startsWith(METRICS_DIR));
  if (!work.length) return null;
  const stash = git(worktree, ["stash", "push", "--include-untracked", "-m", `kataster ${run} ${story} ${step}`, "--", ...work]);
  return stash.ok
    ? `${step} left ${work.length} uncommitted path${work.length === 1 ? "" : "s"} (stashed): ${work.slice(0, 5).join(", ")}${work.length > 5 ? ", …" : ""}`
    : `${step} left uncommitted paths and they could not be stashed (${why(stash)}): ${work.slice(0, 5).join(", ")}`;
}

export async function runStep(deps: StepDeps, job: StepJob): Promise<StepResult> {
  const { adapter, store, config, now, signal } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const drain = deps.drain ?? new AbortController().signal;
  const { run, story, step } = job;
  const isImplement = step === "implement";
  const worktree = story.worktree;
  const startedAt = now();
  const n = Math.max(0, ...story.steps.map((s) => s.n)) + 1;
  const round = isImplement ? story.fixRounds : (job.round ?? 0);
  const limits = run.limits;
  const model = config.steps[step][run.harness];
  const harness = run.harness;
  const schema = (isImplement ? IMPLEMENT_SCHEMA : REVIEW_SCHEMA) as Record<string, unknown>;
  const env: Record<string, string> = {
    KATASTER_ORCHESTRATED: "1",
    KATASTER_RUN: run.run,
    KATASTER_STORY: story.id,
    KATASTER_SLOT: String(story.slot ?? 0),
  };

  const attempts: Attempt[] = [];
  const notes: string[] = [];
  const denials = new Set<string>();
  let usage: StepUsage = { ...NO_USAGE };
  let session: string | null = isImplement ? story.builderSession : null;
  let order: WorkOrder = story.order;
  let firstPrompt = "";
  let crashes = 0;
  let invalid = 0;
  /** The short waits, which count against `rateLimitWaitMinutes`, and the waits for a usage limit, which do not. */
  let waitedMs = 0;
  let usageWaitedMs = 0;
  let backoffs = 0;
  /** A usage limit was waited for and no call has succeeded since. */
  let afterUsageWait = false;
  let headBefore: string | null = null;

  const previous: PreviousFinding[] = isImplement ? [] : previousFindings(story, step as ReviewerName).map((finding) => ({ finding, says: sayOf(job.resolved, finding) }));

  const finish = (result: string, fields: Obj): StepResult => {
    const record: StepRecord = {
      step,
      n,
      round,
      harness,
      session: (fields.session as string | null | undefined) ?? lastSession(attempts),
      model: model?.model ?? null,
      startedAt: startedAt.toISOString(),
      ms: Math.max(0, now().getTime() - startedAt.getTime()),
      ...(waitedMs + usageWaitedMs > 0 ? { waitedMs: Math.round(waitedMs + usageWaitedMs) } : {}),
      usage,
      result,
    };
    const file = store.writeStep({
      story: story.id,
      record,
      prompt: firstPrompt,
      raw: attempts,
      ...(fields.output === undefined ? {} : { output: fields.output }),
      errors: attempts.length ? attempts[attempts.length - 1].errors : [],
    });
    store.log({ type: "step", story: story.id, step, n, round, result, session: record.session });
    return { ...fields, record, file, denials: [...denials], notes } as unknown as StepResult;
  };
  const stop = (reason: "harness-unavailable" | "budget" | "interrupted", detail: string): StepResult => finish(`stopped: ${reason}`, { kind: "stop", reason, detail });
  const failed = (failure: "invalid-output" | "step-failed", detail: string): StepResult => finish(failure, { kind: "failed", failure, detail, session: lastSession(attempts) });

  if (!worktree) return failed("step-failed", `${story.id} has no worktree`);

  /** The prompt of this step for the current order and session, or the reason it could not be made. */
  const build = (full: boolean): { ok: true; prompt: string } | { ok: false; detail: string } => {
    // What was set aside for the user in earlier rounds: every prompt of a story that has proposals names it.
    const aside: AsideFact[] = (story.proposals ?? []).map((p) => ({ paths: p.paths, patch: patchText(join(store.dir, p.file)) }));
    if (isImplement && !full) return { ok: true, prompt: implementPrompt(order, { ...story, aside }, { harness, schema, full: false }) };
    const since = isImplement || !previous.length ? null : lastReview(story, step as ReviewerName)?.commit ?? null;
    const gathered = gatherFacts({ worktree, story, base: run.integrationBranch, rules: isImplement ? "build" : "review", diff: !isImplement, since, fromSiblings: siblingFindings(run, story, earlierFindings(store.root, run.run, story)) });
    if (!gathered.ok) return { ok: false, detail: gathered.detail };
    return {
      ok: true,
      prompt: isImplement
        ? implementPrompt(order, { ...gathered.facts, aside }, { harness, schema, full: true })
        : reviewPrompt(step as ReviewerName, { ...gathered.facts, aside }, { harness, schema, previous }),
    };
  };

  const rebuildFailed = async (detail: string): Promise<StepResult> => {
    await settle();
    return drain.aborted ? stop("interrupted", "the run was interrupted") : failed("step-failed", detail);
  };

  const first = build(isImplement ? isFullPrompt(order, session !== null) : true);
  await settle();
  // Nothing has started yet – and a prompt that could not be made may be Ctrl+C's doing, not the story's.
  if (drain.aborted || signal.aborted) return stop("interrupted", "the run was interrupted");
  if (!first.ok) return failed("step-failed", first.detail);
  let prompt = first.prompt;
  firstPrompt = prompt;

  if (!isImplement) {
    const head = git(worktree, ["rev-parse", "HEAD"]);
    if (!head.ok) return failed("step-failed", `git rev-parse HEAD: ${why(head)}`);
    headBefore = head.stdout.trim();
  }
  store.log({ type: "step-start", story: story.id, step, n, round, session });
  store.writeStep({
    story: story.id,
    record: { step, n, round, harness, session, model: model?.model ?? null, startedAt: startedAt.toISOString(), ms: 0, usage: null, result: "running" },
    prompt,
    raw: [],
    errors: [],
  });

  /** After a review: HEAD must not have moved, and what the reviewer left in the tree is put aside. */
  const afterReview = (): { committed: boolean } => {
    if (isImplement || !worktree) return { committed: false };
    const head = git(worktree, ["rev-parse", "HEAD"]);
    const committed = head.ok && headBefore !== null && head.stdout.trim() !== headBefore;
    const left = stashLeftovers(worktree, run.run, story.id, step);
    if (left) notes.push(left);
    return { committed };
  };

  /**
   * Waits for the reset of a usage limit, against the clock and in slices: one long timer runs wrong after the machine
   * slept. A clock that is set back ends it too, once the slices add up to the whole wait.
   */
  const waitForReset = async (until: number, ms: number): Promise<void> => {
    const stopped = AbortSignal.any([signal, drain]);
    const from = now().getTime();
    let slept = 0;
    while (!stopped.aborted && slept < ms) {
      const rest = until - now().getTime();
      if (rest <= 0) break;
      const slice = Math.min(MINUTE, rest, ms - slept);
      await sleep(slice, stopped);
      slept += slice;
    }
    usageWaitedMs += Math.max(slept, now().getTime() - from);
  };

  for (;;) {
    if (signal.aborted) {
      afterReview();
      return stop("interrupted", "the run was interrupted");
    }
    const remaining = limits.budgetUsd === null ? null : Math.max(0, limits.budgetUsd - spentUsd(run) - (usage.costUsd ?? 0));
    const request: StepRequest = {
      step, story: story.id, cwd: worktree, agent: isImplement ? "story-builder" : step, prompt, schema, model, session, env,
      timeoutMs: limits.stepTimeoutMinutes * MINUTE, budgetUsd: remaining, signal,
    };
    let reply: StepReply;
    try {
      reply = await adapter.run(request);
    } catch (error) {
      reply = { ok: false, session, failure: "crash", detail: `the adapter threw: ${error instanceof Error ? error.message : String(error)}`, retryAfterMs: null, usage: NO_USAGE };
    }
    usage = addUsage(usage, withCost(reply.usage, model, harness, deps.prices ?? {}));
    const attempt: Attempt = { prompt: attempts.length ? prompt : "", reply, errors: [] };
    attempts.push(attempt);

    if (!reply.ok) {
      const failure: FailureKind = reply.failure;
      attempt.errors = [`${failure}: ${reply.detail}`];
      if (failure === "auth") {
        afterReview();
        return stop("harness-unavailable", `the harness refused the login: ${reply.detail}`);
      }
      if (failure === "budget") {
        afterReview();
        return stop("budget", reply.detail);
      }
      if (failure === "aborted") {
        afterReview();
        return stop("interrupted", reply.detail);
      }
      if (failure === "rate-limit" || failure === "unavailable") {
        const what = failure === "rate-limit" ? "rate limit" : "the model provider is unavailable";
        if (drain.aborted) {
          afterReview();
          return stop("interrupted", `the run was interrupted: ${what}`);
        }
        const left = limits.rateLimitWaitMinutes * MINUTE - waitedMs;
        // A `Retry-After: 0` is no hint: taken at its word, the waits would never add up to the limit.
        const hint = reply.retryAfterMs !== null && reply.retryAfterMs > 0 ? reply.retryAfterMs : null;
        if (failure === "rate-limit" && hint !== null && hint > left) {
          const ms = hint;
          const until = now().getTime() + ms;
          const at = localTime(new Date(until));
          const max = limits.usageLimitWaitMinutes;
          const refused = max === 0 ? "limits.usageLimitWaitMinutes is 0"
            : ms > max * MINUTE ? `that is longer than limits.usageLimitWaitMinutes (${max}) allows`
            : afterUsageWait ? "it is back right after the wait for it"
            : null;
          if (refused) {
            afterReview();
            return stop("harness-unavailable", `usage limit until ${at}: ${refused} – go on after that with \`kataster staffellauf resume\` (${reply.detail})`);
          }
          // One reset time for the whole run (T16): another story that waits for it already goes first, and a later reset moves
          // it. The line goes to the terminal once per time, not once per story.
          const gate = deps.usageGate;
          const waiting = gate && gate.until !== null && gate.until > now().getTime() ? gate.until : null;
          const target = Math.max(until, waiting ?? 0);
          if (gate) gate.until = target;
          store.log({ type: "usage-limit", story: story.id, step, until: new Date(target).toISOString() });
          if (waiting === null || localTime(new Date(target)) !== localTime(new Date(waiting))) {
            deps.say?.(`${story.id}: usage limit reached – waiting until ${localTime(new Date(target))}`);
          }
          await waitForReset(target, Math.max(ms, target - now().getTime()));
          afterUsageWait = true;
        } else {
          const wait = hint ?? backoffMs(backoffs);
          if (left <= 0 || (hint !== null && hint > left)) {
            afterReview();
            return stop("harness-unavailable", `${what}: waited ${Math.round(waitedMs / MINUTE)} min of ${limits.rateLimitWaitMinutes}, and the harness still says ${failure === "rate-limit" ? "wait" : reply.detail}${hint !== null ? `${failure === "rate-limit" ? "" : " – wait"} ${Math.ceil(hint / MINUTE)} min` : ""}`);
          }
          const ms = Math.min(wait, left);
          if (hint === null) backoffs += 1;
          waitedMs += ms;
          store.log({ type: failure, story: story.id, step, waitMs: ms, waitedMs, detail: reply.detail });
          deps.say?.(`${story.id}: ${what} – waiting ${Math.ceil(ms / MINUTE)} min (${reply.detail})`);
          await sleep(ms, AbortSignal.any([signal, drain]));
        }
        if (signal.aborted || drain.aborted) {
          afterReview();
          return stop("interrupted", `the run was interrupted while waiting: ${what}`);
        }
        if (failure === "unavailable") {
          if (reply.session !== null) {
            session = reply.session;
            prompt = continuePrompt();
            // Should that session be gone, a new one has to know that there is work in the tree.
            if (isImplement && order.kind === "build") order = { kind: "resume" };
          }
          continue;
        }
        // After a rate limit, a call that reached a session may have left half its work: a new session with the full
        // prompt, as after `resume`. Without one the same prompt goes out again.
        if (reply.session === null) continue;
        afterReview();
        session = null;
        if (isImplement && order.kind === "build") order = { kind: "resume" };
        const again = build(true);
        if (!again.ok) return await rebuildFailed(again.detail);
        prompt = again.prompt;
        continue;
      }
      if (failure === "session-not-found" && session !== null) {
        session = null;
        const again = build(true);
        if (!again.ok) return await rebuildFailed(again.detail);
        prompt = again.prompt;
        continue;
      }
      // timeout, crash – and a session that is not found although none was named
      crashes += 1;
      afterReview();
      if (crashes >= 2) return failed("step-failed", `${failure}: ${reply.detail}`);
      session = null;
      // Only `build` becomes `resume`. Every other order keeps its detail (the red checks, the findings, the conflicting
      // files, the answers) in the new session with the full prompt, or the builder would not know what was asked.
      if (isImplement && order.kind === "build") order = { kind: "resume" };
      const again = build(true);
      if (!again.ok) return await rebuildFailed(again.detail);
      prompt = again.prompt;
      continue;
    }

    session = reply.session;
    afterUsageWait = false;
    for (const d of reply.denials) denials.add(d);
    const checked = checkOutput(step, reply.output, isImplement ? { order, story: story.id } : { story: story.id, previousIds: previous.map((p) => p.finding.id) });
    attempt.errors = checked.errors;
    if (checked.errors.length) {
      invalid += 1;
      if (invalid > 1) {
        afterReview();
        return failed("invalid-output", checked.errors.join("; "));
      }
      store.log({ type: "invalid-output", story: story.id, step, errors: checked.errors });
      prompt = retryPrompt(checked.errors);
      continue;
    }

    const { committed } = afterReview();
    if (committed) {
      notes.push(`${step} committed to the story branch`);
      return failed("step-failed", "reviewer committed");
    }
    if (isImplement) return finish((checked.output as ImplementOutput).result, { kind: "implemented", output: checked.output, session: reply.session });
    return finish((checked.output as ReviewOutput).verdict, { kind: "reviewed", agent: step as ReviewerName, output: checked.output, session: reply.session, commit: headBefore ?? "" });
  }
}

function lastSession(attempts: Attempt[]): string | null {
  for (let i = attempts.length - 1; i >= 0; i -= 1) {
    const reply = attempts[i].reply;
    if (reply?.session) return reply.session;
  }
  return null;
}
