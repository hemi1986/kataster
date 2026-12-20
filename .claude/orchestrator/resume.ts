/**
 * `kataster staffellauf resume` and `kataster staffellauf retry` (plan T13): make a run ready so that the loop (`drive`) can go on with
 * it, and what `answers.ts` shares with them – whether the run's branch is merged, the integration worktree, the budget.
 *
 *   resume   a run that is `stopped`, or `running` with a dead driver. The worktrees are brought back to what the state
 *            says, per phase of each story under way (`repairStory`), and the event `resumed` is applied
 *   retry    one blocked story of a run is tried again without an answer (event `retry`)
 *
 * Both refuse before anything is changed when the integration branch is merged or gone, when a branch a story needs
 * is gone, when a story would go on although the cost budget is used up, and when a git that was killed left an
 * `index.lock` in a worktree they would commit in.
 *
 * Nothing here resets or cleans a worktree: what is in the way is stashed. The one exception is what a cut-off setup
 * left behind – a worktree and a branch with no commit but the story's start, so only setup output can be in them.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { OrchestratorConfig } from "./config.ts";
import { stepEnv, WORK_PHASES } from "./driver.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import { transition } from "./machine.ts";
import { abortMerge } from "./merge.ts";
import { writeQuestions } from "./questions.ts";
import { writeReviews } from "./reviews.ts";
import { spentUsd, stashLeftovers } from "./step.ts";
import { openStore, type Store } from "./store.ts";
import type { RunState, StoryRun } from "./types.ts";
import { type Outcome, prepareWorktree, probeBacklog, removeWorktree, runBase } from "./worktree.ts";

type Obj = Record<string, unknown>;

const fail = (detail: string): { ok: false; detail: string } => ({ ok: false, detail });
const refExists = (root: string, branch: string): boolean => git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]).ok;

// --------------------------------------------------------------------------
// Shared with `answers`
// --------------------------------------------------------------------------
/** Whether the run's integration branch is merged into its base branch (`runBase`), or gone. */
export function isMerged(root: string, run: RunState, profile: Obj, warnings: string[]): { ok: true; merged: boolean } | { ok: false; detail: string } {
  const main = runBase(run, profile);
  const remotes = git(root, ["remote"]);
  if (!remotes.ok) return fail(`git remote: ${why(remotes)}`);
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
    return fail(`cannot tell whether ${run.pr} is merged (gh pr view): ${viewed.error?.message ?? `${viewed.stdout}${viewed.stderr}`.trim()}`);
  }
  try {
    return { ok: true, merged: (JSON.parse(viewed.stdout) as { state?: unknown }).state === "MERGED" };
  } catch {
    return fail(`gh pr view printed no JSON: ${viewed.stdout.slice(0, 300)}`);
  }
}

/**
 * Why a story may not go on for money, or null. `command` is the command that was asked for, `outcome` what did not
 * happen because of the refusal.
 */
export function budgetRefusal(run: RunState, limit: number | null, command: string, outcome: string): string | null {
  const spent = spentUsd(run);
  if (limit === null || spent < limit) return null;
  return `the cost budget of run ${run.run} is used up: $${spent.toFixed(2)} of $${limit.toFixed(2)} – ${outcome}. Give the whole run a higher limit: ${command} --budget-usd <n>`;
}

/** `git worktree add` of an existing branch, made ready to work in. A worktree that cannot be prepared is taken away again. */
function addWorktree(root: string, path: string, branch: string, config: OrchestratorConfig, profile: Obj, env?: Record<string, string>): Outcome {
  // A worktree whose directory somebody removed is still registered and keeps `add` from working.
  git(root, ["worktree", "remove", "--force", "--force", path]);
  const added = git(root, ["worktree", "add", path, branch]);
  if (!added.ok) return fail(`git worktree add ${path}: ${why(added)}`);
  const prepared = prepareWorktree({ root, worktree: path, config, profile, env });
  if (prepared.ok) return prepared;
  git(root, ["worktree", "remove", "--force", path]);
  return prepared;
}

/** The integration worktree of a run that goes on; added again for its branch when it is gone. */
export function ensureIntegration(root: string, run: RunState, config: OrchestratorConfig, profile: Obj): Outcome {
  const where = run.integrationWorktree;
  // Without `yaml` no script of the checkout runs: the preparation was cut off.
  if (existsSync(join(where, ".claude", "node_modules", "yaml"))) return { ok: true };
  if (!existsSync(where)) {
    const added = addWorktree(root, where, run.integrationBranch, config, profile);
    return added.ok ? added : fail(`integration worktree: ${added.detail}`);
  }
  const prepared = prepareWorktree({ root, worktree: where, config, profile });
  return prepared.ok ? prepared : fail(`integration worktree: ${prepared.detail}`);
}

// --------------------------------------------------------------------------
// Worktrees
// --------------------------------------------------------------------------
export interface ResumeOptions {
  root: string;
  config: OrchestratorConfig;
  profile: Obj;
  now: () => Date;
  run: RunState;
  /** `--budget-usd`: the cost limit of the whole run. */
  budgetUsd?: number;
  /** `--max-stories`: the story limit of the whole run. */
  maxStories?: number;
}

export type Resumed = { ok: true; state: RunState; store: Store; warnings: string[] } | { ok: false; detail: string };

/** A story's worktree lies beside the integration worktree (E8). */
const storyPath = (run: RunState, id: string): string => join(dirname(run.integrationWorktree), id.toLowerCase());

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return resolve(path);
    }
  }
};

/** Every registered worktree: its path and the branch it has checked out (null when detached). */
function worktreeList(root: string): { path: string; branch: string | null }[] {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  const out: { path: string; branch: string | null }[] = [];
  for (const line of r.ok ? r.stdout.split("\n") : []) {
    if (line.startsWith("worktree ")) out.push({ path: line.slice("worktree ".length), branch: null });
    else if (line.startsWith("branch refs/heads/") && out.length) out[out.length - 1].branch = line.slice("branch refs/heads/".length);
  }
  return out;
}

/** Aborts a rebase and a merge that stand in a worktree. */
function abortStanding(worktree: string): Outcome {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    const path = git(worktree, ["rev-parse", "--git-path", dir]);
    if (path.ok && existsSync(resolve(worktree, path.stdout.trim()))) {
      const aborted = git(worktree, ["rebase", "--abort"]);
      if (!aborted.ok) return fail(`git rebase --abort in ${worktree}: ${why(aborted)}`);
      break;
    }
  }
  const merge = abortMerge(worktree);
  return merge.ok ? merge : fail(`git merge --abort in ${worktree}: ${merge.detail}`);
}

/** The integration worktree as the loop needs it: there, no merge under way, clean – what is in it is stashed. */
function repairIntegration(opts: ResumeOptions, warnings: string[]): Outcome {
  const { root, run, config, profile } = opts;
  const where = run.integrationWorktree;
  const there = ensureIntegration(root, run, config, profile);
  if (!there.ok) return there;
  const merge = abortMerge(where);
  if (!merge.ok) return fail(`git merge --abort in ${where}: ${merge.detail}`);
  const dirty = dirtyPaths(where);
  if (!dirty.ok) return fail(dirty.detail);
  if (!dirty.paths.length) return { ok: true };
  const message = `kataster ${run.run} resume: integration worktree`;
  const stashed = git(where, ["stash", "push", "--include-untracked", "-m", message]);
  if (!stashed.ok) return fail(`the integration worktree ${where} is not clean and cannot be stashed: ${why(stashed)}`);
  warnings.push(`the integration worktree was not clean (${dirty.paths.slice(0, 5).join(", ")}${dirty.paths.length > 5 ? ", …" : ""}) – stashed as '${message}'`);
  return { ok: true };
}

/**
 * What a setup that was cut off left behind: the worktree `<id>` and the story's branch, both unknown to the state. With
 * no commit but the story's `start` they hold nothing but setup output and go; the normal setup runs afterwards. A
 * branch with work of its own and no worktree of this run is from before: the setup renames it, as always.
 */
function clearSetupLeftovers(opts: ResumeOptions, id: string, branch: string | null): Outcome {
  const { root, run } = opts;
  const path = storyPath(run, id);
  const list = worktreeList(root);
  const name = branch ?? list.find((w) => real(w.path) === real(path))?.branch ?? null;
  const hasBranch = name !== null && refExists(root, name);
  const hasWorktree = existsSync(path);

  const workBeyond = (cwd: string, ref: string): string[] | null => {
    const log = git(cwd, ["log", "--format=%s", `refs/heads/${run.integrationBranch}..${ref}`]);
    if (!log.ok) return null;
    const subjects = lines(log.stdout);
    return subjects.length === 0 || (subjects.length === 1 && subjects[0] === `${id}: start`) ? null : subjects;
  };
  const ofBranch = hasBranch ? workBeyond(root, `refs/heads/${name}`) : null;
  if (hasWorktree) {
    const work = workBeyond(path, "HEAD") ?? ofBranch;
    if (work) return fail(`${id} was not started yet, but ${path}${name ? ` (branch '${name}')` : ""} holds commits of its own: ${work.slice(0, 3).join(" · ")} – move them away, then try again`);
  }
  if (hasWorktree || list.some((w) => real(w.path) === real(path))) {
    const removed = git(root, ["worktree", "remove", "--force", "--force", path]);
    if (!removed.ok) return fail(`the leftover of the setup of ${id} cannot be removed: git worktree remove ${path}: ${why(removed)}`);
  }
  if (!hasBranch || ofBranch) return { ok: true };
  // Checked out somewhere else: the setup says so, nothing is deleted under it.
  if (worktreeList(root).some((w) => w.branch === name)) return { ok: true };
  const deleted = git(root, ["branch", "-D", name]);
  return deleted.ok ? { ok: true } : fail(`git branch -D ${name}: ${why(deleted)}`);
}

/** The branch a story that is not started yet will get, as the backlog of the integration branch names it. */
function plannedBranch(run: RunState, id: string): string | null {
  const probed = probeBacklog(run.integrationWorktree);
  return (probed.ok && probed.entries.find((e) => e.id === id)?.branch) || null;
}

/** A story that has a branch can only go on while the branch is there. */
function lostBranch(root: string, story: StoryRun): string | null {
  if (story.branch === null || story.worktree === null || existsSync(story.worktree) || refExists(root, story.branch)) return null;
  return `the worktree of ${story.id} (${story.worktree}) and its branch '${story.branch}' are both gone – there is nothing to go on with`;
}

/** A git that was killed leaves `index.lock` behind, and every commit after it fails. Why the run may not go on, or null. */
function leftLock(worktrees: (string | null)[]): string | null {
  for (const worktree of worktrees) {
    if (worktree === null || !existsSync(worktree)) continue;
    const path = git(worktree, ["rev-parse", "--git-path", "index.lock"]);
    if (!path.ok) continue;
    const lock = resolve(worktree, path.stdout.trim());
    if (existsSync(lock)) {
      return `${lock} exists – a git that was cut off left the lock behind, and nothing can be committed there. Make sure no git is at work in ${worktree}, then delete the file and call the command again`;
    }
  }
  return null;
}

/** The story's worktree again, when somebody removed it. */
function restoreStoryWorktree(opts: ResumeOptions, story: StoryRun): Outcome {
  if (story.worktree === null || story.branch === null || existsSync(story.worktree)) return { ok: true };
  const added = addWorktree(opts.root, story.worktree, story.branch, opts.config, opts.profile, stepEnv(opts.run.run, story.id, story.slot));
  return added.ok ? added : fail(`worktree of ${story.id}: ${added.detail}`);
}

/** A story under way, per phase: what the cut-off work left in its worktree. Returns a line for the story's notes. */
function repairStory(opts: ResumeOptions, story: StoryRun, warnings: string[]): { ok: true; note: string | null } | { ok: false; detail: string } {
  const worktree = story.worktree;
  if (worktree === null) return { ok: true, note: null };
  const restored = restoreStoryWorktree(opts, story);
  if (!restored.ok) return restored;
  switch (story.phase) {
    case "implementing": {
      // A crash right after a review that asked for fixes: the files of that round are not written yet. The builder's
      // tree stays as it is, and so does a conflict's merge.
      if (story.order.kind !== "findings" || git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) break;
      const commit = (opts.profile.artifacts as Obj | undefined)?.commitReviews !== false;
      const round = Math.max(0, ...story.reviews.map((r) => r.round));
      const written = writeReviews(worktree, story, { base: opts.run.integrationBranch, commit, message: `${story.id}: review round ${round}` });
      if (!written.ok) warnings.push(`${story.id}: the review files were not written: ${written.detail}`);
      break;
    }
    case "reviewing":
      return { ok: true, note: stashLeftovers(worktree, opts.run.run, story.id, story.pendingReviewers[0] ?? "review") };
    case "merging": {
      const aborted = abortStanding(worktree);
      if (!aborted.ok) return aborted;
      return { ok: true, note: stashLeftovers(worktree, opts.run.run, story.id, "merge") };
    }
    default:
      break;
  }
  return { ok: true, note: null };
}

/** Why the run's branch takes no more work, or null. */
function closed(opts: ResumeOptions, warnings: string[]): string | null {
  const merged = isMerged(opts.root, opts.run, opts.profile, warnings);
  if (!merged.ok) return merged.detail;
  return merged.merged
    ? `the integration branch ${opts.run.integrationBranch} of run ${opts.run.run} is merged or gone – nothing is changed; start a new run with \`kataster staffellauf\``
    : null;
}

const working = (run: RunState): StoryRun[] => Object.values(run.stories).filter((s) => WORK_PHASES.includes(s.phase));

// --------------------------------------------------------------------------
// resume
// --------------------------------------------------------------------------
export function resumeRun(opts: ResumeOptions): Resumed {
  const { root, run, now } = opts;
  const warnings: string[] = [];
  if (run.status === "finished") return fail(`run ${run.run} is finished – \`kataster staffellauf answers ${run.run}\` or \`kataster staffellauf retry ST-NNN\` continue blocked stories, \`kataster staffellauf\` starts a new run`);
  const merged = closed(opts, warnings);
  if (merged) return fail(merged);
  const under = working(run);
  const budget = opts.budgetUsd ?? run.limits.budgetUsd;
  if (under.length) {
    const refused = budgetRefusal(run, budget, `kataster staffellauf resume ${run.run}`, "nothing is changed");
    if (refused) return fail(refused);
  }
  for (const story of under) {
    const lost = lostBranch(root, story);
    if (lost) return fail(lost);
  }
  const locked = leftLock([run.integrationWorktree, ...under.map((s) => s.worktree)]);
  if (locked) return fail(locked);

  const integration = repairIntegration(opts, warnings);
  if (!integration.ok) return integration;

  const notes = new Map<string, string>();
  for (const story of Object.values(run.stories)) {
    if (story.phase === "planned") {
      const cleared = clearSetupLeftovers(opts, story.id, plannedBranch(run, story.id));
      if (!cleared.ok) return cleared;
    } else if (story.phase === "blocked") {
      if (story.worktree === null || !existsSync(story.worktree)) continue;
      // A crash between the block and the abort leaves the merge standing.
      const aborted = abortMerge(story.worktree);
      if (!aborted.ok) warnings.push(`${story.id}: the merge in ${story.worktree} could not be aborted: ${aborted.detail}`);
    } else if (story.phase === "done") {
      const left = storyPath(run, story.id);
      if (!existsSync(left)) continue;
      const removed = removeWorktree(root, left);
      if (!removed.ok) warnings.push(`the worktree ${left} stays: ${removed.detail}`);
    } else {
      const repaired = repairStory(opts, story, warnings);
      if (!repaired.ok) return repaired;
      if (repaired.note) notes.set(story.id, repaired.note);
    }
  }

  const store = openStore(root, run.run);
  const at = now().toISOString();
  const state = store.update((st) => {
    st.status = "running";
    st.stop = null;
    st.limits.budgetUsd = budget;
    st.limits.maxStories = opts.maxStories ?? st.limits.maxStories;
    for (const s of working(st)) {
      const story = transition(s, { type: "resumed" }, st.limits, at);
      const note = notes.get(story.id);
      if (note && !story.notes.includes(note)) story.notes.push(note);
      st.stories[story.id] = story;
    }
    return st;
  });
  store.log({ type: "resume" });
  for (const s of working(state)) store.log({ type: "event", story: s.id, event: "resumed", phase: s.phase });
  return { ok: true, state, store, warnings };
}

// --------------------------------------------------------------------------
// retry
// --------------------------------------------------------------------------
/** The question the orchestrator asked about this block is answered by the retry: it must not stay open. */
function closeQuestions(opts: ResumeOptions, store: Store, state: RunState, id: string): string[] {
  if (!store.readQuestions()) return [];
  const at = opts.now().toISOString();
  store.updateQuestions((s) => ({
    ...s,
    questions: s.questions.map((q) => (q.story === id && q.source === "orchestrator" && q.appliedAt === null ? { ...q, answer: "kataster staffellauf retry", appliedAt: at } : q)),
  }));
  return writeQuestions(opts.root, store, state, opts.now())?.warnings ?? [];
}

export function retryStory(opts: ResumeOptions & { story: string }): Resumed {
  const { root, run, now, story: id } = opts;
  const warnings: string[] = [];
  const story = run.stories[id];
  if (!story || story.phase !== "blocked") return fail(`${id} is not blocked in run ${run.run}`);
  const kind = story.blocked!.kind;
  if (kind === "question") return fail(`${id} waits for an answer: answer it and run \`kataster staffellauf answers ${run.run}\``);
  if (kind === "spec") return fail(`${id} is blocked as \`spec\`: rework it with /review-stories and start a new run`);
  const half = working(run);
  if (half.length) return fail(`run ${run.run} is in the middle of ${half.map((s) => s.id).join(", ")} – \`kataster staffellauf resume ${run.run}\` first`);
  const merged = closed(opts, warnings);
  if (merged) return fail(merged);
  const budget = opts.budgetUsd ?? run.limits.budgetUsd;
  const refused = budgetRefusal(run, budget, `kataster staffellauf retry ${id}`, "nothing is changed");
  if (refused) return fail(refused);
  const lost = lostBranch(root, story);
  if (lost) return fail(lost);
  const locked = leftLock([run.integrationWorktree, story.worktree]);
  if (locked) return fail(locked);

  const integration = repairIntegration(opts, warnings);
  if (!integration.ok) return integration;
  let note: string | null = null;
  if (story.branch === null) {
    const cleared = clearSetupLeftovers(opts, id, plannedBranch(run, id));
    if (!cleared.ok) return cleared;
  } else {
    const restored = restoreStoryWorktree(opts, story);
    if (!restored.ok) return restored;
    if (story.worktree !== null) {
      const aborted = abortStanding(story.worktree);
      if (!aborted.ok) return aborted;
      // A story that goes straight to the merge needs a clean tree; a builder sees what is in it and decides itself.
      if (transition(story, { type: "retry" }, run.limits, now().toISOString()).phase === "merging") {
        note = stashLeftovers(story.worktree, run.run, id, "merge");
      }
    }
  }

  const store = openStore(root, run.run);
  const at = now().toISOString();
  const state = store.update((st) => {
    const next = transition(st.stories[id], { type: "retry" }, st.limits, at);
    if (note && !next.notes.includes(note)) next.notes.push(note);
    st.stories[id] = next;
    st.status = "running";
    st.stop = null;
    st.consecutiveBlocked = 0;
    st.limits.budgetUsd = budget;
    st.limits.maxStories = opts.maxStories ?? st.limits.maxStories;
    return st;
  });
  store.log({ type: "event", story: id, event: "retry", phase: state.stories[id].phase });
  warnings.push(...closeQuestions(opts, store, state, id));
  return { ok: true, state, store, warnings };
}
