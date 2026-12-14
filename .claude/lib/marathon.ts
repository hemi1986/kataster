/**
 * The write side of a marathon run: the lock and the atomic write of `.claude/state/marathon.json`, the transitions
 * of a run (`marathon-state.ts` is their only caller) and the decisions an orchestrator would otherwise make from
 * memory – when the run stops, what an orphaned claim becomes, what follows a review.
 *
 * The decisions are pure: they take the state and the facts and return the next state. Reading git, the last
 * `verify.ts` run and the story metrics happens in the functions at the end of this file, so the logic is testable
 * without a repository and without an agent.
 *
 * Read side and planning: `readMarathonState()` and `planWave()` in engineering.ts.
 * Harness-neutral: Claude Code and OpenCode run the same script against the same file.
 */
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import * as d from "./discovery.ts";
import * as e from "./engineering.ts";
import { changedPaths, gitRaw, isMetricsPath } from "./git.ts";
import { type Lane, LANE_REVIEWERS } from "./lane.ts";
import { type KeptReport, type Lease, LEASE_FILE, readLease, readReport, reportFile, REPORTS_DIR } from "./lease.ts";
import { describeHit, suspectHits, taggedHits } from "./merge-blockers.ts";
import type { Entry, MetricsFile, ReviewRecord, ReviewVerdict } from "./metrics.ts";
import { cachedTokens, REVIEW_VERDICTS, totalTokens, uncachedTokens } from "./metrics.ts";
import type { WorkerFacts } from "./worker.ts";

// --------------------------------------------------------------------------
// Vocabulary
// --------------------------------------------------------------------------
export const DEFAULT_LIMITS: e.MarathonLimits = { maxStories: 6, maxFailures: 3, gateFoundation: true, budgetTokens: null, budgetUsd: null, maxBatch: e.MAX_BATCH };
/** Fix passes a story gets: the one for the first round's findings and one more for what a re-review finds new. */
export const MAX_FIX_PASSES = 2;
/** A second pass that ends without a result ends the story as well. */
export const MAX_FAILED_PASSES = 2;
/** Foundation tasks – what the foundation gate waits for. */
export const FOUNDATION_TYPE = "tech-task";
/**
 * Paths an orchestrator writes after the merge; they do not make a green verify stale. `AGENTS.md` is in it for the
 * generated repository block that `repo-map.ts` rewrites with the map.
 */
export const isBookkeepingPath = (path: string): boolean => path.startsWith("docs/") || path === "CONTEXT.md" || path === "AGENTS.md";
/**
 * Claims from before lanes carry no `lane`: their type decides, as it did – domain stories, tech tasks and spikes
 * need the acceptance tester, `chore` and `task` are fast.
 */
export const ACCEPTANCE_TYPES = new Set(["domain", "story", "tech-task", "spike"]);
/** The lane a claim is judged by (`lib/lane.ts`). */
export const claimLane = (claim: e.MarathonClaim): Lane => claim.lane ?? (ACCEPTANCE_TYPES.has(claim.type ?? "domain") ? "full" : "fast");
const ACCEPTING = new Set(["accepted", "accepted-with-remarks"]);

/** The command failed for a reason the caller can fix (exit 1). */
export class MarathonError extends Error {}
/** The run has to end: a limit, the budget, a red verify, the foundation gate or an empty plan (exit 3). */
export class MarathonStop extends Error {}

// --------------------------------------------------------------------------
// Lock and atomic write
// --------------------------------------------------------------------------
const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export interface LockOptions {
  /** How long to wait for a lock another writer holds. */
  waitMs?: number;
  /** A lock older than this belongs to a writer that hangs or died on another host. */
  staleMs?: number;
  warn?: (message: string) => void;
  /** The script that writes the locked file, for the text of the error. */
  owner?: string;
}

/** Why the lock file is stale, or null while its writer may still be at work. */
function staleReason(lock: string, staleMs: number): { reason: string; content: string } | null {
  let content: string;
  let age: number;
  try {
    content = readFileSync(lock, "utf8");
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return null; // gone in the meantime – the next attempt takes it
  }
  let holder: { pid?: unknown; host?: unknown; at?: unknown } | null = null;
  try {
    holder = JSON.parse(content);
  } catch {
    // a writer died between creating the file and writing who it is
    return age > 2000 ? { reason: "no holder recorded", content } : null;
  }
  const who = `pid ${String(holder?.pid ?? "?")}, since ${String(holder?.at ?? "?")}`;
  if (holder?.host === hostname() && Number.isInteger(holder?.pid)) {
    try {
      process.kill(holder.pid as number, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return { reason: `${who} – that process is gone`, content };
    }
  }
  return age > staleMs ? { reason: `${who} – held for ${Math.round(age / 1000)} s`, content } : null;
}

/**
 * Takes `<path>.lock` and returns the function that gives it back. The lock file is created exclusively and names
 * its holder; a lock whose process is gone, or that is older than `staleMs`, is broken with a warning. A live lock
 * is waited for; when it does not go away the call fails rather than write next to another writer.
 */
export function acquireLock(path: string, opts: LockOptions = {}): () => void {
  const waitMs = opts.waitMs ?? Number(process.env.KATASTER_MARATHON_LOCK_WAIT_MS ?? 10_000);
  const staleMs = opts.staleMs ?? 60_000;
  const warn = opts.warn ?? ((m: string) => console.error(`⚠ ${m}`));
  const owner = opts.owner ?? "marathon-state.ts";
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const stale = staleReason(lock, staleMs);
      if (stale) {
        // Break only the lock that was judged: another process may have replaced it since.
        let still = false;
        try {
          still = readFileSync(lock, "utf8") === stale.content;
        } catch {
          // gone already
        }
        if (still) {
          warn(`stale lock ${d.rel(lock)} (${stale.reason}) – broken`);
          rmSync(lock, { force: true });
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new MarathonError(`${d.rel(path)} is locked by another writer – try again, or remove ${d.rel(lock)} when no ${owner} is running`);
      }
      sleep(25);
    }
  }
  let held = true;
  const release = (): void => {
    if (!held) return;
    held = false;
    rmSync(lock, { force: true });
    process.off("exit", release);
  };
  // A command that exits while it holds the lock must not leave it behind for the next one to break.
  process.on("exit", release);
  return release;
}

/** Runs `fn` while holding `<path>.lock`. */
export function withStateLock<T>(path: string, fn: () => T, opts: LockOptions = {}): T {
  const release = acquireLock(path, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

/** Atomic JSON write: a temp file in the same directory, then a rename. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Reads, changes and writes the lease under its own lock (always taken after the state's lock, never before). */
export function updateLease(change: (lease: Lease | null) => Lease, path = LEASE_FILE, opts: LockOptions = {}): Lease {
  return withStateLock(path, () => {
    const next = change(readLease(path));
    writeJson(path, next);
    return next;
  }, opts);
}

/** Keeps a worker's report for the run: a resumed orchestrator reads it instead of starting another pass. */
export function keepReport(report: KeptReport, dir = REPORTS_DIR): string {
  const file = reportFile(report.story, dir);
  writeJson(file, report);
  return file;
}

/** Validates and writes the state: a temp file in the same directory, then a rename – never a half-written file. */
export function writeMarathonState(state: e.MarathonState, path = e.MARATHON_STATE_FILE): void {
  const errs = e.marathonStateErrors(state);
  if (errs.length) throw new Error(`refusing to write an invalid marathon state:\n  - ${errs.join("\n  - ")}`);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Where a finished run's state is kept once the next run starts. */
export const archiveFile = (run: string, path = e.MARATHON_STATE_FILE): string => join(dirname(path), "marathon", `${run}.json`);

// --------------------------------------------------------------------------
// Start
// --------------------------------------------------------------------------
/** Run ID and integration branch for a day: `2026-11-26` → `marathon/2026-11-26`, a second run of the day gets `-2`. */
export function runName(now: Date, taken: (branch: string) => boolean, prefix = "marathon"): { run: string; branch: string } {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  for (let i = 1; ; i += 1) {
    const run = i === 1 ? day : `${day}-${i}`;
    if (!taken(`${prefix}/${run}`)) return { run, branch: `${prefix}/${run}` };
  }
}

export function newRun(opts: { run: string; branch: string; base: string; now: string; limits?: Partial<e.MarathonLimits> }): e.MarathonState {
  return {
    version: 1,
    run: opts.run,
    integrationBranch: opts.branch,
    base: opts.base,
    status: "running",
    startedAt: opts.now,
    limits: { ...DEFAULT_LIMITS, ...opts.limits },
    consecutiveFailures: 0,
    claims: {},
    results: {},
    escalations: [],
  };
}

// --------------------------------------------------------------------------
// Counting and stopping
// --------------------------------------------------------------------------
/** Every story the run has taken at least once. */
export function startedStories(state: e.MarathonState): string[] {
  const batched = [...Object.values(state.claims).flatMap((c) => c.batch ?? []), ...state.escalations.flatMap((x) => x.batch ?? [])];
  return [...new Set([...Object.keys(state.results), ...state.escalations.map((x) => x.story), ...Object.keys(state.claims), ...batched])].sort();
}

/** The stories of a claim: its lead and, in a batch, the stories built after it. */
export const claimStories = (id: string, claim: e.MarathonClaim): string[] => [id, ...(claim.batch ?? [])];

/** How many stories a batch started now may hold: the run's `maxBatch`, cut to what the story limit leaves. */
export function batchRoom(state: e.MarathonState, lead: string): number {
  const started = startedStories(state);
  const left = state.limits.maxStories - started.filter((id) => id !== lead).length;
  return Math.max(1, Math.min(state.limits.maxBatch ?? 1, e.MAX_BATCH, left));
}

export function runCounts(state: e.MarathonState): { started: number; merged: number; failed: number; escalated: number; claimed: number } {
  const escalated = new Set(state.escalations.map((x) => x.story));
  const outcomes = Object.entries(state.results).filter(([id]) => !escalated.has(id) && !(id in state.claims));
  return {
    started: startedStories(state).length,
    merged: outcomes.filter(([, r]) => r.outcome === "merged").length,
    failed: outcomes.filter(([, r]) => r.outcome === "failed").length,
    escalated: escalated.size,
    claimed: Object.keys(state.claims).length,
  };
}

/** What the run's stories have used since it started, from the story metrics. */
export interface RunUsage {
  tokens: number;
  /** null when a model has no price in `metrics.prices`. */
  costUsd: number | null;
  unpriced: string[];
}

export interface StopFacts {
  /** The story that would start next (ID and type), or null when the plan is empty. */
  next: { id: string; type: string } | null;
  /** Why the plan is empty. */
  planReason: string | null;
  /** The last `verify.ts` run. */
  verify: Pick<e.VerifyState, "branch" | "ok" | "steps"> | null;
  /** null when no budget is set and the usage was not read. */
  usage: RunUsage | null;
}

const stories = (n: number): string => `${n} ${n === 1 ? "story" : "stories"}`;
const fmtTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

/**
 * Why no further story may start, or null when the next one may. Checked in this order: a red verify on the
 * integration branch, the failures in a row, the budget, the story limit, the foundation gate, an empty plan.
 * A story that is claimed already is finished whatever this says – the limits stop the run between stories.
 */
export function stopReason(state: e.MarathonState, f: StopFacts): string | null {
  const l = state.limits;
  if (f.verify && f.verify.branch === state.integrationBranch && !f.verify.ok) {
    const failed = f.verify.steps.filter((s) => !s.ok).map((s) => s.name);
    return `verify is red on ${state.integrationBranch}${failed.length ? ` (${failed.join(", ")})` : ""} – a marathon stops there and repairs nothing`;
  }
  if (state.consecutiveFailures >= l.maxFailures) {
    return `${stories(state.consecutiveFailures)} in a row ended without a merge (limit ${l.maxFailures})`;
  }
  if (f.usage) {
    if (l.budgetTokens !== null && f.usage.tokens >= l.budgetTokens) {
      return `the token budget is used up: ${fmtTokens(f.usage.tokens)} of ${fmtTokens(l.budgetTokens)}`;
    }
    if (l.budgetUsd !== null) {
      if (f.usage.costUsd === null) {
        return `the cost budget cannot be checked: no price in metrics.prices for ${f.usage.unpriced.join(", ") || "a model"}`;
      }
      if (f.usage.costUsd >= l.budgetUsd) return `the cost budget is used up: $${f.usage.costUsd.toFixed(2)} of $${l.budgetUsd.toFixed(2)}`;
    }
  }
  if (!f.next) return f.planReason ?? "no story is planned";
  const started = startedStories(state);
  if (!started.includes(f.next.id) && started.length >= l.maxStories) return `the run has started ${stories(started.length)} (limit ${l.maxStories})`;
  if (l.gateFoundation && f.next.type !== FOUNDATION_TYPE) {
    const foundation = Object.entries(state.results).filter(([, r]) => r.outcome === "merged" && r.type === FOUNDATION_TYPE).map(([id]) => id);
    if (foundation.length) {
      return `foundation gate: ${foundation.join(", ")} merged and ${f.next.id} is no foundation task – the user reviews the foundation (and the engineering conventions) before the next stories build on it`;
    }
  }
  return null;
}

// --------------------------------------------------------------------------
// Transitions – pure: (state, facts) → next state
// --------------------------------------------------------------------------
const clone = (state: e.MarathonState): e.MarathonState => structuredClone(state);

function running(state: e.MarathonState): void {
  if (state.status !== "running") {
    throw new MarathonError(`run ${state.run} is finished (${state.stop?.reason ?? "no reason recorded"}) – start a new run`);
  }
}

function claimOf(state: e.MarathonState, id: string): e.MarathonClaim {
  const claim = state.claims[id];
  if (!claim) {
    const held = Object.keys(state.claims);
    throw new MarathonError(`${id} is not claimed${held.length ? ` (open claim: ${held.join(", ")})` : ""}`);
  }
  return claim;
}

/** Throws unless the run can take `id` now. Serial: one open claim at a time. */
export function assertClaimable(state: e.MarathonState, id: string): void {
  running(state);
  const held = Object.keys(state.claims);
  if (held.includes(id)) throw new MarathonError(`${id} is claimed already – a further pass on it is \`claim ${id} --continue\``);
  if (held.length) throw new MarathonError(`${held.join(", ")} is still claimed – a serial run holds one story at a time`);
}

/** Takes a story for its first pass of this claim. */
export function applyClaim(state: e.MarathonState, story: { id: string; branch: string; type: string; lane?: Lane; batch?: string[] }, now: string): e.MarathonState {
  assertClaimable(state, story.id);
  const next = clone(state);
  next.claims[story.id] = {
    branch: story.branch,
    start: now,
    attempts: (state.results[story.id]?.attempts ?? 0) + 1,
    type: story.type,
    ...(story.lane ? { lane: story.lane } : {}),
    ...(story.batch?.length ? { batch: story.batch } : {}),
    phase: "worker",
    passStart: now,
    reviews: [],
  };
  return next;
}

/** A further worker pass on a claimed story: after review findings, or to go on with a pass that was cut off. */
export function applyContinue(state: e.MarathonState, id: string, now: string): e.MarathonState {
  running(state);
  claimOf(state, id);
  const next = clone(state);
  const claim = next.claims[id];
  if (claim.phase === "review") {
    const after = reviewNext(claim);
    if (after.action === "escalate") throw new MarathonError(`${id} gets no further fix pass – ${escalateWhy(after)}: escalate ${id}`);
    // A pass for `fix now` minors alone is the claim's only one – the next round with nothing else merges.
    if (after.fix === "minor") claim.minorPass = true;
    claim.fixPasses = (claim.fixPasses ?? 0) + 1;
  }
  claim.attempts += 1;
  claim.phase = "worker";
  claim.passStart = now;
  return next;
}

/**
 * Raises a claim to the full lane – the worker found a risk the story's `risk` does not name. One way only: a lane is
 * never lowered, so the call is safe to repeat.
 */
export function applyRaiseLane(state: e.MarathonState, id: string, reason: string): e.MarathonState {
  running(state);
  const claim = claimOf(state, id);
  if (claimLane(claim) === "full") return state;
  const next = clone(state);
  next.claims[id].lane = "full";
  next.claims[id].laneRaised = reason;
  // Reviews of the lower lane stand; the missing reviewer still has to run before the merge.
  if (next.claims[id].phase === "merge") next.claims[id].phase = "review";
  return next;
}

/**
 * A batch shrinks to what its worker built: `built` is the lead and the first members, in order. The stories left
 * out were not touched and go back into the plan. A batch never grows and never changes its order.
 */
export function applyBatchBuilt(state: e.MarathonState, id: string, built: string[]): e.MarathonState {
  running(state);
  const claim = claimOf(state, id);
  const planned = claimStories(id, claim);
  if (built[0] !== id || built.length > planned.length || built.some((x, i) => x !== planned[i])) {
    throw new MarathonError(`the worker's report names the batch ${built.join(", ")} – it has to be ${planned.join(", ")} or its first stories, in that order`);
  }
  if (built.length === planned.length) return state;
  const next = clone(state);
  if (built.length > 1) next.claims[id].batch = built.slice(1);
  else delete next.claims[id].batch;
  return next;
}

/** Gives a claim back as if it had not been taken: no result, the attempt does not count. */
export function applyRelease(state: e.MarathonState, id: string): e.MarathonState {
  claimOf(state, id);
  const next = clone(state);
  delete next.claims[id];
  return next;
}

export interface Details {
  openQuestions: e.MarathonQuestion[];
  decisions: e.MarathonDecision[];
  notes: string[];
}

const DETAIL_KEYS = ["openQuestions", "decisions", "notes"];

/**
 * What goes into the run's summary besides the reason:
 * `{ "openQuestions": [{ question, kind }], "decisions": [{ question, decision, why, by? }], "notes": ["…"] }`.
 * A worker report is accepted as it is – its `openQuestions` and `decisions` are taken, the rest is in git.
 */
export function parseDetails(raw: unknown): { details: Details; errors: string[] } {
  const details: Details = { openQuestions: [], decisions: [], notes: [] };
  const errors: string[] = [];
  if (raw === undefined || raw === null) return { details, errors };
  if (typeof raw !== "object" || Array.isArray(raw)) return { details, errors: ["the details must be a JSON object"] };
  const obj = raw as Record<string, unknown>;
  const isReport = obj.report === "implement-worker";
  if (!isReport) for (const key of Object.keys(obj)) if (!DETAIL_KEYS.includes(key)) errors.push(`unknown key '${key}' (allowed: ${DETAIL_KEYS.join(", ")} – or a whole worker report)`);
  const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
  if (obj.decisions !== undefined) {
    if (!Array.isArray(obj.decisions)) errors.push("decisions must be a list");
    else {
      obj.decisions.forEach((x, i) => {
        const item = x as Record<string, unknown> | null;
        if (!item || typeof item !== "object" || !str(item.question) || !str(item.decision) || !str(item.why)) errors.push(`decisions[${i}] needs question, decision and why`);
        else if (item.by !== undefined && !(e.MARATHON_DECIDERS as readonly unknown[]).includes(item.by)) errors.push(`decisions[${i}].by must be ${e.MARATHON_DECIDERS.join(" or ")}`);
        else {
          details.decisions.push({
            question: item.question.trim(),
            decision: item.decision.trim(),
            why: item.why.trim(),
            ...(item.by === "orchestrator" ? { by: "orchestrator" as const } : {}),
          });
        }
      });
    }
  }
  if (obj.openQuestions !== undefined) {
    if (!Array.isArray(obj.openQuestions)) errors.push("openQuestions must be a list");
    else {
      obj.openQuestions.forEach((q, i) => {
        const item = q as Record<string, unknown> | null;
        if (!item || typeof item !== "object" || !str(item.question)) errors.push(`openQuestions[${i}] needs question`);
        else details.openQuestions.push({ question: item.question.trim(), kind: str(item.kind) ? item.kind : "technical" });
      });
    }
  }
  if (!isReport && obj.notes !== undefined) {
    if (!Array.isArray(obj.notes) || !obj.notes.every(str)) errors.push("notes must be a list of strings");
    else details.notes = (obj.notes as string[]).map((x) => x.trim());
  }
  return { details, errors };
}

/** What the worker's kept reports of a story hold for the books – every pass of this run. */
export interface WorkerBooks {
  /** The decisions of every pass, oldest first, each once. */
  decisions: e.MarathonDecision[];
  /** The open questions of the last report – what a `blocked` or `returned-to-review` pass hands over. */
  openQuestions: e.MarathonQuestion[];
  newTerms: { term: string; meaning: string }[];
  adrProposals: { title: string; why: string }[];
  /** The passes the books were read from; empty when no report of this run is kept. */
  passes: number[];
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Reads the books from a kept report (`worker.ts report` wrote it, from the details file the worker wrote). Pure:
 * a report of another run counts as none. Entries that are not what a report holds are skipped – the report was
 * validated when it was made.
 */
export function workerBooks(kept: KeptReport | null, run: string): WorkerBooks {
  const books: WorkerBooks = { decisions: [], openQuestions: [], newTerms: [], adrProposals: [], passes: [] };
  if (!kept || kept.run !== run) return books;
  const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
  const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const passes = [...(kept.earlier ?? []), { pass: kept.pass, decisions: kept.report?.decisions, newTerms: kept.report?.newTerms, adrProposals: kept.report?.adrProposals }];
  for (const p of passes) {
    books.passes.push(p.pass);
    for (const x of rows(p.decisions)) {
      if (!str(x.question) || !str(x.decision) || !str(x.why)) continue;
      const q = x.question, dec = x.decision;
      if (!books.decisions.some((y) => same(y.question, q) && same(y.decision, dec))) books.decisions.push({ question: q.trim(), decision: dec.trim(), why: x.why.trim() });
    }
    for (const x of rows(p.newTerms)) {
      const term = x.term;
      if (str(term) && str(x.meaning) && !books.newTerms.some((y) => same(y.term, term))) books.newTerms.push({ term: term.trim(), meaning: x.meaning.trim() });
    }
    for (const x of rows(p.adrProposals)) {
      const title = x.title;
      if (str(title) && !books.adrProposals.some((y) => same(y.title, title))) books.adrProposals.push({ title: title.trim(), why: str(x.why) ? x.why.trim() : "" });
    }
  }
  for (const x of rows(kept.report?.openQuestions)) if (str(x.question)) books.openQuestions.push({ question: x.question.trim(), kind: str(x.kind) ? x.kind : "technical" });
  return books;
}

/**
 * The details of a story as the run records them: the worker's decisions from its reports, then what the
 * orchestrator added – its own decisions, notes and questions. With `questions` the open questions of the worker's
 * last report come along: that is what an escalation or a failed pass hands to the user. Nothing is taken twice, so
 * a details file that still repeats the worker's entries does no harm.
 */
export function withWorkerBooks(own: Details, books: WorkerBooks, questions: boolean): Details {
  const decisions = [...books.decisions];
  for (const x of own.decisions) if (!decisions.some((y) => same(y.question, x.question) && same(y.decision, x.decision))) decisions.push(x);
  const openQuestions = questions ? [...books.openQuestions] : [];
  for (const x of own.openQuestions) if (!openQuestions.some((y) => same(y.question, x.question))) openQuestions.push(x);
  return { decisions, openQuestions, notes: own.notes };
}

const extras = (claim: e.MarathonClaim, details: Details): Pick<e.MarathonResult, "resumed" | "type" | "lane" | "reviews" | "openQuestions" | "decisions" | "notes"> => ({
  ...(claim.resumed ? { resumed: claim.resumed } : {}),
  ...(claim.type ? { type: claim.type } : {}),
  ...(claim.lane ? { lane: claim.lane } : {}),
  ...(claim.reviews?.length ? { reviews: claim.reviews } : {}),
  ...(details.openQuestions.length ? { openQuestions: details.openQuestions } : {}),
  ...(details.decisions?.length ? { decisions: details.decisions } : {}),
  ...(details.notes.length ? { notes: details.notes } : {}),
});

/** Facts `result … merged` is checked against. */
export interface MergeFacts {
  current: string | null;
  /** Uncommitted paths that are not collected metrics. */
  dirty: string[];
  /** The story's status in the checkout. */
  storyStatus: string | null;
  /** In a batch: the status of every story built after the lead, in the checkout. */
  batchStatus?: Record<string, string | null>;
  branchExists: boolean;
  /** The story branch's head is in the integration branch. */
  branchMerged: boolean;
  verify: (Pick<e.VerifyState, "branch" | "ok" | "commit" | "dirty"> & { failed: string[] }) | null;
  /** `verify.commit` is on the integration branch and contains the story branch. */
  verifyCoversMerge: boolean;
  /** Paths changed since `verify.commit` that are not bookkeeping (docs, glossary). */
  changedSinceVerify: string[];
  /** The checked-in repository map no longer matches the repository; null when the project has no map. */
  repoMapStale?: boolean | null;
  /** What the lane gate reads besides the claim. */
  lane?: LaneFacts;
}

export interface LaneFacts {
  /** `riskFound` of the worker's last report: what the change touches that the story's `risk` does not cover. */
  riskFound?: string | null;
  /** Scenarios of the story without a test titled `ST-NNN: <scenario title>` – what check-scenarios.ts lists. */
  missingScenarios?: string[];
  /** In a batch: the stories the worker's last `ready-for-review` report names as built, the lead first. */
  built?: string[] | null;
}

/**
 * The reviews a claim's lane asks for before the merge (`lib/lane.ts`): none in the fast lane, the code reviewer in
 * the light lane – where scenario traceability stands in for the acceptance tester – and both in the full lane. A
 * risk the worker found is reviewed in the full lane.
 */
export function laneErrors(id: string, claim: e.MarathonClaim, f: LaneFacts = {}): string[] {
  const errs: string[] = [];
  const lane = claimLane(claim);
  const reviews = claim.reviews ?? [];
  if (f.built && f.built.length !== claimStories(id, claim).length) {
    errs.push(`the worker built ${f.built.join(", ")} of the batch ${claimStories(id, claim).join(", ")} – \`lane ${id}\` first: it takes the stories left out off the claim`);
  }
  if (f.riskFound && lane !== "full") {
    errs.push(`the worker found a risk the story's lane (${lane}) does not cover – ${f.riskFound}: raise it with \`lane ${id}\`, then run the reviewers it names (step 4)`);
  }
  // Only a claim that knows its lane is asked for the code reviewer: a claim from before lanes keeps its old gate.
  if (claim.lane && lane !== "fast" && !reviews.some((r) => r.agent === "code-reviewer")) {
    errs.push(`the ${lane} lane needs the code-reviewer – no review of it is recorded: run it (step 4) and record it with \`marathon-state.ts review\``);
  }
  if (lane === "full" && !reviews.some((r) => r.agent === "acceptance-tester" && ACCEPTING.has(r.verdict))) {
    errs.push(
      `a story in the full lane (${claim.type ?? "domain"}) is merged only after the acceptance-tester accepted it – no accepting review is recorded: ` +
        "run the reviews (step 4) and record them with `marathon-state.ts review`",
    );
  }
  if (lane === "light" && f.missingScenarios?.length) {
    errs.push(`scenarios without their test (check-scenarios.ts ${id}): ${f.missingScenarios.map((x) => `"${x}"`).join(", ")} – in the light lane this check is the acceptance`);
  }
  return errs;
}

/** Why the story is not merged as far as git and the last verify run can tell; empty means `merged` may be recorded. */
export function mergeErrors(state: e.MarathonState, id: string, claim: e.MarathonClaim, f: MergeFacts, details?: Details): string[] {
  const errs: string[] = [];
  const branch = state.integrationBranch;
  if (f.current !== branch) errs.push(`the checkout is on '${f.current ?? "?"}', not on the integration branch '${branch}'`);
  if (!f.branchExists) errs.push(`the story branch '${claim.branch}' does not exist`);
  else if (!f.branchMerged) errs.push(`'${claim.branch}' is not merged into '${branch}' – git merge --no-ff ${claim.branch}`);
  if (!f.verify || f.verify.branch !== branch) errs.push(`verify.ts has not run on '${branch}' after the merge`);
  else if (!f.verify.ok) errs.push(`verify.ts is red on '${branch}' (${f.verify.failed.join(", ")}) – record \`result ${id} failed\`; the run stops`);
  else if (f.verify.dirty || !f.verifyCoversMerge) errs.push(`the last verify.ts run on '${branch}' was before the merge of '${claim.branch}' or on uncommitted code – run it again`);
  else if (f.changedSinceVerify.length) {
    errs.push(`code changed after the green verify (${f.changedSinceVerify.slice(0, 5).join(", ")}${f.changedSinceVerify.length > 5 ? ", …" : ""}) – run verify.ts again`);
  }
  if (f.storyStatus !== "done") errs.push(`the story is '${f.storyStatus ?? "?"}', not 'done' – after the merge: story-status.ts ${id} done`);
  for (const member of claim.batch ?? []) {
    const status = f.batchStatus?.[member] ?? null;
    if (status !== "done") errs.push(`${member} of the batch is '${status ?? "?"}', not 'done' – after ${id}, in the batch's order: story-status.ts ${member} done`);
  }
  errs.push(...laneErrors(id, claim, f.lane));
  errs.push(...openFindingErrors(id, claim, details));
  errs.push(...mergeBlockerErrors(id, claim, details));
  if (f.repoMapStale) errs.push("the repository map is stale after the merge – run `node .claude/skills/adopt/scripts/repo-map.ts` and commit it with the bookkeeping");
  if (f.dirty.length) errs.push(`uncommitted changes: ${f.dirty.slice(0, 5).join(", ")}${f.dirty.length > 5 ? ", …" : ""} – commit them as '${id}: done'`);
  return errs;
}

/** Kinds of open question a merged story may leave for the user – anything else is a note or was a finding. */
export const OPEN_QUESTION_KINDS = ["domain", "product"];

/**
 * What the reviews and the details of a merge may not leave behind, apart from merge blockers: a round whose
 * findings still wait for their fix pass, and an open question that is no product or domain decision. A minor
 * without the reviewer's `fix now` waits for nothing – it is noted for the user.
 */
export function openFindingErrors(id: string, claim: e.MarathonClaim, details?: Details): string[] {
  const errs: string[] = [];
  const next = reviewNext(claim);
  if (next.action === "fixes") {
    errs.push(`the last review round left findings for a worker – their fix pass first: claim ${id} --continue`);
  }
  if (next.action === "escalate") errs.push(`${escalateWhy(next)} – the story is escalated, not merged: escalate ${id}`);
  (details?.openQuestions ?? []).forEach((q, i) => {
    if (!OPEN_QUESTION_KINDS.includes(q.kind)) {
      errs.push(
        `openQuestions[${i}] is a ${q.kind} question – only a product or domain decision stays open for the user: ` +
          `write it as a \`notes\` line ("question noted: <question> – <the reviewer's recommendation>"), or escalate the story when it cannot be merged without the answer`,
      );
    }
  });
  return errs;
}

/**
 * Merge blockers (`lib/merge-blockers.ts`) are never merged: not open in a reviewer's last review, and not in the
 * merge's details as a decision or an open question carrying the `merge-blocker: <kind>` tag. Either way the way out
 * is a fix pass and the reviewer again – and when the blocker survives that, the escalation. Only tags count here;
 * what merely looks like a merge blocker is `mergeSuspects`, shown and never refused.
 */
export function mergeBlockerErrors(id: string, claim: e.MarathonClaim, details?: Details): string[] {
  const errs: string[] = [];
  const latest = new Map<string, e.MarathonReview>();
  for (const r of claim.reviews ?? []) latest.set(r.agent, r);
  const next = reviewNext(claim);
  for (const [agent, r] of latest) {
    if ((r.mergeBlocker ?? 0) > 0) {
      errs.push(
        `${agent}'s last review has ${r.mergeBlocker} merge blocker(s) – they are never merged: ` +
          (next.action === "escalate"
            ? `${escalateWhy(next)} – escalate ${id}`
            : `a fix pass (claim ${id} --continue), then ${agent} again; marked \`still open\` there → escalate`),
      );
    }
  }
  if (details) {
    for (const hit of taggedHits({ decisions: details.decisions, openQuestions: details.openQuestions })) {
      errs.push(
        `${describeHit(hit)} – a merge blocker is never merged as a decision or an open question: a fix pass with it ` +
          `(claim ${id} --continue), then the reviewer again; marked \`still open\` there → escalate`,
      );
    }
  }
  return errs;
}

/**
 * What looks like a merge blocker without the tag: untagged findings the reviewers' files hold (recorded with each
 * review) and decisions, open questions and notes the text net recognises. Never refuses – the user checks them.
 */
export function mergeSuspects(reviews: readonly e.MarathonReview[] | undefined, details?: Partial<Details>): string[] {
  const latest = new Map<string, e.MarathonReview>();
  for (const r of reviews ?? []) latest.set(r.agent, r);
  const fromReviews = [...latest.values()].flatMap((r) => (r.possible ?? []).map((p) => `${r.agent} (${p.kind}): ${p.text}`));
  const fromDetails = suspectHits({
    decisions: details?.decisions,
    openQuestions: details?.openQuestions,
    notes: (details?.notes ?? []).map((note) => ({ note })),
  }).map(describeHit);
  return [...fromReviews, ...fromDetails];
}

/** The minors each reviewer's last review notes without `fix now` – for the summary, one line each. */
export function notedFindings(reviews: readonly e.MarathonReview[] | undefined): string[] {
  const latest = new Map<string, e.MarathonReview>();
  for (const r of reviews ?? []) latest.set(r.agent, r);
  return [...latest.values()].flatMap((r) => {
    const texts = (r.noted ?? []).map((text) => `${r.agent}: ${cellText(text)}`);
    const rest = Math.max(0, r.minor - fixNow(r) - texts.length);
    return rest ? [...texts, `${r.agent}: ${rest} ${texts.length ? "further " : ""}minor(s) in its review file`] : texts;
  });
}
const cellText = (v: string): string => v.replaceAll("\n", " ");

/** The story is in the integration branch and `done` there. Ends the claim and the series of failures. */
export function applyMerged(state: e.MarathonState, id: string, details: Details, now: string): e.MarathonState {
  running(state);
  const claim = claimOf(state, id);
  const next = clone(state);
  delete next.claims[id];
  next.results[id] = { outcome: "merged", at: now, branch: claim.branch, attempts: claim.attempts, ...extras(claim, details) };
  // The stories of a batch are merged with their lead; passes, reviews and details are the lead's.
  for (const member of claim.batch ?? []) {
    next.results[member] = { outcome: "merged", at: now, branch: claim.branch, attempts: claim.attempts, batchOf: id, ...(claim.lane ? { lane: claim.lane } : {}) };
  }
  next.consecutiveFailures = 0;
  return next;
}

function escalation(id: string, claim: e.MarathonClaim, reason: string, details: Details, now: string): e.MarathonEscalation {
  return { story: id, reason, at: now, branch: claim.branch, ...(claim.batch?.length ? { batch: claim.batch } : {}), attempts: claim.attempts, ...extras(claim, details) };
}

/**
 * A pass ended without a result. The story may be planned once more; its second failure escalates it, so a story
 * that keeps failing does not eat the run.
 */
export function applyFailed(state: e.MarathonState, id: string, reason: string, details: Details, now: string): { state: e.MarathonState; escalated: boolean } {
  running(state);
  const claim = claimOf(state, id);
  const next = clone(state);
  delete next.claims[id];
  const failures = (state.results[id]?.outcome === "failed" ? (state.results[id].failures ?? 1) : 0) + 1;
  next.results[id] = { outcome: "failed", at: now, branch: claim.branch, attempts: claim.attempts, reason, failures, ...extras(claim, details) };
  next.consecutiveFailures += 1;
  const escalated = failures >= MAX_FAILED_PASSES;
  if (escalated) next.escalations.push(escalation(id, claim, `failed ${failures} times – last: ${reason}`, details, now));
  return { state: next, escalated };
}

/**
 * The run gives the story up: it waits for the user with its reason and is not planned again in this run.
 * `branchExists: false` – the story was given up before a worker cut its branch – leaves the branch out.
 */
export function applyEscalate(state: e.MarathonState, id: string, reason: string, details: Details, now: string, branchExists = true): e.MarathonState {
  running(state);
  const claim = claimOf(state, id);
  const next = clone(state);
  delete next.claims[id];
  const entry = escalation(id, claim, reason, details, now);
  if (!branchExists) delete entry.branch;
  next.escalations.push(entry);
  next.consecutiveFailures += 1;
  return next;
}

// --------------------------------------------------------------------------
// Reviews
// --------------------------------------------------------------------------
export interface ReviewInput {
  agent: string;
  verdict: ReviewVerdict;
  blocker: number;
  major: number;
  minor: number;
  question: number;
  /** Findings tagged `merge-blocker: <kind>` in the review file (`lib/merge-blockers.ts`). */
  mergeBlocker: number;
  /** Minors the review file marks `fix now` (`lib/review-findings.ts`). */
  fixNow?: number;
  /** The minors without the mark, for the summary. */
  noted?: string[];
  /** Findings a re-review marks `still open` (`lib/review-findings.ts`). */
  stillOpen?: number;
  /** Findings that look like merge blockers but carry no tag – shown for a look, never blocking. */
  possible?: e.PossibleMergeBlocker[];
}

const blocks = (r: e.MarathonReview): boolean => (r.mergeBlocker ?? 0) > 0;
/** Minors the reviewer marked `fix now` – the only minors a worker gets. */
const fixNow = (r: e.MarathonReview): number => Math.min(r.fixNow ?? 0, r.minor);
const needsFixes = (r: e.MarathonReview): boolean =>
  r.verdict === "not-accepted" || r.verdict === "fix-blockers-first" || r.blocker + r.major > 0 || blocks(r);

/**
 * What follows the reviews of the current round (the reviews since the last worker pass started). The triage: a
 * worker gets blockers, majors, merge blockers and the minors a reviewer marked `fix now`. Every other minor and
 * every question is noted for the user and starts no pass.
 *   escalate – a reviewer marks a finding `still open` after the fix pass that was to fix it (the same finding
 *              survived), or the story has had its two fix passes and a reviewer still wants one; a further round
 *              is the user's decision (`reason` says which). A finding that is new in a re-review gets one more pass
 *   fixes    – one worker pass. `fix: "findings"` – a reviewer does not accept, there are blockers or majors, or a
 *              merge blocker (the round's `fix now` minors ride along): `again` names the reviewers who run again
 *              before the merge – the acceptance tester when it did not accept, every reviewer who reported a merge
 *              blocker; `then` is `acceptance` when that is the acceptance tester alone, `review` for more, `merge`
 *              for none. `fix: "minor"` – only `fix now` minors, and no such pass has run on the claim yet: `then`
 *              is `merge`, nobody reviews that pass again
 *   merge    – nothing left for a worker: no finding, only noted ones, or the pass for `fix now` minors has run
 */
export interface ReviewNext {
  action: "escalate" | "fixes" | "merge";
  then: "acceptance" | "review" | "merge" | null;
  /** What the fix pass is for: blockers, majors or merge blockers (and the `fix now` minors with them), or `fix now` minors alone. */
  fix: "findings" | "minor" | null;
  /** Reviewers who review again after the fix pass, before the merge. */
  again: string[];
  /** Why the story escalates; null otherwise. */
  reason: "still-open" | "fix-passes" | null;
  /** Findings the round's re-reviews mark `still open`. */
  stillOpen: number;
  /** Fix passes the claim has had. */
  fixPasses: number;
  /** Findings of the round, summed over its reviewers. */
  round: { blocker: number; major: number; minor: number; question: number; mergeBlocker: number; fixNow: number };
}

export function reviewNext(claim: e.MarathonClaim): ReviewNext {
  const all = claim.reviews ?? [];
  const since = claim.passStart ?? claim.start;
  const round = all.filter((r) => r.at >= since);
  const sum = { blocker: 0, major: 0, minor: 0, question: 0, mergeBlocker: 0, fixNow: 0 };
  for (const r of round) {
    for (const k of ["blocker", "major", "minor", "question"] as const) sum[k] += r[k];
    sum.mergeBlocker += r.mergeBlocker ?? 0;
    sum.fixNow += fixNow(r);
  }
  const fixPasses = claim.fixPasses ?? 0;
  // `still open` counts in a re-review only: the reviewer had findings for a worker before this round, and still has.
  const before = (agent: string) => all.filter((r) => r.agent === agent && r.at < since).at(-1);
  const survivors = round.filter((r) => (r.stillOpen ?? 0) > 0 && needsFixes(r) && before(r.agent) && needsFixes(before(r.agent)!));
  const stillOpen = survivors.reduce((n, r) => n + (r.stillOpen ?? 0), 0);
  const base = { again: [] as string[], fix: null, stillOpen, fixPasses, round: sum };
  if (stillOpen) return { ...base, action: "escalate", then: null, reason: "still-open" };
  if (round.some(needsFixes) && fixPasses >= MAX_FIX_PASSES) return { ...base, action: "escalate", then: null, reason: "fix-passes" };
  if (round.some(needsFixes)) {
    const again = [...new Set(round.filter((r) => r.verdict === "not-accepted" || blocks(r)).map((r) => r.agent))];
    const then = !again.length ? "merge" : again.length === 1 && again[0] === "acceptance-tester" ? "acceptance" : "review";
    return { ...base, action: "fixes", then, fix: "findings", again, reason: null };
  }
  if (!claim.minorPass && sum.fixNow > 0 && fixPasses < MAX_FIX_PASSES) return { ...base, action: "fixes", then: "merge", fix: "minor", reason: null };
  return { ...base, action: "merge", then: null, reason: null };
}

/** Why `reviewNext` escalates, in words. */
export const escalateWhy = (next: ReviewNext): string =>
  next.reason === "still-open"
    ? `${next.stillOpen} finding(s) are still open after the fix pass that was to fix them`
    : `the story has had its ${MAX_FIX_PASSES} fix passes and the reviews still leave findings for a worker`;

/** Records a review on the claim and moves the claim to where the round now stands. */
export function applyReview(state: e.MarathonState, id: string, review: ReviewInput, now: string): { state: e.MarathonState; next: ReviewNext } {
  running(state);
  claimOf(state, id);
  if (!(REVIEW_VERDICTS as readonly string[]).includes(review.verdict)) throw new MarathonError(`'${review.verdict}' is not a verdict (${REVIEW_VERDICTS.join(", ")})`);
  const state2 = clone(state);
  const claim = state2.claims[id];
  claim.reviews = [...(claim.reviews ?? []), { ...review, at: now }];
  const next = reviewNext(claim);
  claim.phase = next.action === "merge" ? "merge" : "review";
  return { state: state2, next };
}

// --------------------------------------------------------------------------
// Resume
// --------------------------------------------------------------------------
/** What git says about a claimed story when a run starts or resumes. */
export interface ClaimFacts {
  branchExists: boolean;
  /** The story branch is in the integration branch and the story is `in-progress` or `done` there. */
  merged: boolean;
  /**
   * The worker of the current pass handed in its report, and the branch head is still the one it reported on: the
   * pass ended – only the orchestrator that should have read the report was cut off.
   */
  reported?: boolean;
}

/**
 * What an open claim becomes when a run starts or resumes. A claim whose worker is not running is orphaned:
 *   keep     – the orchestrator says its worker is still running
 *   release  – no story branch: nothing was built, the story goes back into the plan
 *   merge    – the branch is merged already, or the reviews accepted it: go on with the merge step, no worker pass
 *   report   – the pass ended with a report the orchestrator never read: read it (step 3), no worker pass
 *   continue – the branch exists: a worker continues on it; the pass counts as a pass, not as a failure
 */
export type OrphanAction = "keep" | "release" | "merge" | "report" | "continue";

export function orphanAction(claim: e.MarathonClaim, f: ClaimFacts, workerRunning: boolean): OrphanAction {
  if (workerRunning) return "keep";
  if (!f.branchExists) return "release";
  if (f.merged || claim.phase === "merge") return "merge";
  if (f.reported && (claim.phase ?? "worker") === "worker") return "report";
  return "continue";
}

/** Whether the kept report is the report of the claim's current pass, made on the branch head as it is now. */
export function reportCovers(kept: KeptReport | null, run: string, claim: e.MarathonClaim, head: string | null): boolean {
  return !!kept && kept.run === run && kept.pass === claim.attempts && !!head && kept.head === head;
}

export function applyResume(
  state: e.MarathonState,
  facts: Record<string, ClaimFacts>,
  runningWorkers: string[],
  now: string,
): { state: e.MarathonState; actions: { story: string; action: OrphanAction; branch: string; attempts: number }[] } {
  running(state);
  for (const id of runningWorkers) claimOf(state, id);
  const next = clone(state);
  const actions: { story: string; action: OrphanAction; branch: string; attempts: number }[] = [];
  for (const [id, claim] of Object.entries(state.claims)) {
    const action = orphanAction(claim, facts[id] ?? { branchExists: false, merged: false }, runningWorkers.includes(id));
    if (action === "release") delete next.claims[id];
    if (action === "continue") {
      next.claims[id].attempts += 1;
      next.claims[id].resumed = (claim.resumed ?? 0) + 1;
      next.claims[id].phase = "worker";
      next.claims[id].passStart = now;
    }
    if (action === "merge") next.claims[id].phase = "merge";
    actions.push({ story: id, action, branch: claim.branch, attempts: next.claims[id]?.attempts ?? claim.attempts });
  }
  return { state: next, actions };
}

// --------------------------------------------------------------------------
// Finish
// --------------------------------------------------------------------------
/** Ends the run with its reason; called again with the pull request once that is open. */
export function applyFinish(state: e.MarathonState, opts: { reason?: string; pr?: string }, now: string): e.MarathonState {
  const next = clone(state);
  if (state.status === "finished") {
    if (!opts.pr) throw new MarathonError(`run ${state.run} is finished already (${state.stop?.reason ?? ""}) – pass --pr <url> to record its pull request`);
    next.stop = { reason: state.stop?.reason ?? "", at: state.stop?.at ?? now, pr: opts.pr };
    return next;
  }
  const held = Object.keys(state.claims);
  if (held.length) throw new MarathonError(`${held.join(", ")} is still claimed – merge, escalate or release it before the run ends`);
  if (!opts.reason) throw new MarathonError("the run has no reason to stop yet – pass --reason (e.g. the user ended it)");
  next.status = "finished";
  next.stop = { reason: opts.reason, at: now, pr: opts.pr ?? null };
  return next;
}

// --------------------------------------------------------------------------
// The next step – what `status` prints and a resumed orchestrator reads
// --------------------------------------------------------------------------
export type NextStep =
  | { action: "claim"; story: string }
  | { action: "work"; story: string; phase: e.MarathonPhase; branch: string }
  | { action: "stop"; reason: string }
  | { action: "open-pr"; reason: string }
  | { action: "none"; reason: string };

export function nextStep(state: e.MarathonState, f: StopFacts): NextStep {
  if (state.status === "finished") {
    const reason = state.stop?.reason ?? "";
    return state.stop?.pr ? { action: "none", reason: `finished (${reason}) – ${state.stop.pr}` } : { action: "open-pr", reason };
  }
  const [held] = Object.entries(state.claims);
  if (held) return { action: "work", story: held[0], phase: held[1].phase ?? "worker", branch: held[1].branch };
  const stop = stopReason(state, f);
  if (stop) return { action: "stop", reason: stop };
  return { action: "claim", story: f.next!.id };
}

// --------------------------------------------------------------------------
// Summary – the body of the run's pull request
// --------------------------------------------------------------------------
const reviewLine = (reviews: e.MarathonReview[] | undefined): string =>
  (reviews ?? [])
    .map((r) => `${r.agent}: ${r.verdict.replaceAll("-", " ")}${r.blocker + r.major + r.minor + r.question ? ` (${r.blocker}B ${r.major}M ${r.minor}m ${r.question}Q${r.fixNow ? `, ${r.fixNow} fix now` : ""})` : ""}`)
    .join("; ") || "–";
const cell = (v: string): string => v.replaceAll("|", "\\|").replaceAll("\n", " ");
const passes = (attempts: number | undefined, resumed: number | undefined): string => `${attempts ?? 0}${resumed ? ` (${resumed} after a cut-off)` : ""}`;

/**
 * The run as Markdown: what was merged, what was escalated and why, the open questions, the metrics. `metrics` is
 * the rendered metrics table of the run's stories (or a line saying why there is none).
 */
export function renderSummary(state: e.MarathonState, titles: Map<string, string>, metrics: string, types?: Map<string, string>): string {
  const c = runCounts(state);
  const title = (id: string): string => titles.get(id) ?? "";
  const escalated = new Set(state.escalations.map((x) => x.story));
  const out: string[] = [`# Marathon ${state.run}`, ""];
  out.push(
    `\`${state.integrationBranch}\` → \`${state.base}\` · started ${state.startedAt.slice(0, 16).replace("T", " ")} UTC · ` +
      `**${c.merged} merged**, ${c.escalated} escalated, ${c.failed} failed${c.claimed ? `, ${c.claimed} still claimed` : ""}`,
    "",
    `**Why the run ended:** ${state.stop?.reason ?? "it is still running"}`,
    "",
  );

  const merged = Object.entries(state.results).filter(([, r]) => r.outcome === "merged");
  out.push("## Merged", "");
  if (!merged.length) out.push("None.", "");
  else {
    out.push("| Story | Title | Type | Lane | Passes | Reviews |", "|---|---|---|---|---:|---|");
    for (const [id, r] of merged) {
      const reviews = r.batchOf ? `in the batch of ${r.batchOf}` : cell(reviewLine(r.reviews));
      out.push(`| ${id} | ${cell(title(id))} | ${r.type ?? types?.get(id) ?? "–"} | ${r.lane ?? "–"} | ${r.batchOf ? "–" : passes(r.attempts, r.resumed)} | ${reviews} |`);
    }
    out.push("");
    for (const [id, r] of merged) for (const note of r.notes ?? []) out.push(`- ${id}: ${note}`);
    if (merged.some(([, r]) => r.notes?.length)) out.push("");
    // Minors without the reviewer's `fix now`: merged as they are, for the user to read – nobody fixed them.
    const noted = merged.flatMap(([id, r]) => notedFindings(r.reviews).map((text) => `- ${id}: ${text}`));
    if (noted.length) out.push("### Minors noted, not fixed", "", ...noted, "");
  }

  out.push("## Escalations", "");
  if (!state.escalations.length) out.push("None.", "");
  for (const x of state.escalations) {
    out.push(`- **${x.story}${title(x.story) ? ` – ${title(x.story)}` : ""}** – ${x.reason}`);
    out.push(`  - ${x.branch ? `branch \`${x.branch}\` (local, not merged)` : "no branch"} · ${passes(x.attempts, x.resumed)} pass(es) · reviews: ${reviewLine(x.reviews)}`);
    if (x.batch?.length) out.push(`  - a batch: ${x.batch.join(", ")} ${x.batch.length === 1 ? "was" : "were"} built on the same branch and wait${x.batch.length === 1 ? "s" : ""} with it`);
    for (const note of x.notes ?? []) out.push(`  - ${note}`);
  }
  if (state.escalations.length) out.push("");

  const failed = Object.entries(state.results).filter(([id, r]) => r.outcome === "failed" && !escalated.has(id));
  if (failed.length) {
    out.push("## Failed passes", "");
    for (const [id, r] of failed) out.push(`- **${id}${title(id) ? ` – ${title(id)}` : ""}** – ${r.reason ?? "no reason recorded"} (branch \`${r.branch ?? "?"}\`)`);
    out.push("");
  }

  const questions: { story: string; q: e.MarathonQuestion }[] = [
    ...state.escalations.flatMap((x) => (x.openQuestions ?? []).map((q) => ({ story: x.story, q }))),
    ...Object.entries(state.results).filter(([id]) => !escalated.has(id)).flatMap(([id, r]) => (r.openQuestions ?? []).map((q) => ({ story: id, q }))),
  ];
  // Only what needs the user: a product or domain decision of a merged story, the questions an escalated story waits on.
  out.push("## Open questions – your decision", "");
  if (!questions.length) out.push("None.", "");
  else {
    for (const { story, q } of questions) out.push(`- **${story}** (${q.kind}): ${q.question}`);
    out.push("");
  }

  // What looks like a merge blocker without the tag – merged all the same, for the user to check.
  const suspects = merged.flatMap(([id, r]) => mergeSuspects(r.reviews, r).map((text) => ({ story: id, text })));
  if (suspects.length) {
    out.push("## Possible merge blockers – please check", "");
    out.push("Untagged findings, decisions or questions that read like a security, data-protection, 5xx or domain-rule problem. Nothing blocked them – only a `merge-blocker: <kind>` tag blocks.", "");
    for (const { story, text } of suspects) out.push(`- **${story}**: ${text}`);
    out.push("");
  }

  // Details settled with a conservative default instead of blocking – by a worker, or a reviewer question the
  // orchestrator decided – merged, waiting for the user's nod. One line each.
  const decided: { story: string; x: e.MarathonDecision }[] = [
    ...Object.entries(state.results).filter(([, r]) => r.outcome === "merged").flatMap(([id, r]) => (r.decisions ?? []).map((x) => ({ story: id, x }))),
    ...state.escalations.flatMap((s) => (s.decisions ?? []).map((x) => ({ story: s.story, x }))),
  ];
  if (decided.length) {
    out.push("## Decided with a default – confirm or change", "");
    for (const { story, x } of decided) out.push(`- **${story}**: ${cell(x.question)} → **${cell(x.decision)}** – ${cell(x.why)}${x.by === "orchestrator" ? " (decided by the orchestrator, on the reviewer's recommendation)" : ""}`);
    out.push("");
  }

  out.push("## Metrics", "", metrics.trim(), "");
  return out.join("\n");
}

// --------------------------------------------------------------------------
// Facts – git, the last verify run, the story metrics
// --------------------------------------------------------------------------
const git = (...args: string[]): string | null => gitRaw(d.ROOT, args)?.trim() ?? null;
const lines = (s: string | null): string[] => (s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

export const branchExists = (branch: string): boolean => git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`) !== null;
export const currentBranch = (): string | null => git("rev-parse", "--abbrev-ref", "HEAD");
/** Uncommitted paths that are work, not collected metrics. */
export const dirtyPaths = (): string[] => changedPaths(d.ROOT).filter((p) => !isMetricsPath(p));
const isAncestor = (a: string, b: string): boolean => gitRaw(d.ROOT, ["merge-base", "--is-ancestor", a, b]) !== null;

/** The default branch from the project profile; `main` when the profile does not name one. */
export function defaultBranch(): string {
  try {
    const profile = JSON.parse(readFileSync(join(d.ROOT, ".claude", "project.json"), "utf8"));
    return String(profile.repo?.defaultBranch || "main");
  } catch {
    return "main";
  }
}

/** A claim against git, from the worker facts of its story with the integration branch as the base. */
export function claimFacts(f: Pick<WorkerFacts, "branchExists" | "commits" | "baseStatus">): ClaimFacts {
  const merged = f.branchExists && !f.commits.length && (f.baseStatus === "in-progress" || f.baseStatus === "done");
  return { branchExists: f.branchExists, merged };
}

/** The status of each story in the checkout, by ID. */
function batchStatus(ids: string[]): Record<string, string | null> {
  let stories: Map<string, d.Story> = new Map();
  try {
    stories = e.storiesById();
  } catch {
    // an unreadable backlog leaves every status unknown – the gate names them
  }
  return Object.fromEntries(ids.map((id) => [id, stories.get(id) ? String(stories.get(id)!.meta.status) : null]));
}

/** The stories the worker's kept `ready-for-review` report names as built – null when the claim is no batch or no such report is kept. */
export function builtBatch(id: string, claim: e.MarathonClaim, run: string): string[] | null {
  if (!claim.batch?.length) return null;
  const kept = readReport(id);
  if (kept?.run !== run || kept.result !== "ready-for-review") return null;
  return Array.isArray(kept.report?.batch) ? (kept.report.batch as unknown[]).map(String) : [id];
}

/** What the lane gate needs from the checkout: the worker's kept report and, in the light lane, the scenario coverage. */
export function laneFacts(id: string, claim: e.MarathonClaim, run: string): LaneFacts {
  const kept = readReport(id);
  const riskFound = kept?.run === run && typeof kept.report?.riskFound === "string" ? kept.report.riskFound : null;
  const built = builtBatch(id, claim, run);
  const missingScenarios: string[] = [];
  if (claimLane(claim) === "light") {
    try {
      const stories = e.storiesById();
      const titles = e.testTitles();
      for (const member of claimStories(id, claim)) {
        const story = stories.get(member);
        if (story && d.isDomain(story.meta)) missingScenarios.push(...e.scenarioCoverage(story, titles).missing.map((x) => (claim.batch?.length ? `${member}: ${x}` : x)));
      }
    } catch {
      // an unreadable backlog is verify.ts's to report
    }
  }
  return { riskFound, missingScenarios, built };
}

/** The reviewers still to run for the claim's lane: those of the lane without a recorded review. */
export function reviewersToRun(claim: e.MarathonClaim): string[] {
  const seen = new Set((claim.reviews ?? []).map((r) => r.agent));
  return LANE_REVIEWERS[claimLane(claim)].filter((agent) => !seen.has(agent));
}

export function mergeFacts(state: e.MarathonState, claim: e.MarathonClaim, storyStatus: string | null, id?: string): MergeFacts {
  const exists = branchExists(claim.branch);
  const v = e.readVerifyState();
  const target = `refs/heads/${state.integrationBranch}`;
  const covers = !!v?.commit && exists && isAncestor(claim.branch, v.commit) && isAncestor(v.commit, target);
  return {
    current: currentBranch(),
    dirty: dirtyPaths(),
    storyStatus,
    branchExists: exists,
    branchMerged: exists && isAncestor(claim.branch, target),
    verify: v ? { branch: v.branch, ok: v.ok, commit: v.commit, dirty: v.dirty, failed: v.steps.filter((s) => !s.ok).map((s) => s.name) } : null,
    verifyCoversMerge: covers,
    changedSinceVerify: covers ? lines(git("diff", "--name-only", v!.commit!, target)).filter((p) => !isBookkeepingPath(p)) : [],
    repoMapStale: repoMapStale(),
    ...(id ? { lane: laneFacts(id, claim, state.run) } : {}),
    ...(claim.batch?.length ? { batchStatus: batchStatus(claim.batch) } : {}),
  };
}

/** Whether `docs/architecture/repo-map.json` is behind the repository; null when the project keeps no map. */
export function repoMapStale(root = d.ROOT): boolean | null {
  if (!existsSync(join(root, "docs", "architecture", "repo-map.json"))) return null;
  const script = join(root, ".claude", "skills", "adopt", "scripts", "repo-map.ts");
  if (!existsSync(script)) return null;
  const r = spawnSync(process.execPath, [script, "--check"], { cwd: root, encoding: "utf8" });
  return r.status !== 0;
}

/** The branches of the run's stories that are not merged – their metrics are not in the integration branch. */
function unmergedBranches(state: e.MarathonState): { story: string; branch: string }[] {
  const out = new Map<string, string>();
  for (const [id, c] of Object.entries(state.claims)) out.set(id, c.branch);
  for (const x of state.escalations) if (x.branch) out.set(x.story, x.branch);
  for (const [id, r] of Object.entries(state.results)) if (r.outcome === "failed" && r.branch) out.set(id, r.branch);
  return [...out].map(([story, branch]) => ({ story, branch }));
}

/** Metrics entries and reviews of stories whose branch is not merged, read from those branches. */
export function unmergedMetrics(state: e.MarathonState): { entries: Entry[]; reviews: { target: string; review: ReviewRecord }[] } {
  const entries: Entry[] = [];
  const reviews: { target: string; review: ReviewRecord }[] = [];
  for (const { story, branch } of unmergedBranches(state)) {
    const text = gitRaw(d.ROOT, ["show", `refs/heads/${branch}:docs/stories/metrics/${story}.json`]);
    if (text === null) continue;
    try {
      const file = JSON.parse(text) as MetricsFile;
      entries.push(...(file.entries ?? []));
      for (const review of file.reviews ?? []) reviews.push({ target: story, review });
    } catch {
      // a broken file on a branch does not stop the run; the report of that branch will say so
    }
  }
  return { entries, reviews };
}

/**
 * Tokens and cost of the run's stories since the run started – their phases (the orchestrator's own `orchestration`
 * included) and, in files of the old rule, their unassigned entries; no spec share, and not the sessions' pots.
 */
export async function runUsage(state: e.MarathonState): Promise<RunUsage & { uncached: number; cached: number; report: import("./metrics-report.ts").ReportData }> {
  const { buildReport } = await import("./metrics-report.ts");
  const report = buildReport({ stories: startedStories(state), since: state.startedAt, extra: unmergedMetrics(state) });
  let tokens = 0;
  let uncached = 0;
  let cached = 0;
  let costUsd: number | null = 0;
  for (const s of report.stories) {
    tokens += totalTokens(s.own.tokens) + totalTokens(s.unassigned.tokens);
    uncached += uncachedTokens(s.own.tokens) + uncachedTokens(s.unassigned.tokens);
    cached += cachedTokens(s.own.tokens) + cachedTokens(s.unassigned.tokens);
    costUsd = costUsd === null || s.own.costUsd === null || s.unassigned.costUsd === null ? null : costUsd + s.own.costUsd + s.unassigned.costUsd;
  }
  return { tokens, uncached, cached, costUsd, unpriced: report.unpriced, report };
}

/** Everything `stopReason` needs, read from the checkout. The usage is read only when a budget is set. */
export async function stopFacts(state: e.MarathonState, plan: e.WavePlan): Promise<StopFacts> {
  const first = plan.wave[0]?.story;
  const budget = state.limits.budgetTokens !== null || state.limits.budgetUsd !== null;
  return {
    next: first ? { id: d.storyId(first), type: String(first.meta.type ?? "") } : null,
    planReason: plan.reason,
    verify: e.readVerifyState(),
    usage: budget ? await runUsage(state) : null,
  };
}
