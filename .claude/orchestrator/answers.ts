/**
 * `kataster run answers` (plan T12): reads what the user typed into the questions document of a run and applies it.
 *
 *   1. read       each open question: applied, open, `talk` or an error; a blocked story goes on only when every
 *                 question that blocks it is answered
 *   2. where      the run's integration branch is still open: the same run goes on · it is merged (or gone): a new run of
 *                 the continued stories, each started afresh from the new base
 *   3. apply      the answers into the state (`answered`, `accepted`, `replanned`), the ones no merge will carry into
 *                 `OPEN_QUESTIONS.md` on the integration branch, `appliedAt` into the store
 *
 * A story that goes on in the same run is refused while the run's cost budget is used up (`--budget-usd` raises it).
 *
 * The loop itself is `drive` (`driver.ts`), which the caller starts with what this returns. An answer is applied once:
 * the store says so, and writing a row that is there adds nothing.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { classifyAnswer } from "../lib/questions-doc.ts";
import type { OrchestratorConfig } from "./config.ts";
import { startRun } from "./driver.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import { LIMIT_BLOCKS, newStory, transition, type StoryEvent } from "./machine.ts";
import { addOpenQuestions, norm, OPEN_QUESTIONS_FILE, questionsDocPath, readTyped, row, syncQuestions, writeQuestions, type OpenQuestionRow } from "./questions.ts";
import { spentUsd } from "./step.ts";
import { listRuns, openStore, type Store } from "./store.ts";
import { openFindings } from "./decide.ts";
import { type AnsweredQuestion, type OptionEffect, REVIEWERS, type RunState, type StoreQuestion, type StoryRun, type UserAnswer } from "./types.ts";
import { defaultBranch, prepareWorktree, probeBacklog, removeWorktree } from "./worktree.ts";

type Obj = Record<string, unknown>;

/** The newest run (by start time) that still has a question to answer. */
export function runWithOpenQuestions(root: string): RunState | null {
  for (const run of listRuns(root)) {
    if (openStore(root, run.run).readQuestions()?.questions.some((q) => q.appliedAt === null)) return run;
  }
  return null;
}

export interface AnswersOptions {
  root: string;
  config: OrchestratorConfig;
  profile: Obj;
  now: () => Date;
  run: RunState;
  /** `--budget-usd`: the cost limit of the whole run that goes on. */
  budgetUsd?: number;
}

export interface Continuation {
  state: RunState;
  store: Store;
  /** Takes back what the answers marked as applied: the new run's base was red, so nothing was built on them. */
  undo?: () => void;
}

export type Answered =
  | { ok: true; lines: string[]; warnings: string[]; go: Continuation | null }
  | { ok: false; detail: string };

interface Read { question: StoreQuestion; typed: string; effect: OptionEffect | null; answer: string }

/** A blocked story the answers continue (`round`, `accept`) or send back to planning (`replan`). */
interface Decision { story: StoryRun; action: OptionEffect; reads: Read[] }

const WORKING: readonly StoryRun["phase"][] = ["implementing", "verifying", "reviewing", "merging"];

const asAnswered = (read: Read): AnsweredQuestion => ({ id: read.question.id, question: read.question.question, answer: read.answer });

const asUserAnswer = (read: Read, recorded: boolean): UserAnswer => ({
  ...asAnswered(read),
  askedAt: read.question.askedAt,
  ...(recorded ? { recorded: true } : {}),
});

const rowOf = (story: string, a: UserAnswer): OpenQuestionRow => ({ story, question: a.question, askedAt: a.askedAt, answer: a.answer });

/** Whether the run's integration branch is merged into the default branch, or gone. */
function isMerged(root: string, run: RunState, profile: Obj, warnings: string[]): { ok: true; merged: boolean } | { ok: false; detail: string } {
  const main = defaultBranch(profile);
  const remotes = git(root, ["remote"]);
  if (!remotes.ok) return { ok: false, detail: `git remote: ${why(remotes)}` };
  const origin = lines(remotes.stdout).includes("origin");
  if (origin) {
    const fetched = git(root, ["fetch", "origin", main]);
    if (!fetched.ok) warnings.push(`git fetch origin ${main} failed – whether the branch is merged is read from the last fetched state`);
  }
  const tip = git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${run.integrationBranch}^{commit}`]);
  if (!tip.ok) return { ok: true, merged: true };
  const target = origin && git(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${main}`]).ok ? `origin/${main}` : main;
  // A branch without a commit of its own is an ancestor of everything: it is not merged, it has nothing to merge.
  if (tip.stdout.trim() !== run.baseCommit && git(root, ["merge-base", "--is-ancestor", tip.stdout.trim(), target]).ok) return { ok: true, merged: true };
  // A squash or rebase merge leaves no ancestor – the pull request knows.
  if (run.pr === null) return { ok: true, merged: false };
  const viewed = spawnSync("gh", ["pr", "view", run.pr, "--json", "state"], { cwd: root, encoding: "utf8", env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  if (viewed.error || viewed.status !== 0) {
    return { ok: false, detail: `cannot tell whether ${run.pr} is merged (gh pr view): ${viewed.error?.message ?? `${viewed.stdout}${viewed.stderr}`.trim()}` };
  }
  try {
    return { ok: true, merged: (JSON.parse(viewed.stdout) as { state?: unknown }).state === "MERGED" };
  } catch {
    return { ok: false, detail: `gh pr view printed no JSON: ${viewed.stdout.slice(0, 300)}` };
  }
}

// --------------------------------------------------------------------------
// Reading
// --------------------------------------------------------------------------
interface Reading {
  lines: Map<string, string>;
  /** Said after the lines of the questions. */
  more: string[];
  /** Answered questions no story waits for: non-blocking ones and those of a `spec` block. */
  record: Read[];
  decisions: Decision[];
}

function read(state: RunState, questions: StoreQuestion[], typed: ReadonlyMap<string, string>, errors: readonly string[]): Reading {
  const out: Reading = { lines: new Map(), more: [], record: [], decisions: [] };
  const answered = new Map<string, Read>();
  const open = questions.filter((q) => q.appliedAt === null);
  const set = (q: Pick<StoreQuestion, "id">, text: string): void => void out.lines.set(q.id, text);

  for (const q of questions) if (q.appliedAt !== null) set(q, "applied (earlier)");
  for (const q of open) {
    const broken = errors.find((e) => e.startsWith(`${q.id}:`));
    if (broken) {
      set(q, `error: ${broken.slice(q.id.length + 2)}`);
      continue;
    }
    const text = typed.get(q.id) ?? "";
    const classified = classifyAnswer(text, q);
    if (!classified) set(q, "open");
    else if ("error" in classified) set(q, `error: ${classified.error}`);
    else if (classified.form === "talk") set(q, "talk – still open");
    else {
      const option = classified.option === undefined ? undefined : q.options.find((o) => o.key === classified.option);
      answered.set(q.id, {
        question: q,
        typed: text,
        // Free text on the orchestrator's own question is the order of one more round.
        effect: option?.effect ?? (q.options.some((o) => o.effect) ? "round" : null),
        answer: option ? option.answer : classified.text,
      });
    }
  }

  for (const story of Object.values(state.stories)) {
    const blocking = open.filter((q) => q.story === story.id && q.blocking);
    const resumable = story.phase === "blocked" && (story.blocked!.kind === "question" || LIMIT_BLOCKS.includes(story.blocked!.kind));
    if (!resumable || !blocking.length) continue;
    const reads = blocking.map((q) => answered.get(q.id));
    if (reads.some((r) => r === undefined)) {
      const missing = blocking.filter((q) => !answered.has(q.id)).map((q) => q.id).join(", ");
      for (const r of reads) if (r) set(r.question, `answered – ${story.id} waits for ${missing}`);
      continue;
    }
    const all = reads as Read[];
    const action: OptionEffect = all.some((r) => r.effect === "replan") ? "replan" : all.some((r) => r.effect === "accept") ? "accept" : "round";
    out.decisions.push({ story, action, reads: all });
  }

  for (const [id, r] of answered) {
    const story = state.stories[r.question.story];
    const resumable = story?.phase === "blocked" && (story.blocked!.kind === "question" || LIMIT_BLOCKS.includes(story.blocked!.kind));
    if (!r.question.blocking || !resumable) out.record.push(r);
    else if (!out.lines.has(id)) set(r.question, "answered");
  }
  return out;
}

// --------------------------------------------------------------------------
// Applying
// --------------------------------------------------------------------------
/** What the story's own notes say about a finding the user took over. */
const acceptedNotes = (story: StoryRun): string[] =>
  openFindings(story).map((f) => `accepted by the user: ${f.id} ${f.file}${f.line === null ? "" : `:${f.line}`}: ${f.finding}`);

/**
 * What the story was told before and no merge has written yet, then the new answers: the builder gets every decision.
 * One per question text – not per ID, which a new run counts anew.
 */
const everyAnswer = (story: StoryRun, reads: readonly Read[]): AnsweredQuestion[] => {
  const byQuestion = new Map((story.answered ?? []).filter((a) => !a.recorded).map(({ id, question, answer }) => [norm(question), { id, question, answer }]));
  for (const r of reads) byQuestion.set(norm(r.question.question), asAnswered(r));
  return [...byQuestion.values()];
};

/** The event a decision is to the story. */
function eventOf(decision: Decision): StoryEvent {
  switch (decision.action) {
    case "replan":
      return { type: "replanned", detail: `sent back to planning by the answer to ${decision.reads.map((r) => r.question.id).join(", ")}` };
    case "accept":
      return { type: "accepted" };
    case "round":
      return { type: "answered", answers: everyAnswer(decision.story, decision.reads), fresh: false };
  }
}

/** Rows written into `OPEN_QUESTIONS.md` of the integration worktree, one commit per story. */
function record(worktree: string, rows: Map<string, OpenQuestionRow[]>): { ok: true } | { ok: false; detail: string } {
  for (const [story, list] of rows) {
    try {
      if (!addOpenQuestions(worktree, list)) continue;
    } catch (error) {
      return { ok: false, detail: `writing ${OPEN_QUESTIONS_FILE}: ${error instanceof Error ? error.message : String(error)}` };
    }
    const added = git(worktree, ["add", "--", OPEN_QUESTIONS_FILE]);
    const committed = added.ok ? git(worktree, ["commit", "-q", "-m", `${story}: answered questions`, "--", OPEN_QUESTIONS_FILE]) : added;
    if (!committed.ok) return { ok: false, detail: `git commit '${story}: answered questions': ${why(committed)}` };
  }
  return { ok: true };
}

const rowsByStory = (reads: readonly Read[]): Map<string, OpenQuestionRow[]> => {
  const out = new Map<string, OpenQuestionRow[]>();
  for (const r of reads) out.set(r.question.story, [...(out.get(r.question.story) ?? []), rowOf(r.question.story, asUserAnswer(r, true))]);
  return out;
};

const markApplied = (store: Store, reads: readonly Read[], at: string, continued: ReadonlyMap<string, string> = new Map()): void => {
  const byId = new Map(reads.map((r) => [r.question.id, r]));
  store.updateQuestions((s) => ({
    ...s,
    questions: s.questions.map((q) => {
      const r = byId.get(q.id);
      if (!r) return q;
      const run = continued.get(q.id);
      return { ...q, answer: r.typed, appliedAt: at, ...(run ? { continuedIn: run } : {}) };
    }),
  }));
};

interface Applying extends AnswersOptions {
  store: Store;
  reading: Reading;
  warnings: string[];
  out: (more: { go: Continuation | null }) => Answered;
}

/** The integration branch is open: the same run goes on, on the same branch and pull request. */
function sameRun(ctx: Applying): Answered {
  const { root, config, profile, run, store, reading } = ctx;
  const where = run.integrationWorktree;
  if (!existsSync(where)) {
    const added = git(root, ["worktree", "add", where, run.integrationBranch]);
    if (!added.ok) return { ok: false, detail: `git worktree add ${where}: ${why(added)}` };
    const prepared = prepareWorktree({ root, worktree: where, config, profile });
    if (!prepared.ok) return { ok: false, detail: `integration worktree: ${prepared.detail}` };
  }
  const clean = dirtyPaths(where);
  if (!clean.ok) return { ok: false, detail: clean.detail };
  if (clean.paths.length) return { ok: false, detail: `the integration worktree ${where} is not clean: ${clean.paths.slice(0, 10).join(", ")}` };

  const decisions = reading.decisions.filter((d) => {
    if (d.action === "replan" || (d.story.worktree !== null && existsSync(d.story.worktree))) return true;
    for (const r of d.reads) reading.lines.set(r.question.id, `error: the worktree of ${d.story.id} (${d.story.worktree}) is gone`);
    return false;
  });
  // A story sent back to planning merges nothing, so its rows are written now, like the ones nothing waits for.
  const now = [...reading.record, ...decisions.filter((d) => d.action === "replan").flatMap((d) => d.reads)];
  const applied = [...reading.record, ...decisions.flatMap((d) => d.reads)];
  if (!applied.length) return ctx.out({ go: null });
  const budget = ctx.budgetUsd ?? run.limits.budgetUsd;
  const spent = spentUsd(run);
  if (budget !== null && spent >= budget && decisions.some((d) => d.action !== "replan")) {
    return { ok: false, detail: `the cost budget of run ${run.run} is used up: $${spent.toFixed(2)} of $${budget.toFixed(2)} – nothing is applied. Give the whole run a higher limit: kataster run answers ${run.run} --budget-usd <n>` };
  }
  const written = record(where, rowsByStory(now));
  if (!written.ok) return written;

  const at = ctx.now().toISOString();
  const state = store.update((st) => {
    for (const d of decisions) {
      const before = st.stories[d.story.id];
      const notes = d.action === "accept" ? acceptedNotes(before) : [];
      const story = transition(before, eventOf(d), st.limits, at);
      story.answered = [...(story.answered ?? []), ...d.reads.map((r) => asUserAnswer(r, d.action === "replan"))];
      story.notes.push(...notes.filter((n) => !story.notes.includes(n)));
      st.stories[story.id] = story;
    }
    for (const r of reading.record) {
      const story = st.stories[r.question.story];
      if (story) story.answered = [...(story.answered ?? []), asUserAnswer(r, true)];
    }
    st.status = "running";
    st.stop = null;
    st.limits.budgetUsd = budget;
    // Only a story that goes on breaks the row of blocked ones; an answer beside it must not start further stories.
    if (decisions.some((d) => d.action !== "replan")) st.consecutiveBlocked = 0;
    return st;
  });
  for (const d of decisions) store.log({ type: "event", story: d.story.id, event: "answered", action: d.action, phase: state.stories[d.story.id].phase });
  for (const r of reading.record) store.log({ type: "event", story: r.question.story, event: "answered", question: r.question.id });
  markApplied(store, applied, at);
  for (const r of applied) reading.lines.set(r.question.id, lineFor(r, state.stories[r.question.story]));
  ctx.warnings.push(...(writeQuestions(root, store, state, ctx.now())?.warnings ?? []));
  return ctx.out({ go: { state, store } });
}

const lineFor = (r: Read, story: StoryRun | undefined): string =>
  story?.phase === "blocked" ? `applied – ${story.id} stays blocked (${story.blocked!.kind})` : "applied";

/** The integration branch is merged: a new run of the continued stories, each afresh. The old run stays as it is. */
function newRun(ctx: Applying): Answered {
  const { root, config, profile, run, store, reading } = ctx;
  const resume = reading.decisions.filter((d) => d.action !== "replan");
  // The answers no story carries: non-blocking ones, `spec` blocks, stories sent back to planning.
  const loose = [...reading.record, ...reading.decisions.filter((d) => d.action === "replan").flatMap((d) => d.reads)];
  /** No branch is left that could take them: the rows are printed instead. */
  const unrecorded = (): Answered => {
    for (const r of loose) reading.lines.set(r.question.id, `not recorded: ${run.integrationBranch} is merged and no story is continued – add it to ${OPEN_QUESTIONS_FILE} yourself`);
    if (loose.length) reading.more.push(`Rows for ${OPEN_QUESTIONS_FILE}, to paste:`, ...loose.map((r) => row(rowOf(r.question.story, asUserAnswer(r, true)))));
    return ctx.out({ go: null });
  };
  if (!resume.length) return unrecorded();
  const budgetUsd = ctx.budgetUsd ?? run.limits.budgetUsd;
  const started = startRun({
    root,
    // The harness and the delivery the first run started with hold for its stories.
    config: { ...config, harness: run.harness, finish: run.finish ?? config.finish },
    profile,
    now: ctx.now(),
    only: resume.map((d) => d.story.id),
    // The limit goes with the stories; what they used up does not – the new run counts from zero.
    overrides: budgetUsd === null ? {} : { budgetUsd },
  });
  if (!started.ok) return { ok: false, detail: started.detail };
  ctx.warnings.push(...started.warnings);
  const state = started.state;

  const probed = probeBacklog(state.integrationWorktree);
  if (!probed.ok) return { ok: false, detail: `the backlog of ${state.integrationBranch}: ${probed.detail}` };
  const continued: Decision[] = [];
  for (const d of resume) {
    const entry = probed.entries.find((e) => e.id === d.story.id);
    const old = d.story;
    const oldWorktree = old.worktree;
    // A worktree of the old run holds the branch: detached, it keeps its files and lets the branch go.
    const detached = entry && oldWorktree !== null && existsSync(oldWorktree) ? git(oldWorktree, ["switch", "-q", "--detach"]) : null;
    if (!entry || (detached && !detached.ok)) {
      const reason = entry ? `the worktree ${oldWorktree} cannot let its branch go: ${why(detached!)}` : `${d.story.id} is not ready on ${state.base}`;
      for (const r of d.reads) reading.lines.set(r.question.id, `error: ${reason}`);
      continue;
    }
    const story = newStory(entry);
    if (old.laneRaised !== null) {
      story.lane = old.lane;
      story.laneRaised = old.laneRaised;
      story.pendingReviewers = old.lane === "full" ? [...REVIEWERS] : story.pendingReviewers;
    }
    story.order = { kind: "answers", answers: everyAnswer(old, d.reads) };
    // Recorded ones too: they are decisions all the same, and every full prompt names them.
    story.answered = [
      ...(old.answered ?? []),
      ...reading.record.filter((r) => r.question.story === old.id).map((r) => asUserAnswer(r, true)),
      ...d.reads.map((r) => asUserAnswer(r, false)),
    ];
    story.notes = d.action === "accept" ? acceptedNotes(old) : [];
    state.stories[story.id] = story;
    continued.push(d);
  }
  if (!continued.length) {
    removeWorktree(root, state.integrationWorktree);
    return unrecorded();
  }
  state.only = continued.map((d) => d.story.id);

  const written = record(state.integrationWorktree, rowsByStory(loose));
  if (!written.ok) return written;

  const next = openStore(root, state.run);
  next.create(state);
  const at = ctx.now().toISOString();
  const carried = continued.flatMap((d) => d.reads);
  const applied = [...loose, ...carried];
  for (const d of continued) {
    for (const s of [store, next]) s.log({ type: "event", story: d.story.id, event: "answered", action: d.action, continuedIn: state.run });
  }
  markApplied(store, applied, at, new Map(carried.map((r) => [r.question.id, state.run])));
  for (const r of applied) reading.lines.set(r.question.id, carried.includes(r) ? `applied – ${r.question.story} continues in run ${state.run}` : "applied");
  ctx.warnings.push(...(writeQuestions(root, store, run, ctx.now())?.warnings ?? []));

  const undo = (): void => {
    const ids = new Set(applied.map((r) => r.question.id));
    store.updateQuestions((s) => ({ ...s, questions: s.questions.map((q) => (ids.has(q.id) ? { ...q, appliedAt: null, answer: null, continuedIn: undefined } : q)) }));
    writeQuestions(root, store, run, ctx.now(), new Map(applied.map((r) => [r.question.id, r.typed])));
  };
  return ctx.out({ go: { state, store: next, undo } });
}

/** Reads the document of the run, applies what is answered and says what is to be driven. */
export function applyAnswers(options: AnswersOptions): Answered {
  const { root, run, now } = options;
  const store = openStore(root, run.run);
  const working = Object.values(run.stories).filter((s) => WORKING.includes(s.phase));
  if (working.length) {
    return { ok: false, detail: `run ${run.run} is in the middle of ${working.map((s) => s.id).join(", ")} – \`kataster run resume\` comes with T13; until then the answers wait` };
  }
  const warnings: string[] = [];
  const docPath = questionsDocPath(root, run.run);
  if (!store.readQuestions()) return { ok: true, lines: [`Run ${run.run} asks nothing.`], warnings, go: null };
  if (!existsSync(docPath)) {
    warnings.push(...(writeQuestions(root, store, run, now())?.warnings ?? []));
    return { ok: true, lines: [`${docPath} was missing and is written anew – answer it, then run \`kataster run answers ${run.run}\` again.`], warnings, go: null };
  }
  const questions = store.updateQuestions((s) => syncQuestions(s, run, now().toISOString())).questions;
  const { typed, errors } = readTyped(docPath);
  const reading = read(run, questions, typed, errors);
  const unknown = [...typed.keys()].filter((id) => !questions.some((q) => q.id === id));
  for (const id of unknown) reading.lines.set(id, "error: the run does not ask this question");

  const out: Applying["out"] = ({ go }) => {
    // Nothing applied: the document is written anew, so that an open question that is missing there comes back. One that
    // cannot be read, or that answers what nobody asked, is the user's to repair.
    if (!go && !errors.length && !unknown.length) warnings.push(...(writeQuestions(root, store, run, now())?.warnings ?? []));
    const said = [...reading.lines].sort(([a], [b]) => Number(a.slice(2)) - Number(b.slice(2))).map(([id, text]) => `${id} ${questions.find((q) => q.id === id)?.story ?? "–"}: ${text}`);
    return { ok: true, lines: [...said, ...reading.more], warnings, go };
  };
  if (!reading.record.length && !reading.decisions.length) return out({ go: null });

  const merged = isMerged(root, run, options.profile, warnings);
  if (!merged.ok) return merged;
  const ctx: Applying = { ...options, store, reading, warnings, out };
  return merged.merged ? newRun(ctx) : sameRun(ctx);
}
