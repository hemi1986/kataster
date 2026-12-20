/**
 * The orchestrator's files under `.claude/state/orchestrator/` – the only module that writes there (plan 3, E1):
 *
 *   driver.json                         who drives (PID, host)
 *   children.json                       the detached processes of the driver that may still run (pid and start time)
 *   <run>/run.json                      the state (`RunState`), changed only through `update`
 *   <run>/questions.json                what the run asks the user (`QuestionStore`), changed only through `updateQuestions`
 *   <run>/log.jsonl                     every event with its time, append only
 *   <run>/steps/<st-nnn>-<nn>-<step>.json   prompt, raw output, checked result of one step
 *   <run>/gates/<st-nnn>-<nn>.log       the full output of one gate run (the path; `gates.ts` writes into it)
 *   <run>/summary.md, final-verify.log, pr-body.md   what the finish leaves (`path`, `writeText`)
 *
 * `update` reads, applies, validates and writes under the lock, so two processes never lose each other's change. A
 * file that cannot be read or does not pass `runStateErrors` is an error and is never overwritten.
 *
 * The root is a parameter: the store works on any checkout (E9), not on the one this file sits in.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isLane } from "../lib/lane.ts";
import { type LockOptions, withStateLock, writeJson } from "../lib/state-file.ts";
import { DEFAULT_ORCHESTRATOR_CONFIG, limitsErrors, MAX_PARALLEL } from "./config.ts";
import type { BlockKind, HarnessName, QuestionStore, RunState, SiblingFinding, StepRecord, StopReason } from "./types.ts";
import { PHASES, REVIEWERS } from "./types.ts";

export class StoreError extends Error {}

export const STATE_DIR = ".claude/state/orchestrator";

// --------------------------------------------------------------------------
// Checking a state
// --------------------------------------------------------------------------
// Records, so that a new member of the union is a type error here until the list knows it.
const STOP_REASONS: Record<StopReason, true> = {
  "nothing-left": true, "max-stories": true, "max-failures": true, budget: true, "foundation-gate": true,
  "integration-red": true, "harness-unavailable": true, interrupted: true, "finish-failed": true,
};
const BLOCK_KINDS: Record<BlockKind, true> = {
  question: true, spec: true, "review-block": true, "still-open": true, "fix-rounds": true,
  "invalid-output": true, "step-failed": true, setup: true,
};
const HARNESS_NAMES: Record<HarnessName, true> = { opencode: true, claude: true };
const STEP_KINDS = new Set(["implement", "code-reviewer", "acceptance-tester", "gates", "merge"]);
const VERDICTS = new Set(["pass", "fix", "block"]);
const SEVERITIES = new Set(["blocker", "major", "minor"]);
const MERGE_BLOCKERS = new Set(["security", "privacy", "authorization", "injection", "server-error", "rule-bypass"]);

type Obj = Record<string, unknown>;
const obj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const text = (v: unknown): v is string => typeof v === "string";
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const strOrNull = (v: unknown): boolean => v === null || str(v);
const list = (v: unknown, each: (item: unknown) => boolean): boolean => Array.isArray(v) && v.every(each);
const member = (set: Set<string> | Record<string, unknown>, v: unknown): boolean =>
  typeof v === "string" && (set instanceof Set ? set.has(v) : Object.hasOwn(set, v));

const questionOk = (q: unknown): boolean =>
  obj(q) && str(q.question) && ["domain", "product", "technical"].includes(q.kind as string) && str(q.evidence) && str(q.recommended)
  && list(q.options, (o) => obj(o) && str(o.key) && str(o.answer) && str(o.consequence));

const findingOk = (f: unknown): boolean =>
  obj(f) && str(f.id) && member(new Set(REVIEWERS), f.agent) && typeof f.stillOpen === "boolean" && member(SEVERITIES, f.severity)
  && typeof f.fixNow === "boolean" && (f.mergeBlocker === null || member(MERGE_BLOCKERS, f.mergeBlocker))
  && text(f.area) && text(f.file) && (f.line === null || count(f.line)) && text(f.finding) && text(f.source) && text(f.suggestion);

const reviewOk = (r: unknown): boolean =>
  obj(r) && member(new Set(REVIEWERS), r.agent) && count(r.round) && str(r.at) && str(r.commit) && member(VERDICTS, r.verdict)
  && list(r.findings, findingOk) && list(r.questions, questionOk);

const answerOk = (a: unknown): boolean => obj(a) && str(a.id) && text(a.question) && text(a.answer);

const usageOk = (u: unknown): boolean =>
  u === null || (obj(u) && ["input", "output", "cacheRead", "cacheWrite"].every((k) => count(u[k])) && (u.costUsd === null || (typeof u.costUsd === "number" && Number.isFinite(u.costUsd))));

/** The problems of one step record (`StepRecord`), empty when it is whole. Also used before a record is written. */
export function stepRecordErrors(raw: unknown, path = "step"): string[] {
  if (!obj(raw)) return [`${path}: must be an object`];
  const errs: string[] = [];
  if (!member(STEP_KINDS, raw.step)) errs.push(`${path}.step: must be implement, code-reviewer, acceptance-tester, gates or merge`);
  if (!count(raw.n)) errs.push(`${path}.n: must be a whole number ≥ 0`);
  if (!count(raw.round)) errs.push(`${path}.round: must be a whole number ≥ 0`);
  if (raw.harness !== null && !member(HARNESS_NAMES, raw.harness)) errs.push(`${path}.harness: must be opencode, claude or null`);
  if (!strOrNull(raw.session)) errs.push(`${path}.session: must be a string or null`);
  if (!strOrNull(raw.model)) errs.push(`${path}.model: must be a string or null`);
  if (!str(raw.startedAt)) errs.push(`${path}.startedAt: is missing`);
  if (!count(raw.ms)) errs.push(`${path}.ms: must be a whole number ≥ 0`);
  if (raw.waitedMs !== undefined && !count(raw.waitedMs)) errs.push(`${path}.waitedMs: must be a whole number ≥ 0`);
  if (!usageOk(raw.usage)) errs.push(`${path}.usage: must be null or { input, output, cacheRead, cacheWrite, costUsd }`);
  if (!text(raw.result)) errs.push(`${path}.result: must be a string`);
  return errs;
}

function orderErrors(raw: unknown, path: string): string[] {
  if (!obj(raw)) return [`${path}: must be an object with a kind`];
  switch (raw.kind) {
    case "build":
    case "resume":
      return [];
    case "gates":
      return list(raw.failed, (g) => obj(g) && str(g.name) && typeof g.ok === "boolean" && text(g.summary) && text(g.excerpt)) ? [] : [`${path}.failed: must be a list of gate results`];
    case "findings":
      return list(raw.findings, findingOk) ? [] : [`${path}.findings: must be a list of findings`];
    case "conflict":
      return [
        ...(list(raw.files, str) ? [] : [`${path}.files: must be a list of paths`]),
        ...(raw.answers === undefined || list(raw.answers, answerOk) ? [] : [`${path}.answers: must be a list of { id, question, answer }`]),
      ];
    case "answers":
      return [
        ...(list(raw.answers, answerOk) ? [] : [`${path}.answers: must be a list of { id, question, answer }`]),
        ...(raw.then === undefined ? [] : orderErrors(raw.then, `${path}.then`)),
      ];
    default:
      return [`${path}.kind: must be build, resume, gates, findings, conflict or answers, is ${JSON.stringify(raw.kind)}`];
  }
}

function storyErrors(raw: unknown, key: string): string[] {
  const path = `stories.${key}`;
  if (!obj(raw)) return [`${path}: must be an object`];
  const errs: string[] = [];
  const bad = (field: string, want: string): void => void errs.push(`${path}.${field}: ${want}`);
  if (raw.id !== key) bad("id", `must equal its key ${key}, is ${JSON.stringify(raw.id)}`);
  if (!str(raw.title)) bad("title", "is missing");
  if (!str(raw.type)) bad("type", "is missing");
  if (!isLane(raw.lane)) bad("lane", "must be fast, light or full");
  if (!strOrNull(raw.laneRaised)) bad("laneRaised", "must be a string or null");
  if (!(PHASES as readonly unknown[]).includes(raw.phase)) bad("phase", `must be ${PHASES.join(", ")}`);
  if (!strOrNull(raw.branch)) bad("branch", "must be a string or null");
  if (!strOrNull(raw.worktree)) bad("worktree", "must be a string or null");
  if (!(raw.slot === null || (count(raw.slot) && raw.slot < MAX_PARALLEL))) bad("slot", `must be null or a whole number from 0 to ${MAX_PARALLEL - 1}`);
  if (!list(raw.touches, str)) bad("touches", "must be a list of paths");
  if (!list(raw.conflictKeys, str)) bad("conflictKeys", "must be a list of strings");
  errs.push(...orderErrors(raw.order, `${path}.order`));
  if (!count(raw.fixRounds)) bad("fixRounds", "must be a whole number ≥ 0");
  if (typeof raw.minorRound !== "boolean") bad("minorRound", "must be true or false");
  if (!list(raw.pendingReviewers, (r) => member(new Set(REVIEWERS), r))) bad("pendingReviewers", "must be a list of code-reviewer / acceptance-tester");
  if (!list(raw.reviews, reviewOk)) bad("reviews", "every review needs agent, round, at, commit, verdict, findings and questions");
  if (typeof raw.mergedIn !== "boolean") bad("mergedIn", "must be true or false");
  if (!strOrNull(raw.builderSession)) bad("builderSession", "must be a string or null");
  if (!list(raw.decisions, (x) => obj(x) && str(x.question) && str(x.decision) && str(x.why))) bad("decisions", "every decision needs question, decision and why");
  if (!list(raw.newTerms, (x) => obj(x) && str(x.term) && str(x.meaning))) bad("newTerms", "every term needs term and meaning");
  if (!list(raw.adrProposals, (x) => obj(x) && str(x.title) && str(x.why))) bad("adrProposals", "every proposal needs title and why");
  // Written from T09b on; a state from before has neither, which is no error. Present and misshapen is.
  if (raw.feature !== undefined && !strOrNull(raw.feature)) bad("feature", "must be a string or null");
  if (raw.interactions !== undefined && !list(raw.interactions, (x) => obj(x) && str(x.story) && str(x.effect))) bad("interactions", "every entry needs story and effect");
  if (!list(raw.notes, text)) bad("notes", "must be a list of strings");
  const blocked = raw.blocked;
  if (blocked !== null && !(obj(blocked) && member(BLOCK_KINDS, blocked.kind) && text(blocked.detail) && (PHASES as readonly unknown[]).includes(blocked.from) && str(blocked.at))) {
    bad("blocked", "must be null or { kind, detail, from, at }");
  } else if ((raw.phase === "blocked") !== (blocked !== null)) {
    bad("blocked", raw.phase === "blocked" ? "a blocked story needs its reason" : "only a blocked story has a reason");
  }
  if (!strOrNull(raw.mergeCommit)) bad("mergeCommit", "must be a string or null");
  else if ((raw.phase === "done") !== (raw.mergeCommit !== null)) bad("mergeCommit", raw.phase === "done" ? "a done story needs its merge commit" : "only a done story has a merge commit");
  // Written from T12 on; a state from before has none of them.
  if (raw.asked !== undefined && !list(raw.asked, questionOk)) bad("asked", "must be a list of questions");
  if (raw.stalled !== undefined) errs.push(...orderErrors(raw.stalled, `${path}.stalled`));
  if (raw.extraRound !== undefined && typeof raw.extraRound !== "boolean") bad("extraRound", "must be true or false");
  if (raw.answered !== undefined && !list(raw.answered, (a) => answerOk(a) && str((a as Obj).askedAt))) bad("answered", "every entry needs id, question, answer and askedAt");
  if (raw.accepted !== undefined && !list(raw.accepted, str)) bad("accepted", "must be a list of finding IDs");
  // Written since changes are set aside for the user; a state from before has none, which is no error.
  if (raw.proposals !== undefined && !list(raw.proposals, (x) => obj(x) && str(x.file) && list(x.paths, str) && str(x.at))) bad("proposals", "every entry needs file, paths and at");
  if (!Array.isArray(raw.steps)) bad("steps", "must be a list");
  else raw.steps.forEach((s, i) => errs.push(...stepRecordErrors(s, `${path}.steps[${i}]`)));
  return errs;
}

/** Everything wrong with a run state, empty when it is whole. `raw` is whatever was read from the file. */
export function runStateErrors(raw: unknown): string[] {
  if (!obj(raw)) return ["the state is not a JSON object"];
  const errs: string[] = [];
  if (raw.version !== 1) errs.push(`version must be 1, is ${JSON.stringify(raw.version)}`);
  for (const key of ["run", "integrationBranch", "integrationWorktree", "base", "baseCommit", "startedAt"]) {
    if (!str(raw[key])) errs.push(`${key} is missing`);
  }
  // Written since `--base`; a state from before has none, which is no error.
  if (raw.baseBranch !== undefined && !str(raw.baseBranch)) errs.push("baseBranch must be the name of a branch");
  if (!member(HARNESS_NAMES, raw.harness)) errs.push(`harness must be opencode or claude, is ${JSON.stringify(raw.harness)}`);
  if (!(Number.isInteger(raw.parallel) && (raw.parallel as number) >= 1 && (raw.parallel as number) <= MAX_PARALLEL)) errs.push(`parallel must be a whole number from 1 to ${MAX_PARALLEL}`);
  errs.push(...limitsErrors(raw.limits, "limits"));
  if (!["running", "stopped", "finished"].includes(raw.status as string)) errs.push(`status must be running, stopped or finished, is ${JSON.stringify(raw.status)}`);
  if (!(raw.only === null || list(raw.only, str))) errs.push("only must be null or a list of story IDs");
  if (!count(raw.consecutiveBlocked)) errs.push("consecutiveBlocked must be a whole number ≥ 0");
  const stop = raw.stop;
  if (stop !== null && !(obj(stop) && str(stop.at) && member(STOP_REASONS, stop.reason) && text(stop.detail))) errs.push("stop must be null or { at, reason, detail }");
  if (!strOrNull(raw.pr)) errs.push("pr must be a string or null");
  // Written from T11 on; a state from before has none, which is no error. Present and misshapen is.
  if (raw.finish !== undefined && !(obj(raw.finish) && typeof raw.finish.push === "boolean" && typeof raw.finish.pullRequest === "boolean")) {
    errs.push("finish must be { push, pullRequest } (both true or false)");
  }
  if (!obj(raw.stories)) errs.push("stories must be an object (story ID → story)");
  else for (const [key, story] of Object.entries(raw.stories)) errs.push(...storyErrors(story, key));
  return errs;
}

/** A state written before a limit existed gets its default when it is read; anything else is left to the check. */
function withLimitDefaults(raw: unknown): unknown {
  if (!obj(raw) || !obj(raw.limits) || raw.limits.usageLimitWaitMinutes !== undefined) return raw;
  return { ...raw, limits: { ...raw.limits, usageLimitWaitMinutes: DEFAULT_ORCHESTRATOR_CONFIG.limits.usageLimitWaitMinutes } };
}

const EFFECTS = new Set(["round", "accept", "replan"]);

const storeQuestionOk = (q: unknown): boolean =>
  obj(q) && str(q.id) && str(q.story) && member(new Set(["builder", "orchestrator", ...REVIEWERS]), q.source) && typeof q.blocking === "boolean"
  && ["domain", "product", "technical"].includes(q.kind as string) && str(q.question) && text(q.evidence) && str(q.recommended)
  && list(q.options, (o) => obj(o) && str(o.key) && str(o.answer) && str(o.consequence) && (o.effect === undefined || member(EFFECTS, o.effect)))
  && strOrNull(q.answer) && str(q.askedAt) && strOrNull(q.appliedAt)
  && (q.earlier === undefined || list(q.earlier, str)) && (q.continuedIn === undefined || str(q.continuedIn));

/** Everything wrong with a question store (`<run>/questions.json`), empty when it is whole. */
export function questionStoreErrors(raw: unknown): string[] {
  if (!obj(raw)) return ["the question store is not a JSON object"];
  const errs: string[] = [];
  if (raw.version !== 1) errs.push(`version must be 1, is ${JSON.stringify(raw.version)}`);
  if (!str(raw.run)) errs.push("run is missing");
  if (!Array.isArray(raw.questions)) return [...errs, "questions must be a list"];
  raw.questions.forEach((q, i) => {
    if (!storeQuestionOk(q)) errs.push(`questions[${i}] is not a whole question`);
  });
  const ids = raw.questions.map((q) => (obj(q) ? q.id : undefined));
  if (new Set(ids).size !== ids.length) errs.push("two questions have the same ID");
  return errs;
}

// --------------------------------------------------------------------------
// The store
// --------------------------------------------------------------------------
/** What `writeStep` keeps of a step: the record for the metrics and the three things the plan names. */
export interface StepFile {
  story: string;
  record: StepRecord;
  prompt: string;
  /** The harness's answer as it came, before any check. */
  raw: unknown;
  /** The output after the schema and semantic checks; undefined when it did not pass. */
  output?: unknown;
  /** What the checks found; empty when the output passed. */
  errors: string[];
}

export interface Store {
  /** The checkout the run belongs to. */
  readonly root: string;
  readonly dir: string;
  readonly file: string;
  /** The state, or null when the run has none yet. A file that is broken is an error. */
  read(): RunState | null;
  /** Writes the first state of a run; an existing state is an error. */
  create(state: RunState): RunState;
  /** Reads the state, applies `change`, validates the result and writes it, all under the lock. Returns the result. */
  update(change: (state: RunState) => RunState): RunState;
  /** The questions of the run (`questions.json`), or null when there are none yet. A file that is broken is an error. */
  readQuestions(): QuestionStore | null;
  /** Like `update`, for the question store: under the lock of the state, validated, temp and rename. */
  updateQuestions(change: (store: QuestionStore) => QuestionStore): QuestionStore;
  /** Appends one line to `log.jsonl`: `{ at, ...event }`. */
  log(event: { type: string } & Record<string, unknown>): void;
  /** Writes `steps/<st-nnn>-<nn>-<step>.json` and returns its path. */
  writeStep(step: StepFile): string;
  /** The path of the gate log of one run of the gates; its directory exists. */
  gateLog(story: string, n: number): string;
  /** The path of the patch of what a gate step set aside (`proposals/st-nnn-<nn>.patch`); its directory exists. */
  proposalFile(story: string, n: number): string;
  /** The path of a file next to `run.json` (`final-verify.log`); the directory exists. The name is a plain file name. */
  path(name: string): string;
  /** Writes a text file next to `run.json` – temp and rename, so a reader never sees half of it – and returns its path. */
  writeText(name: string, text: string): string;
}

export interface StoreOptions {
  now?: () => Date;
  lock?: LockOptions;
}

/** A name that becomes part of a path: no separator, no leading dot. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const safe = (what: string, value: string): string => {
  if (!SAFE_NAME.test(value)) throw new StoreError(`${what} ${JSON.stringify(value)} cannot be a file name`);
  return value;
};

export const stateDir = (root: string): string => join(root, STATE_DIR);

/** Every run of the checkout whose state can be read, the newest (by start time) first. */
export function listRuns(root: string): RunState[] {
  const dir = stateDir(root);
  if (!existsSync(dir)) return [];
  const runs: RunState[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    try {
      const raw = withLimitDefaults(JSON.parse(readFileSync(join(dir, entry.name, "run.json"), "utf8")));
      if (!runStateErrors(raw).length) runs.push(raw as RunState);
    } catch {
      continue;
    }
  }
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/**
 * What the builders and reviewers of **earlier** runs in this checkout found about `story`: from the stories of the same
 * feature in every run but `run`, the oldest run first, the same `from` and `effect` once. A story without a feature has
 * none. A run whose state cannot be read is left out, as in `listRuns`.
 */
export function earlierFindings(root: string, run: string, story: { id: string; feature?: string | null }): SiblingFinding[] {
  const feature = story.feature ?? null;
  if (feature === null) return [];
  const found = new Map<string, SiblingFinding>();
  for (const other of listRuns(root).reverse()) {
    if (other.run === run) continue;
    for (const from of Object.values(other.stories)) {
      if (from.id === story.id || (from.feature ?? null) !== feature) continue;
      for (const i of from.interactions ?? []) {
        const key = JSON.stringify([from.id, i.effect]);
        if (i.story === story.id && !found.has(key)) found.set(key, { from: from.id, story: i.story, effect: i.effect });
      }
    }
  }
  return [...found.values()];
}

export function openStore(root: string, run: string, options: StoreOptions = {}): Store {
  const dir = join(stateDir(root), safe("run", run));
  const file = join(dir, "run.json");
  const now = options.now ?? (() => new Date());
  const lock: LockOptions = { owner: "kataster staffellauf", ...options.lock };

  const readFile = (): RunState | null => {
    if (!existsSync(file)) return null;
    let raw: unknown;
    try {
      raw = withLimitDefaults(JSON.parse(readFileSync(file, "utf8")));
    } catch (err) {
      throw new StoreError(`${file} cannot be read: ${(err as Error).message}. It is left as it is – fix or remove it by hand.`);
    }
    const errors = runStateErrors(raw);
    if (errors.length) throw new StoreError(`${file} is invalid and is left as it is:\n  - ${errors.join("\n  - ")}`);
    return raw as RunState;
  };
  const writeChecked = (state: RunState): RunState => {
    // Through JSON, so the check sees exactly what the file will hold (an `undefined` field is gone there).
    const plain: unknown = JSON.parse(JSON.stringify(state));
    const errors = runStateErrors(plain);
    if (errors.length) throw new StoreError(`refusing to write an invalid run state:\n  - ${errors.join("\n  - ")}`);
    writeJson(file, plain);
    return plain as RunState;
  };

  const questionsFile = join(dir, "questions.json");
  const readQuestionsFile = (): QuestionStore | null => {
    if (!existsSync(questionsFile)) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(questionsFile, "utf8"));
    } catch (err) {
      throw new StoreError(`${questionsFile} cannot be read: ${(err as Error).message}. It is left as it is – fix or remove it by hand.`);
    }
    const errors = questionStoreErrors(raw);
    if (errors.length) throw new StoreError(`${questionsFile} is invalid and is left as it is:\n  - ${errors.join("\n  - ")}`);
    return raw as QuestionStore;
  };

  return {
    root,
    dir,
    file,
    read: readFile,
    readQuestions: readQuestionsFile,
    updateQuestions(change) {
      // The lock of `run.json`: one writer of the run's directory at a time.
      return withStateLock(file, () => {
        const next: unknown = JSON.parse(JSON.stringify(change(structuredClone(readQuestionsFile() ?? { version: 1, run, questions: [] }))));
        const errors = questionStoreErrors(next);
        if (errors.length) throw new StoreError(`refusing to write an invalid question store:\n  - ${errors.join("\n  - ")}`);
        writeJson(questionsFile, next);
        return next as QuestionStore;
      }, lock);
    },
    create(state) {
      return withStateLock(file, () => {
        if (existsSync(file)) throw new StoreError(`${file} exists already`);
        if (state.run !== run) throw new StoreError(`the state is for run ${state.run}, this store is for ${run}`);
        return writeChecked(state);
      }, lock);
    },
    update(change) {
      return withStateLock(file, () => {
        const current = readFile();
        if (!current) throw new StoreError(`${file} does not exist – the run has no state yet`);
        const next = change(structuredClone(current));
        if (next.run !== current.run) throw new StoreError(`an update must not change the run (${current.run} → ${next.run})`);
        return writeChecked(next);
      }, lock);
    },
    log(event) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ at: now().toISOString(), ...event })}\n`, "utf8");
    },
    writeStep(step) {
      const errors = stepRecordErrors(step.record);
      if (errors.length) throw new StoreError(`refusing to write an invalid step record:\n  - ${errors.join("\n  - ")}`);
      const name = `${safe("story", step.story).toLowerCase()}-${String(step.record.n).padStart(2, "0")}-${step.record.step}.json`;
      const path = join(dir, "steps", name);
      writeJson(path, step);
      return path;
    },
    gateLog(story, n) {
      const name = `${safe("story", story).toLowerCase()}-${String(n).padStart(2, "0")}.log`;
      mkdirSync(join(dir, "gates"), { recursive: true });
      return join(dir, "gates", name);
    },
    proposalFile(story, n) {
      mkdirSync(join(dir, "proposals"), { recursive: true });
      return join(dir, "proposals", `${safe("story", story).toLowerCase()}-${String(n).padStart(2, "0")}.patch`);
    },
    path(name) {
      mkdirSync(dir, { recursive: true });
      return join(dir, safe("file", name));
    },
    writeText(name, text) {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, safe("file", name));
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, text, "utf8");
      renameSync(temp, path);
      return path;
    },
  };
}

// --------------------------------------------------------------------------
// The driver
// --------------------------------------------------------------------------
export interface DriverClaim {
  pid: number;
  host: string;
  at: string;
}

const driverFile = (root: string): string => join(stateDir(root), "driver.json");

/** The driver that is at work, or null; a file that does not parse counts as none. */
export function readDriver(root: string): DriverClaim | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(driverFile(root), "utf8"));
    return obj(raw) && Number.isInteger(raw.pid) && str(raw.host) && str(raw.at) ? (raw as unknown as DriverClaim) : null;
  } catch {
    return null;
  }
}

/**
 * Does the process live? Another host's driver cannot be asked: it counts as alive while a run of this checkout is
 * `running`, and as gone otherwise – a hostname that changed (WSL, a container, macOS on another network) must not
 * lock the checkout for good.
 */
export function driverAlive(root: string, claim: DriverClaim): boolean {
  if (claim.host !== hostname()) return listRuns(root).some((run) => run.status === "running");
  try {
    process.kill(claim.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The refusal of a second driver, with the file that holds the claim. */
export function driverAtWork(root: string, claim: DriverClaim): string {
  return `another driver is at work: pid ${claim.pid} on ${claim.host} since ${claim.at} – if no \`kataster staffellauf\` runs on ${claim.host}, delete ${driverFile(root)}`;
}

export interface TakenDriver {
  /** Set when the claim of a dead driver was taken over. */
  warning: string | null;
  /** Set when processes a dead driver had started were still running and have been ended. */
  orphans: string | null;
  /** Gives the claim back; only if it is still ours. */
  release(): void;
}

/**
 * Makes this process the driver: `driver.json` with PID and host. A driver that lives is an error; the claim of a
 * dead one is taken over with a warning (its run is `running` in the state and `resume` goes on from there). What a
 * driver before this one started and left behind is ended here, before anything else runs (`endChildren`) – also
 * when the claim itself is gone (a SIGKILL of the driver leaves both; the third Ctrl+C ends the groups itself before it
 * quits, and this is the net for a group that was started after that or whose kill failed).
 */
export function takeDriver(root: string, options: { now?: () => Date; lock?: LockOptions } = {}): TakenDriver {
  const file = driverFile(root);
  const now = options.now ?? (() => new Date());
  return withStateLock(file, () => {
    const old = readDriver(root);
    let warning: string | null = null;
    if (old && !(old.pid === process.pid && old.host === hostname())) {
      if (driverAlive(root, old)) throw new StoreError(driverAtWork(root, old));
      warning = `the driver of pid ${old.pid} (since ${old.at}) is gone – taking over`;
    }
    const claim: DriverClaim = { pid: process.pid, host: hostname(), at: now().toISOString() };
    writeJson(file, claim);
    const ended = endChildren(root);
    const orphans = ended ? `ended ${ended} process group${ended === 1 ? "" : "s"} an earlier driver had left running` : null;
    childrenRoot = root;
    const release = (): void => {
      if (childrenRoot === root) childrenRoot = null;
      const mine = readDriver(root);
      // By pid and time, not by host: the hostname may have changed while this process ran.
      if (mine?.pid === claim.pid && mine.at === claim.at) rmSync(file, { force: true });
      process.off("exit", release);
    };
    process.on("exit", release);
    return { warning, orphans, release };
  }, { owner: "kataster staffellauf", ...options.lock });
}

// --------------------------------------------------------------------------
// The driver's children
// --------------------------------------------------------------------------
/**
 * The harness processes and the gate commands are started detached, in process groups of their own: after a SIGKILL of
 * the driver they go on, and a `resume` would start a second builder beside the first. So each of them is written down
 * while it runs, and the next driver ends what is left.
 */
export interface ChildRecord {
  /** The leader of the group. */
  pid: number;
  /** `processStart` of the leader – a pid that has been given out again has another one. Null: it could not be told. */
  start: string | null;
}

const childrenFile = (root: string): string => join(stateDir(root), "children.json");

/** The checkout this process drives; set while it holds the claim. Outside it nothing is recorded. */
let childrenRoot: string | null = null;

/** The ID of this boot, or null where it cannot be read. */
function bootId(): string | null {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    return null;
  }
}

/**
 * When the process started; null when there is no such process or it cannot be told. On Linux "<boot_id> <starttime>",
 * the clock ticks from boot to start as `/proc` has them: `ps -o lstart=` adds them to the boot time, which moves with
 * every correction of the clock (measured under WSL2: 3 s within 6 s), and a driver's own orphan would look like a
 * stranger. Elsewhere, and without a boot ID, the date `ps` prints.
 */
export function processStart(pid: number): string | null {
  const boot = process.platform === "linux" ? bootId() : null;
  if (boot !== null) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // Field 2, the name, is in parentheses and may hold blanks and parentheses: count from behind the last one.
      const ticks = stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ")[19];
      return ticks ? `${boot} ${ticks}` : null;
    } catch {
      return null;
    }
  }
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  return !r.error && r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** The records of a file; what does not look like one is dropped. A pid of 1 or less would mean "every process". */
export function readChildren(root: string): ChildRecord[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(childrenFile(root), "utf8"));
    return Array.isArray(raw)
      ? raw.filter((c): c is ChildRecord => obj(c) && Number.isInteger(c.pid) && (c.pid as number) > 1 && (c.start === null || str(c.start)))
      : [];
  } catch {
    return [];
  }
}

function changeChildren(root: string, change: (list: ChildRecord[]) => ChildRecord[]): void {
  const file = childrenFile(root);
  try {
    withStateLock(file, () => writeJson(file, change(readChildren(root))), { owner: "kataster staffellauf" });
  } catch (error) {
    // Losing a record must not end a step; it only means an orphan would not be found.
    process.stderr.write(`warning: ${file} could not be written: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * Records a detached child that just started; returns what takes it out again once its group is gone. Nothing happens
 * on Windows (there are no process groups) or in a process that does not hold the driver's claim.
 */
export function trackChild(pid: number | undefined): () => void {
  const root = childrenRoot;
  if (root === null || pid === undefined || process.platform === "win32") return () => {};
  const record: ChildRecord = { pid, start: processStart(pid) };
  changeChildren(root, (list) => [...list.filter((c) => c.pid !== pid), record]);
  return () => changeChildren(root, (list) => list.filter((c) => c.pid !== pid));
}

/**
 * Ends what is recorded: SIGKILL to each process group, also when its leader is gone already (the group keeps its ID as
 * long as a member lives). A leader that runs with another start time is a stranger – the pid was given out again – and
 * is left alone, and so is one whose start time cannot be compared. Returns how many groups were there to be ended.
 */
export function endChildren(root: string): number {
  if (process.platform === "win32") return 0;
  const recorded = readChildren(root);
  if (!recorded.length) return 0;
  let ended = 0;
  for (const { pid, start } of recorded) {
    const running = processStart(pid);
    if (running !== null && running !== start) continue;
    try {
      process.kill(-pid, "SIGKILL");
      ended += 1;
    } catch {
      // the group is gone already
    }
  }
  changeChildren(root, () => []);
  return ended;
}
