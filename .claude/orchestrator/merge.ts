/**
 * The merge queue (plan 5.8, T08): one story in `merging` goes onto the integration branch. Serial for now – the
 * driver runs one story at a time, so there is no mutex yet.
 *
 *   1. update    the story branch takes in the integration branch (rebase; a merge when `mergedIn`, E18)
 *   2. gates     the five gates once more, on the updated branch
 *   3. merge     `git merge --no-ff` in the integration worktree; the tree must equal the story branch's tree
 *   4. books     status `done`, the backlog, the repo map, the checks – one commit `ST-NNN: done`
 *
 * Before the first step the review files are rendered again from the run's state (`reviews.ts`) and committed when they
 * differ. What is not here yet: the conflict round (T11) – a conflict is reported with its files,
 * the branch is left as it was, and the driver blocks the story. Nothing here repairs a red integration branch: a
 * merge whose tree differs or a bookkeeping call that fails is `integration-red`, and the run stops.
 *
 * Nothing throws for a git or a process failure; every outcome is a value.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { appendFlaky, type FlakyEntry } from "../lib/flaky.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import { FLAKY_LOG, runGates } from "./gates.ts";
import { writeReviews } from "./reviews.ts";
import type { CriterionEvidence, GateReport, RunState, StoryRun } from "./types.ts";

export type MergeOutcome =
  | { kind: "merged"; commit: string }
  /** The story branch conflicts with the integration branch. It is left as it was (the rebase or merge is aborted). */
  | { kind: "conflict"; files: string[] }
  /** The gates are red on the updated branch: the event `gates`. */
  | { kind: "gates"; report: GateReport }
  /** Updating the branch failed for another reason than a conflict. */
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
  /** The main checkout: the flaky log goes there when git ignores it (`artifacts.commitMetrics: false`). */
  root: string;
  run: Pick<RunState, "integrationBranch" | "integrationWorktree">;
  story: StoryRun;
  /** The story's worktree. */
  worktree: string;
  criteria: CriterionEvidence[];
  env: Record<string, string>;
  gateTimeoutMs: number;
  /** The log file of this gate run. */
  gateLog: string;
  e2e: boolean;
  /** `--no-tracker` for `story-status.ts`: the tracker is Jira, which the orchestrator does not write to. */
  noTracker: boolean;
  /** `artifacts.commitReviews`: the review files are committed (default); `false`: only written, git ignores them. */
  commitReviews: boolean;
  /** Lines of the check of the base that no story has logged yet – the first merge takes them along (5.8). */
  baseFlaky: FlakyEntry[];
  signal: AbortSignal;
}

const tail = (text: string, max = 1500): string => (text.length > max ? `…${text.slice(-max)}` : text).trim();

/** A script of the checkout, run as a process in `cwd` (E9): the integration worktree has its own copy. */
function script(cwd: string, path: string, args: string[], env: Record<string, string>): { ok: true } | { ok: false; detail: string } {
  const r = spawnSync(process.execPath, [join(cwd, path), ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
  if (r.error) return { ok: false, detail: `${path}: ${r.error.message}` };
  if (r.status !== 0) return { ok: false, detail: `${path} ${args.join(" ")} exited with ${r.status}: ${tail(`${r.stdout}${r.stderr}`)}` };
  return { ok: true };
}

/** Step 1. Null when the branch is up to date or has taken the integration branch in. */
function update(ctx: MergeContext): MergeOutcome | null {
  const { worktree, run, story } = ctx;
  if (git(worktree, ["merge-base", "--is-ancestor", run.integrationBranch, "HEAD"]).ok) return null;
  const merge = story.mergedIn;
  const r = merge ? git(worktree, ["merge", "--no-edit", run.integrationBranch]) : git(worktree, ["rebase", run.integrationBranch]);
  if (r.ok) return null;
  const conflicted = git(worktree, ["diff", "--name-only", "--diff-filter=U"]);
  const files = conflicted.ok ? lines(conflicted.stdout) : [];
  const detail = why(r);
  const aborted = merge ? git(worktree, ["merge", "--abort"]) : git(worktree, ["rebase", "--abort"]);
  if (!aborted.ok) return { kind: "failed", detail: `git ${merge ? "merge" : "rebase"} ${run.integrationBranch} failed (${tail(detail, 400)}) and could not be aborted: ${why(aborted)}` };
  if (files.length) return { kind: "conflict", files };
  return { kind: "failed", detail: `git ${merge ? "merge" : "rebase"} ${run.integrationBranch}: ${tail(detail, 600)}` };
}

/**
 * The lines for the flaky log: one per file the story's gates found flaky (the notes of the story, and the gate run of
 * this merge), then those of the base check. The log is the integration branch's – a story branch never has it.
 */
function flakyEntries(ctx: MergeContext, gates: GateReport): FlakyEntry[] {
  const fromNotes = ctx.story.notes.filter((n) => n.startsWith("flaky: ")).map((n) => n.slice("flaky: ".length));
  const files = [...new Set([...fromNotes, ...gates.flaky])];
  const at = new Date().toISOString();
  const commit = git(ctx.worktree, ["rev-parse", "HEAD"]);
  return [
    ...files.map((file) => ({ at, file, branch: ctx.story.branch, commit: commit.ok ? commit.stdout.trim() : null })),
    ...ctx.baseFlaky,
  ];
}

/** Steps 3 and 4 in the integration worktree. */
function integrate(ctx: MergeContext, gates: GateReport): MergeOutcome {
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
  const ours = git(where, ["rev-parse", "HEAD^{tree}"]);
  const theirs = git(where, ["rev-parse", `${branch}^{tree}`]);
  if (!mergeCommit.ok || !ours.ok || !theirs.ok) return red(`git rev-parse after the merge: ${why(!mergeCommit.ok ? mergeCommit : !ours.ok ? ours : theirs)}`);
  if (ours.stdout.trim() !== theirs.stdout.trim()) {
    return red(`the merge of ${branch} differs from the branch: tree ${ours.stdout.trim().slice(0, 12)} on ${run.integrationBranch}, ${theirs.stdout.trim().slice(0, 12)} on the branch – the green run no longer describes what was merged`);
  }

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
  const entries = flakyEntries(ctx, gates);
  if (entries.length) {
    try {
      // Ignored (`artifacts.commitMetrics: false`): the main checkout keeps it and nothing is committed for it.
      appendFlaky(git(where, ["check-ignore", "-q", FLAKY_LOG]).ok ? ctx.root : where, entries);
    } catch (error) {
      return red(`writing the flaky log: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const dirty = dirtyPaths(where);
  if (!dirty.ok) return red(dirty.detail);
  const added = git(where, ["add", "-A"]);
  if (!added.ok) return red(`git add: ${why(added)}`);
  const committed = git(where, ["commit", "-q", "-m", `${story.id}: done`]);
  if (!committed.ok) return red(`git commit ${story.id}: done – ${tail(why(committed), 600)}`);
  return { kind: "merged", commit: mergeCommit.stdout.trim() };
}

/** One story from `merging` to the integration branch, or the reason it did not get there. */
export async function mergeStory(ctx: MergeContext): Promise<MergeResult> {
  const started = Date.now();
  const done = (outcome: MergeOutcome, gates: GateReport | null): MergeResult => ({ outcome, gates, ms: Math.max(0, Date.now() - started) });

  // The review files are a view of the run's state: render them again and commit what differs (5.8, step 1).
  if (ctx.story.reviews.length) {
    const written = writeReviews(ctx.worktree, ctx.story, { base: ctx.run.integrationBranch, commit: ctx.commitReviews, message: `${ctx.story.id}: review round ${Math.max(...ctx.story.reviews.map((r) => r.round))}` });
    if (!written.ok) return done({ kind: "failed", detail: written.detail }, null);
  }

  const updated = update(ctx);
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
  });
  if (ctx.signal.aborted) return done({ kind: "aborted" }, gates);
  if (!gates.ok) return done({ kind: "gates", report: gates }, gates);
  return done(integrate(ctx, gates), gates);
}
