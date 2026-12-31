/**
 * Worktrees of a run (plan E8, T04): one for the integration branch, one per story, outside the repository – the
 * main checkout is never switched, never reset and keeps its index. Nothing is deleted: a branch that is in the way is
 * renamed, a worktree that cannot be removed without `--force` stays.
 *
 * Every function returns `{ ok: true, … }` or `{ ok: false, detail }`; the caller turns a failure into the event
 * `setup-failed` (a story) or into a stop (the integration worktree). Nothing here throws for a git or a setup failure.
 *
 * The facts about a worktree come from a process in that worktree (`probe.ts`, E9): `probeBacklog` and `probeStory`
 * start it and parse its JSON.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { runName } from "../lib/marathon.ts";
import { isStoryPathOf } from "../lib/story-path.ts";
import type { OrchestratorConfig } from "./config.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import type { BacklogEntry, ProjectCommands, RehearsalProbe, RunState, StoryProbe } from "./types.ts";

type Obj = Record<string, unknown>;
export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; detail: string };

/** The branch prefix of a new run; runs from before the rename (T16b) live on `marathon/<run>` and are resumed there. */
export const RUN_PREFIX = "staffellauf";
export const OLD_RUN_PREFIXES = ["marathon"];
export const RUN_BRANCH_PREFIXES = [RUN_PREFIX, ...OLD_RUN_PREFIXES];

const fail = (detail: string): { ok: false; detail: string } => ({ ok: false, detail });
const tail = (text: string, max = 2000): string => (text.length > max ? `…${text.slice(-max)}` : text).trim();

// --------------------------------------------------------------------------
// Where things are
// --------------------------------------------------------------------------
/** `<parent>/.<repo>-worktrees/<run>`, or `worktree.root` (relative to the repository) with `<run>` below it. */
export function runWorktrees(root: string, run: string, config: Pick<OrchestratorConfig, "worktree">): string {
  const base = config.worktree.root ? resolve(root, config.worktree.root) : join(dirname(root), `.${basename(root)}-worktrees`);
  return join(base, run);
}

/** `repo.defaultBranch` of the profile, `main` when it names none. */
export function defaultBranch(profile: Obj): string {
  const repo = profile.repo;
  const name = repo !== null && typeof repo === "object" ? (repo as Obj).defaultBranch : undefined;
  return typeof name === "string" && name.trim() ? name.trim() : "main";
}

/**
 * The branch a run is cut from and whose pull request it opens against: `baseBranch` of its state (`--base`), else the
 * default branch – a state written before `--base` existed has none.
 */
export function runBase(run: Pick<RunState, "baseBranch">, profile: Obj): string {
  return run.baseBranch ?? defaultBranch(profile);
}

/** Branch → path of every worktree that has the branch checked out (the main checkout included). */
export function checkedOut(root: string): Map<string, string> | null {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return null;
  const out = new Map<string, string>();
  let path = "";
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/")) out.set(line.slice("branch refs/heads/".length), path);
  }
  return out;
}

const refExists = (cwd: string, ref: string): boolean => git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok;

// --------------------------------------------------------------------------
// The integration worktree
// --------------------------------------------------------------------------
export interface IntegrationOptions {
  root: string;
  config: Pick<OrchestratorConfig, "worktree">;
  profile: Obj;
  now: Date;
  /** `--base`: the branch to cut the run from; the default branch when it is not given. */
  baseBranch?: string;
}

export interface Integration {
  run: string;
  /** `staffellauf/<date>`, with `-2` for a second run of the day. */
  branch: string;
  worktree: string;
  /** The ref the run is cut from: `origin/<base branch>`, or the local base branch without a remote. */
  base: string;
  /** The branch the run is cut from and its pull request targets: `baseBranch`, else the default branch. */
  baseBranch: string;
  baseCommit: string;
  warnings: string[];
}

/**
 * The integration branch and its worktree. The base branch is `baseBranch` (`--base`), else the default branch; the run
 * is cut from `origin/<base branch>` after `git fetch origin <base branch>`, and a repository without `origin` starts from
 * the local branch. A fetch that fails falls back to the `origin/<base branch>` that is already there, with a warning – a
 * run offline is better than none, but the user is told.
 */
export function createIntegration(opts: IntegrationOptions): Outcome<Integration> {
  const { root } = opts;
  const main = opts.baseBranch ?? defaultBranch(opts.profile);
  const missing = opts.baseBranch === undefined ? `the default branch '${main}' does not exist (repo.defaultBranch in .claude/project.json)` : `the base branch '${main}' does not exist (--base)`;
  const warnings: string[] = [];

  const remotes = git(root, ["remote"]);
  if (!remotes.ok) return fail(`git remote: ${why(remotes)}`);
  let base: string;
  if (lines(remotes.stdout).includes("origin")) {
    const fetched = git(root, ["fetch", "origin", main]);
    if (!fetched.ok) warnings.push(`git fetch origin ${main} failed – the run starts from the last fetched state: ${tail(why(fetched), 300)}`);
    if (refExists(root, `refs/remotes/origin/${main}`)) base = `origin/${main}`;
    else if (refExists(root, `refs/heads/${main}`)) {
      base = main;
      // The pull request at the end targets this branch, and only origin can take one.
      warnings.push(`origin/${main} does not exist – the run starts from the local branch '${main}'; push '${main}' before the run ends, its pull request needs the branch on origin`);
    } else return fail(`${missing}: neither origin/${main} nor a local branch '${main}' exists`);
  } else {
    if (!refExists(root, `refs/heads/${main}`)) return fail(missing);
    base = main;
  }
  const baseCommit = git(root, ["rev-parse", "--verify", `${base}^{commit}`]);
  if (!baseCommit.ok) return fail(`git rev-parse ${base}: ${why(baseCommit)}`);

  // A run name is taken under either prefix: a run from before the upgrade lives on `marathon/<run>` and keeps its
  // state, questions document and worktrees under that run ID.
  const taken = (branch: string): boolean => {
    const name = branch.slice(branch.indexOf("/") + 1);
    return (
      RUN_BRANCH_PREFIXES.some((prefix) => refExists(root, `refs/heads/${prefix}/${name}`) || refExists(root, `refs/remotes/origin/${prefix}/${name}`)) ||
      existsSync(runWorktrees(root, name, opts.config))
    );
  };
  const { run, branch } = runName(opts.now, taken, RUN_PREFIX);
  const worktree = join(runWorktrees(root, run, opts.config), "integration");
  mkdirSync(dirname(worktree), { recursive: true });
  // `--no-track`: a branch cut from `origin/main` would otherwise track it and look like a branch to pull.
  const added = git(root, ["worktree", "add", "--no-track", "-b", branch, worktree, base]);
  if (!added.ok) return fail(`git worktree add ${worktree}: ${why(added)}`);
  return { ok: true, run, branch, worktree, base, baseBranch: main, baseCommit: baseCommit.stdout.trim(), warnings };
}

/**
 * Takes back what `createIntegration` just made, for a run that does not start: the worktree, its branch and the run's
 * directory. The branch goes only while it still stands on the base commit, so no commit can be lost.
 */
export function dropIntegration(root: string, made: Pick<Integration, "worktree" | "branch" | "baseCommit">): Outcome {
  const removed = removeWorktree(root, made.worktree);
  if (!removed.ok) return fail(`the worktree ${made.worktree} is left: ${removed.detail}`);
  const branch = git(root, ["update-ref", "-d", `refs/heads/${made.branch}`, made.baseCommit]);
  if (!branch.ok) return fail(`the branch ${made.branch} is left: ${why(branch)}`);
  try {
    rmdirSync(dirname(made.worktree));
  } catch {
    // Not empty: something else lies there, and it stays.
  }
  return { ok: true };
}

// --------------------------------------------------------------------------
// A story's worktree
// --------------------------------------------------------------------------
export interface StoryWorktreeOptions {
  root: string;
  run: Pick<RunState, "run" | "integrationBranch" | "integrationWorktree">;
  story: { id: string; branch: string };
}

export interface StoryWorktree {
  branch: string;
  worktree: string;
  /** The branch the story had before, when it was in the way and has been renamed. */
  renamedTo: string | null;
}

/**
 * `<run's worktrees>/<st-nnn>` on the story's branch, cut from the integration branch. A branch of that name that
 * already exists is
 *   - reused when it has no commit of its own (it is moved to the integration branch, nothing is lost), or
 *   - renamed to `kataster/<run>/<branch>` and cut anew when it has work – the work stays under the new name.
 * A branch another worktree has checked out is neither reused nor renamed: that would switch that worktree.
 */
export function createStoryWorktree(opts: StoryWorktreeOptions): Outcome<StoryWorktree> {
  const { root, run, story } = opts;
  const worktree = join(dirname(run.integrationWorktree), story.id.toLowerCase());
  if (existsSync(worktree)) return fail(`${worktree} exists already`);
  const ref = `refs/heads/${story.branch}`;
  let renamedTo: string | null = null;
  let flag = "-b";

  if (refExists(root, ref)) {
    const where = checkedOut(root);
    if (!where) return fail("git worktree list failed");
    const elsewhere = where.get(story.branch);
    if (elsewhere) return fail(`branch '${story.branch}' is checked out in ${elsewhere}`);
    if (git(root, ["merge-base", "--is-ancestor", ref, `refs/heads/${run.integrationBranch}`]).ok) {
      flag = "-B";
    } else {
      renamedTo = `kataster/${run.run}/${story.branch}`;
      if (refExists(root, `refs/heads/${renamedTo}`)) return fail(`branch '${story.branch}' has commits of its own and '${renamedTo}' exists already`);
      const moved = git(root, ["branch", "-m", story.branch, renamedTo]);
      if (!moved.ok) return fail(`git branch -m ${story.branch} ${renamedTo}: ${why(moved)}`);
    }
  }
  const added = git(root, ["worktree", "add", "--no-track", flag, story.branch, worktree, run.integrationBranch]);
  if (!added.ok) {
    return fail(`git worktree add ${worktree}: ${why(added)}${renamedTo ? ` (the branch '${story.branch}' was renamed to '${renamedTo}' before)` : ""}`);
  }
  return { ok: true, branch: story.branch, worktree, renamedTo };
}

// --------------------------------------------------------------------------
// Making a worktree ready to work in
// --------------------------------------------------------------------------
const YAML_DIR = join(".claude", "node_modules", "yaml");

/** `worktree.setup`; when it is not set `commands.install`, if the worktree has a `package.json`. */
export function setupCommands(config: Pick<OrchestratorConfig, "worktree">, profile: Obj, worktree: string): string[] {
  if (config.worktree.setup !== null) return config.worktree.setup;
  const commands = profile.commands;
  const install = commands !== null && typeof commands === "object" ? (commands as Obj).install : undefined;
  return typeof install === "string" && install.trim() && existsSync(join(worktree, "package.json")) ? [install.trim()] : [];
}

export interface PrepareOptions {
  /** The main checkout: where `.claude/node_modules/yaml` and `worktree.copy` come from. */
  root: string;
  worktree: string;
  config: Pick<OrchestratorConfig, "worktree" | "limits">;
  profile: Obj;
  env?: Record<string, string>;
}

/** Step 1 of `prepareWorktree`: `.claude/node_modules/yaml` and the `worktree.copy` files go into the worktree. */
function copyInto(opts: PrepareOptions): Outcome {
  const { root, worktree, config } = opts;
  const yaml = join(root, YAML_DIR);
  if (!existsSync(yaml)) return fail(`${yaml} is missing – run \`npm install --prefix .claude\``);
  try {
    cpSync(yaml, join(worktree, YAML_DIR), { recursive: true, dereference: true });
    for (const file of config.worktree.copy) {
      if (isAbsolute(file) || file.split(/[\\/]/).includes("..")) return fail(`worktree.copy: '${file}' is not a path inside the repository`);
      const from = join(root, file);
      if (!existsSync(from)) return fail(`worktree.copy: '${file}' does not exist in ${root}`);
      cpSync(from, join(worktree, file), { recursive: true, dereference: true });
    }
  } catch (error) {
    return fail(`copying into ${worktree}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { ok: true };
}

/** What a failed setup command says: the reason, and the end of its output (stdout, then stderr). */
const setupFailure = (command: string, reason: string, stdout: string, stderr: string): Outcome =>
  fail(`setup '${command}' failed (${reason}): ${tail(`${stdout}${stderr}`)}`);

/** The last step: a tree that is not clean after the setup – a setup that rewrote a lock file – is a failure, with the files. */
function cleanAfterSetup(worktree: string): Outcome {
  const dirty = dirtyPaths(worktree);
  if (!dirty.ok) return fail(dirty.detail);
  if (dirty.paths.length) return fail(`the worktree is not clean after setup: ${dirty.paths.slice(0, 20).join(", ")}${dirty.paths.length > 20 ? ", …" : ""}`);
  return { ok: true };
}

/**
 * `.claude/node_modules/yaml` and the `worktree.copy` files are copied (no symlink – `.claude/node_modules/` in
 * `.gitignore` matches a directory, a link would make the tree dirty), then `worktree.setup` runs, each command with
 * the gate timeout. A tree that is not clean afterwards – a setup that rewrote a lock file – is a failure, with the files.
 *
 * This one blocks the process while a command runs: right for the integration worktree, `resume` and `answers`, where
 * nothing else is at work. The driver sets a story up with `prepareWorktreeAsync`, so the stories that run meanwhile go on.
 */
export function prepareWorktree(opts: PrepareOptions): Outcome {
  const { worktree, config } = opts;
  const copied = copyInto(opts);
  if (!copied.ok) return copied;

  for (const command of setupCommands(config, opts.profile, worktree)) {
    const r = spawnSync(command, {
      cwd: worktree,
      shell: true,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: config.limits.gateTimeoutMinutes * 60_000,
      env: { ...process.env, ...opts.env },
    });
    if (r.error || r.status !== 0) return setupFailure(command, r.error ? r.error.message : `exit ${r.status}`, r.stdout ?? "", r.stderr ?? "");
  }
  return cleanAfterSetup(worktree);
}

/**
 * `prepareWorktree` with the setup commands as asynchronous child processes (T16): an `npm install` of one story does not
 * stop the others. The same shell, directory, environment, timeout and message. The child is not detached: Ctrl+C reaches
 * it with the rest of the process group, as it reached the blocking one – the failure that follows is the driver's to
 * judge (`brokenByInterrupt`).
 */
export async function prepareWorktreeAsync(opts: PrepareOptions): Promise<Outcome> {
  const { worktree, config } = opts;
  const copied = copyInto(opts);
  if (!copied.ok) return copied;

  for (const command of setupCommands(config, opts.profile, worktree)) {
    const ended = await new Promise<{ reason: string | null; stdout: string; stderr: string }>((done) => {
      let stdout = "";
      let stderr = "";
      let finished = false;
      const end = (reason: string | null): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        done({ reason, stdout, stderr });
      };
      const child = spawn(command, { cwd: worktree, shell: true, env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
      // The end of the output is what counts (`tail`); the same room `spawnSync` gave it.
      const keep = (text: string, chunk: Buffer): string => (text + chunk.toString("utf8")).slice(-4 * 1024 * 1024);
      child.stdout.on("data", (chunk: Buffer) => (stdout = keep(stdout, chunk)));
      child.stderr.on("data", (chunk: Buffer) => (stderr = keep(stderr, chunk)));
      // What `spawnSync` called ETIMEDOUT: the shell is ended, and its output is the failure's.
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        end("spawnSync /bin/sh ETIMEDOUT");
      }, config.limits.gateTimeoutMinutes * 60_000);
      child.on("error", (error) => end(error.message));
      child.on("close", (code, signal) => end(code === 0 ? null : `exit ${code ?? signal}`));
    });
    if (ended.reason !== null) return setupFailure(command, ended.reason, ended.stdout, ended.stderr);
  }
  return cleanAfterSetup(worktree);
}

/** The story status commit: `in-progress` on the story branch only, and nothing but the story file in it. */
export function markStarted(worktree: string, id: string, env: Record<string, string> = {}): Outcome {
  const script = join(worktree, ".claude", "skills", "implement", "scripts", "story-status.ts");
  const r = spawnSync(process.execPath, [script, id, "in-progress", "--no-tracker"], { cwd: worktree, encoding: "utf8", env: { ...process.env, ...env } });
  if (r.error || r.status !== 0) return fail(`story-status.ts ${id} in-progress failed: ${tail(`${r.stdout ?? ""}${r.stderr ?? ""}`)}`);

  // `story-status.ts` renders the backlog; it stays as the integration branch has it.
  for (const generated of ["docs/stories/BACKLOG.md", "docs/stories/DONE.md"]) {
    if (git(worktree, ["cat-file", "-e", `HEAD:${generated}`]).ok) git(worktree, ["checkout", "HEAD", "--", generated]);
    else rmSync(join(worktree, generated), { force: true });
  }
  const dirty = dirtyPaths(worktree);
  if (!dirty.ok) return fail(dirty.detail);
  const file = dirty.paths.find((p) => isStoryPathOf(p, id));
  if (!file || dirty.paths.length !== 1) return fail(`setting ${id} to in-progress changed ${dirty.paths.join(", ") || "nothing"}, expected only its story file`);
  const added = git(worktree, ["add", "--", file]);
  if (!added.ok) return fail(`git add ${file}: ${why(added)}`);
  const committed = git(worktree, ["commit", "-m", `${id}: start`, "--", file]);
  if (!committed.ok) return fail(`git commit: ${why(committed)}`);
  return { ok: true };
}

// --------------------------------------------------------------------------
// Removing
// --------------------------------------------------------------------------
/** `git worktree remove` without `--force`: a worktree with an untracked or changed file stays, and the reason is returned. */
export function removeWorktree(root: string, worktree: string): Outcome {
  const r = git(root, ["worktree", "remove", worktree]);
  return r.ok ? { ok: true } : fail(why(r));
}

// --------------------------------------------------------------------------
// Probing – the facts come from a process in the worktree (E9)
// --------------------------------------------------------------------------
function probe<T>(worktree: string, args: string[]): Outcome<{ value: T }> {
  const script = join(worktree, ".claude", "orchestrator", "probe.ts");
  const r = spawnSync(process.execPath, [script, ...args], { cwd: worktree, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return fail(`probe ${args.join(" ")}: ${r.error.message}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return fail(`probe ${args.join(" ")} printed no JSON (exit ${r.status}): ${tail(`${r.stdout}${r.stderr}`, 500)}`);
  }
  const error = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Obj).error : undefined;
  if (r.status !== 0 || typeof error === "string") return fail(`probe ${args.join(" ")}: ${typeof error === "string" ? error : `exit ${r.status}`}`);
  return { ok: true, value: parsed as T };
}

/** The `ready` stories of the checkout in backlog order. */
export function probeBacklog(worktree: string): Outcome<{ entries: BacklogEntry[] }> {
  const r = probe<BacklogEntry[]>(worktree, ["backlog"]);
  return r.ok ? { ok: true, entries: r.value } : r;
}

/** What the rehearsal of a run needs: the ready stories, every story's status and the open hotspots (`probe.ts rehearsal`). */
export function probeRehearsal(worktree: string): Outcome<{ probe: RehearsalProbe }> {
  const r = probe<RehearsalProbe>(worktree, ["rehearsal"]);
  return r.ok ? { ok: true, probe: r.value } : r;
}

/** The commands of the worktree's project profile that a builder runs. */
export function probeCommands(worktree: string): Outcome<{ commands: ProjectCommands }> {
  const r = probe<ProjectCommands>(worktree, ["commands"]);
  return r.ok ? { ok: true, commands: r.value } : r;
}

export function probeStory(worktree: string, id: string): Outcome<{ story: StoryProbe }> {
  const r = probe<StoryProbe>(worktree, ["story", id]);
  return r.ok ? { ok: true, story: r.value } : r;
}
