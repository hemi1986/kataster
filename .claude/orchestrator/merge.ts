/**
 * The merge queue (plan 5.8, T08): one story in `merging` goes onto the integration branch. One at a time: with several
 * stories under way (T16) the driver calls `mergeStory` under the merge lock (`withLocks` in `driver.ts`), and under the
 * gates lock as well when `gates.exclusive` is set – the gates of step 2 run inside it. Nothing in here knows about that.
 *
 *   1. update    the story branch takes in the integration branch (rebase; a merge when `mergedIn`, E18)
 *   2. gates     the five gates once more, on the updated branch; gate 5 reuses the orchestrator's own green
 *                run when the code is unchanged
 *   3. merge     `git merge --no-ff` in the integration worktree; the tree must equal the story branch's tree
 *   4. books     status `done`, the backlog, the repo map, the checks, the user's answers to the story's questions in
 *                `OPEN_QUESTIONS.md` (never on the story branch: gate 1 protects the file), the story's metrics
 *                (`metrics.ts`, with the merge step and the time up to here) – one commit `ST-NNN: done`
 *
 * A story whose branch is merged already (the run was cut off between the merge and the story's `done`) is not merged
 * again: only what is missing of the books is made up, after the trees were compared once more.
 *
 * Before the first step the review files are rendered again from the run's state (`reviews.ts`) and committed when they
 * differ. A conflict is the conflict round (T11): the merge is left standing in the story's worktree with its markers,
 * the driver sends the files to the builder (`merge-conflict`), and the builder finishes the merge with a commit. Nothing
 * here repairs a red integration branch: a merge whose tree differs or a bookkeeping call that fails is
 * `integration-red`, and the run stops.
 *
 * Nothing throws for a git or a process failure; every outcome is a value.
 */
import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { appendFlaky, type FlakyEntry } from "../lib/flaky.ts";
import { targetFile } from "../lib/metrics.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import { FLAKY_LOG, runGates } from "./gates.ts";
import { writeStoryMetrics } from "./metrics.ts";
import { addOpenQuestions } from "./questions.ts";
import { writeReviews } from "./reviews.ts";
import type { CriterionEvidence, GateReport, RunState, StepRecord, StoryRun } from "./types.ts";

export type MergeOutcome =
  | { kind: "merged"; commit: string }
  /**
   * The story branch conflicts with the integration branch. A `git merge` with the markers in the working tree is left
   * standing in the story's worktree; `files` are the paths that conflict in that merge. The driver applies the event
   * `merge-conflict`.
   */
  | { kind: "conflict"; files: string[] }
  /** The gates are red on the updated branch: the event `gates`. */
  | { kind: "gates"; report: GateReport }
  /** Updating the branch failed for another reason than a conflict (the rebase or merge is aborted): the event `step-failed`. */
  | { kind: "failed"; detail: string }
  /** The integration branch is not what the run expects; nothing is repaired and the run stops. */
  | { kind: "integration-red"; detail: string }
  /** The signal fired while the gates ran; the story stays in `merging`. */
  | { kind: "aborted" };

/** What the caller needs besides the outcome: the gate run, when there was one, for the step record. */
export interface MergeResult {
  outcome: MergeOutcome;
  gates: GateReport | null;
  ms: number;
}

export interface MergeContext {
  /** The main checkout: the flaky log and the story's metrics go there when git ignores them (`artifacts.commitMetrics: false`). */
  root: string;
  run: Pick<RunState, "run" | "integrationBranch" | "integrationWorktree" | "baseCommit">;
  story: StoryRun;
  /** The number of the merge step (`nextN`) – the key of its metrics. */
  n: number;
  /** The story's worktree. */
  worktree: string;
  criteria: CriterionEvidence[];
  env: Record<string, string>;
  gateTimeoutMs: number;
  /** The log file of this gate run. */
  gateLog: string;
  e2e: boolean;
  /** Where the orchestrator keeps its own last verify state of this story (a file in the run's directory); a builder cannot write there. */
  ownVerify: string;
  /** `--no-tracker` for `story-status.ts`: the tracker is Jira, which the orchestrator does not write to. */
  noTracker: boolean;
  /** `artifacts.commitReviews`: the review files are committed (default); `false`: only written, git ignores them. */
  commitReviews: boolean;
  /** Lines of the check of the base that no story has logged yet – the first merge takes them along (5.8). */
  baseFlaky: FlakyEntry[];
  signal: AbortSignal;
}

/** What the update step needs of the context (it is a function of its own for the tests). */
export type UpdateContext = Pick<MergeContext, "run" | "story" | "worktree">;

const tail = (text: string, max = 1500): string => (text.length > max ? `…${text.slice(-max)}` : text).trim();

/** A script of the checkout, run as a process in `cwd` (E9): the integration worktree has its own copy. */
function script(cwd: string, path: string, args: string[], env: Record<string, string>): { ok: true } | { ok: false; detail: string } {
  const r = spawnSync(process.execPath, [join(cwd, path), ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) return { ok: false, detail: `${path}: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, detail: `${path} ${args.join(" ")} exited with ${r.status}: ${tail(`${r.stdout}${r.stderr}`)}` };
  return { ok: true };
}

const conflictedFiles = (worktree: string): string[] => {
  const r = git(worktree, ["diff", "--name-only", "--diff-filter=U"]);
  return r.ok ? lines(r.stdout) : [];
};

/** Whether the branch has a merge commit of its own since the integration branch: a rebase would present its conflicts again. */
function hasMergeCommit(worktree: string, integration: string): boolean {
  const r = git(worktree, ["rev-list", "--merges", `${integration}..HEAD`]);
  return r.ok && lines(r.stdout).length > 0;
}

/**
 * `git merge` of the integration branch, to the end or to a standing conflict. `commit: false` stops a clean merge
 * before the commit (`--no-commit`), so the caller decides what to do with it.
 */
function mergeIn(ctx: UpdateContext, commit: boolean): MergeOutcome | null {
  const { worktree, run } = ctx;
  const merged = git(worktree, ["merge", ...(commit ? ["--no-edit"] : ["--no-commit", "--no-ff"]), run.integrationBranch]);
  if (merged.ok) return null;
  const files = conflictedFiles(worktree);
  // A conflict stays: the markers are what the builder works on. Anything else is aborted – the branch is as it was.
  if (files.length) return { kind: "conflict", files };
  const detail = `git merge ${run.integrationBranch}: ${tail(why(merged), 600)}`;
  const aborted = abortMerge(worktree);
  return { kind: "failed", detail: aborted.ok ? detail : `${detail} – and it could not be aborted: ${aborted.detail}` };
}

/** `git merge --abort` when a merge is under way; a merge that never started has nothing to abort. */
export function abortMerge(worktree: string): { ok: true } | { ok: false; detail: string } {
  if (!git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) return { ok: true };
  const r = git(worktree, ["merge", "--abort"]);
  return r.ok ? { ok: true } : { ok: false, detail: why(r) };
}

/**
 * Step 1. Null when the branch is up to date or has taken the integration branch in.
 *
 * A rebase, unless the branch holds a merge (`story.mergedIn`, or a merge commit since the integration branch): after a
 * merge a rebase would present the resolved conflict again (E18). A rebase that stops on a conflict is aborted and the
 * same update is made as a merge: that one names every conflicting file (the rebase stops at the first commit and names
 * fewer), and it can run through without a conflict – a change the branch takes back itself breaks only the rebase.
 * Then the merge is committed here, and no builder is needed.
 */
export function updateBranch(ctx: UpdateContext): MergeOutcome | null {
  const { worktree, run, story } = ctx;
  if (git(worktree, ["merge-base", "--is-ancestor", run.integrationBranch, "HEAD"]).ok) return null;
  if (story.mergedIn || hasMergeCommit(worktree, run.integrationBranch)) return mergeIn(ctx, true);

  const rebased = git(worktree, ["rebase", run.integrationBranch]);
  if (rebased.ok) return null;
  const stopped = conflictedFiles(worktree);
  const detail = why(rebased);
  const aborted = git(worktree, ["rebase", "--abort"]);
  if (!aborted.ok) return { kind: "failed", detail: `git rebase ${run.integrationBranch} failed (${tail(detail, 400)}) and could not be aborted: ${why(aborted)}` };
  if (!stopped.length) return { kind: "failed", detail: `git rebase ${run.integrationBranch}: ${tail(detail, 600)}` };

  const merged = mergeIn(ctx, false);
  if (merged) return merged;
  const committed = git(worktree, ["commit", "--no-edit"]);
  if (committed.ok) return null;
  const undone = abortMerge(worktree);
  return { kind: "failed", detail: `git commit of the merge of ${run.integrationBranch}: ${tail(why(committed), 600)}${undone.ok ? "" : ` – and the merge could not be aborted: ${undone.detail}`}` };
}

/**
 * The lines for the flaky log: one per file the story's gates found flaky (the notes of the story, and the gate run of
 * this merge), then those of the base check. The log is the integration branch's – a story branch never has it.
 */
function flakyEntries(ctx: MergeContext, flaky: string[]): FlakyEntry[] {
  const fromNotes = ctx.story.notes.filter((n) => n.startsWith("flaky: ")).map((n) => n.slice("flaky: ".length));
  const files = [...new Set([...fromNotes, ...flaky])];
  const at = new Date().toISOString();
  const commit = git(ctx.worktree, ["rev-parse", "HEAD"]);
  return [
    ...files.map((file) => ({ at, file, branch: ctx.story.branch, commit: commit.ok ? commit.stdout.trim() : null })),
    ...ctx.baseFlaky,
  ];
}

/** Steps 3 and 4 in the integration worktree. */
function integrate(ctx: MergeContext, gates: GateReport, started: number): MergeOutcome {
  const { run, story } = ctx;
  const where = run.integrationWorktree;
  const branch = story.branch;
  if (!branch) return { kind: "failed", detail: `${story.id} has no branch` };
  const red = (detail: string): MergeOutcome => ({ kind: "integration-red", detail });

  const clean = dirtyPaths(where);
  if (!clean.ok) return red(clean.detail);
  if (clean.paths.length) return red(`the integration worktree is not clean before the merge: ${clean.paths.slice(0, 10).join(", ")}`);

  const merged = git(where, ["merge", "--no-ff", "-m", `Merge ${story.id}: ${story.title}`, branch]);
  if (!merged.ok) {
    git(where, ["merge", "--abort"]);
    return red(`git merge ${branch} into ${run.integrationBranch}: ${tail(why(merged), 600)}`);
  }
  const mergeCommit = git(where, ["rev-parse", "HEAD"]);
  if (!mergeCommit.ok) return red(`git rev-parse after the merge: ${why(mergeCommit)}`);
  const differs = treeProblem(ctx, branch, mergeCommit.stdout.trim());
  if (differs) return red(differs);
  return books(ctx, mergeCommit.stdout.trim(), gates.flaky, started);
}

/** Why the merge commit does not hold what the story branch holds, or null. */
function treeProblem(ctx: MergeContext, branch: string, mergeCommit: string): string | null {
  const where = ctx.run.integrationWorktree;
  const ours = git(where, ["rev-parse", `${mergeCommit}^{tree}`]);
  const theirs = git(where, ["rev-parse", `${branch}^{tree}`]);
  if (!ours.ok || !theirs.ok) return `git rev-parse after the merge: ${why(!ours.ok ? ours : theirs)}`;
  if (ours.stdout.trim() === theirs.stdout.trim()) return null;
  return `the merge of ${branch} differs from the branch: tree ${ours.stdout.trim().slice(0, 12)} on ${ctx.run.integrationBranch}, ${theirs.stdout.trim().slice(0, 12)} on the branch – the green run no longer describes what was merged`;
}

/** Step 4: the books of a merged story, one commit `ST-NNN: done` on the integration branch. */
function books(ctx: MergeContext, mergeCommit: string, flaky: string[], started: number): MergeOutcome {
  const { run, story } = ctx;
  const where = run.integrationWorktree;
  const red = (detail: string): MergeOutcome => ({ kind: "integration-red", detail });
  const calls: [string, string[]][] = [
    [".claude/skills/implement/scripts/story-status.ts", [story.id, "done", ...(ctx.noTracker ? ["--no-tracker"] : [])]],
    [".claude/skills/user-stories/scripts/render-backlog.ts", []],
    [".claude/skills/adopt/scripts/repo-map.ts", []],
    [".claude/skills/user-stories/scripts/validate-stories.ts", []],
    [".claude/skills/implement/scripts/check-scenarios.ts", [story.id]],
  ];
  for (const [path, args] of calls) {
    const r = script(where, path, args, ctx.env);
    if (!r.ok) return red(`bookkeeping after the merge of ${story.id}: ${r.detail}`);
  }
  try {
    addOpenQuestions(where, (story.answered ?? []).filter((a) => !a.recorded).map((a) => ({ story: story.id, question: a.question, askedAt: a.askedAt, answer: a.answer })));
  } catch (error) {
    return red(`writing the answers to OPEN_QUESTIONS.md: ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = flakyEntries(ctx, flaky);
  if (entries.length) {
    try {
      // Ignored (`artifacts.commitMetrics: false`): the main checkout keeps it and nothing is committed for it.
      appendFlaky(git(where, ["check-ignore", "-q", FLAKY_LOG]).ok ? ctx.root : where, entries);
    } catch (error) {
      return red(`writing the flaky log: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    // The merge step as far as it has come; the driver's own record of it (the whole call) is written to the run's state only.
    const merge: StepRecord = { step: "merge", n: ctx.n, round: story.fixRounds, harness: null, session: null, model: null, startedAt: new Date(started).toISOString(), ms: Math.max(0, Date.now() - started), usage: null, result: "merged" };
    // Ignored (`artifacts.commitMetrics: false`): the main checkout keeps the file and nothing is committed for it.
    const ignored = git(where, ["check-ignore", "-q", relative(where, targetFile(where, story.id))]).ok;
    writeStoryMetrics(ignored ? ctx.root : where, story, run.run, new Date().toISOString(), [merge]);
  } catch (error) {
    return red(`writing the metrics of ${story.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const dirty = dirtyPaths(where);
  if (!dirty.ok) return red(dirty.detail);
  const added = git(where, ["add", "-A"]);
  if (!added.ok) return red(`git add: ${why(added)}`);
  const committed = git(where, ["commit", "-q", "-m", `${story.id}: done`]);
  if (!committed.ok) return red(`git commit ${story.id}: done – ${tail(why(committed), 600)}`);
  return { kind: "merged", commit: mergeCommit };
}

/**
 * The merge commit of the story branch on the first-parent line of the integration branch since the run's start, null
 * when the branch (as it is now) has not been merged.
 */
function mergeCommitOf(ctx: MergeContext, branch: string): { ok: true; commit: string | null } | { ok: false; detail: string } {
  const where = ctx.run.integrationWorktree;
  const tip = git(where, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  if (!tip.ok) return { ok: false, detail: `git rev-parse ${branch}: ${why(tip)}` };
  const merges = git(where, ["rev-list", "--first-parent", "--merges", "--parents", `${ctx.run.baseCommit}..${ctx.run.integrationBranch}`]);
  if (!merges.ok) return { ok: false, detail: `git rev-list ${ctx.run.integrationBranch}: ${why(merges)}` };
  const found = lines(merges.stdout).map((l) => l.split(" ")).find((parts) => parts[2] === tip.stdout.trim());
  return { ok: true, commit: found?.[0] ?? null };
}

/**
 * The rest of a merge that had happened when the run was cut off: nothing but the event when the books are committed,
 * else the trees once more (a difference that was found then must not slip through now) and the books.
 */
function finishMerged(ctx: MergeContext, branch: string, mergeCommit: string, started: number): MergeOutcome {
  const { run, story } = ctx;
  const where = run.integrationWorktree;
  const red = (detail: string): MergeOutcome => ({ kind: "integration-red", detail });
  const after = git(where, ["log", "--format=%s", `${mergeCommit}..${run.integrationBranch}`]);
  if (!after.ok) return red(`git log ${run.integrationBranch}: ${why(after)}`);
  if (lines(after.stdout).includes(`${story.id}: done`)) return { kind: "merged", commit: mergeCommit };
  const differs = treeProblem(ctx, branch, mergeCommit);
  if (differs) return red(differs);
  const clean = dirtyPaths(where);
  if (!clean.ok) return red(clean.detail);
  if (clean.paths.length) return red(`the integration worktree is not clean before the bookkeeping: ${clean.paths.slice(0, 10).join(", ")}`);
  return books(ctx, mergeCommit, [], started);
}

/** One story from `merging` to the integration branch, or the reason it did not get there. */
export async function mergeStory(ctx: MergeContext): Promise<MergeResult> {
  const started = Date.now();
  const done = (outcome: MergeOutcome, gates: GateReport | null): MergeResult => ({ outcome, gates, ms: Math.max(0, Date.now() - started) });

  // Before anything touches the story branch: a commit on it would hide that it is merged.
  if (ctx.story.branch) {
    const merged = mergeCommitOf(ctx, ctx.story.branch);
    if (!merged.ok) return done({ kind: "integration-red", detail: merged.detail }, null);
    if (merged.commit) return done(finishMerged(ctx, ctx.story.branch, merged.commit, started), null);
  }

  // The review files are a view of the run's state: render them again and commit what differs (5.8, step 1).
  if (ctx.story.reviews.length) {
    const written = writeReviews(ctx.worktree, ctx.story, { base: ctx.run.integrationBranch, commit: ctx.commitReviews, message: `${ctx.story.id}: review round ${Math.max(...ctx.story.reviews.map((r) => r.round))}` });
    if (!written.ok) return done({ kind: "failed", detail: written.detail }, null);
  }

  const updated = updateBranch(ctx);
  if (updated) return done(updated, null);

  const gates = await runGates({
    story: ctx.story,
    worktree: ctx.worktree,
    base: ctx.run.integrationBranch,
    criteria: ctx.criteria,
    env: ctx.env,
    timeoutMs: ctx.gateTimeoutMs,
    logFile: ctx.gateLog,
    signal: ctx.signal,
    e2e: ctx.e2e,
    reuse: true,
    ownVerify: ctx.ownVerify,
  });
  if (ctx.signal.aborted) return done({ kind: "aborted" }, gates);
  if (!gates.ok) return done({ kind: "gates", report: gates }, gates);
  return done(integrate(ctx, gates, started), gates);
}
