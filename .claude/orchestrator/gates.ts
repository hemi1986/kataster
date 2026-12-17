/**
 * The five gates (plan 5.7, T05): they decide without a model whether a story's branch moves on. Fixed order, and no
 * gate runs after the first red one – the order is part of the protection: `protected-paths` comes first, so a changed
 * `verify.ts` (or any other file of `.claude/`) is found before anything of the worktree is executed.
 *
 *   1. protected-paths  neither commits nor working tree touch what the builder must not change
 *   2. committed        the tree is clean and the builder committed work
 *   3. spec-unchanged   the story file differs from the base only in ticks and `status:`
 *   4. criteria         every scenario has its test, every checklist item is ticked and proven (E10)
 *   5. verify           `verify.ts --json` in the worktree; `--reuse` only at the merge, and only with the orchestrator's
 *                       own last run of the story (`ownVerify`) – never a run the builder left
 *
 * "Base" in every gate is `git merge-base <integration branch> HEAD`: after a rebase or a merge only what the story
 * itself changes counts. Nothing here throws – a git or a process failure is a red gate with its reason.
 *
 * Facts about the worktree come from processes in it (E9): `probe.ts story` for the criteria, `verify.ts` for the
 * steps. This module imports neither `discovery.ts` nor `engineering.ts`.
 */
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { glossaryPaths } from "../lib/config.ts";
import { dirtyPaths, git, lines, why } from "./git.ts";
import { trackChild } from "./store.ts";
import type { CriterionEvidence, GateName, GateReport, GateResult, StoryProbe, StoryRun } from "./types.ts";
import { probeStory } from "./worktree.ts";

export interface GateContext {
  story: StoryRun;
  worktree: string;
  /** Integration branch. */
  base: string;
  criteria: CriterionEvidence[];
  env: Record<string, string>;
  timeoutMs: number;
  logFile: string;
  signal: AbortSignal;
  /** `gates.e2e` of the configuration: `verify.ts` runs with `--e2e`. */
  e2e?: boolean;
  /** Whether gate 5 may count the orchestrator's own last green run of the same code (the merge gate); false after a builder pass. */
  reuse: boolean;
  /** Where the orchestrator keeps its own last verify state of this story (a file in the run's directory); a builder cannot write there. */
  ownVerify: string;
}

/** What goes into the next prompt of a gate: the end of the output, at most this many characters. */
export const EXCERPT_MAX = 12_000;

/** What the builder must not change: the harness files, the architecture records, the feature specs, the questions file, the agent docs. */
const PROTECTED_PREFIXES = [".claude/", ".opencode/", "docs/adr/", "docs/features/"];
const PROTECTED_FILES = ["AGENTS.md", "CLAUDE.md", "docs/stories/OPEN_QUESTIONS.md"];
/** Rendered from the stories; a hook renders them again when a box is ticked, the orchestrator puts them back. */
const GENERATED = ["docs/stories/BACKLOG.md", "docs/stories/DONE.md"];
/**
 * The flaky log: `verify.ts` appends to it, and it is the same file for every story. On a story branch it would break
 * `git worktree remove`, the merge into a worktree that has changed it, and – with two stories – the rebase. So it is
 * never on a story branch: restored like the files above, and reset after the verify gate.
 */
export const FLAKY_LOG = "docs/stories/metrics/flaky.jsonl";
/** Collected metrics never make a tree dirty (the convention of `lib/git.ts`); the orchestrator commits them itself. */
const METRICS_DIR = "docs/stories/metrics/";
/** Words of the commits the orchestrator makes on a story branch itself – they are no work of the builder. */
const OWN_SUBJECT = (id: string): RegExp => new RegExp(`^${escapeRegExp(id)}: (start|restore the generated backlog|set aside proposed changes|review round \\d+)$`);
/** The story files that are not this story's: `docs/stories/ST-NNN-….md`. */
export const STORY_FILE = /^docs\/stories\/[A-Za-z]+-\d+(?:-[^/]*)?\.md$/;

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fail = (name: GateName, summary: string, excerpt = ""): GateResult => ({ name, ok: false, summary, excerpt: clip(excerpt) });
const pass = (name: GateName, summary: string): GateResult => ({ name, ok: true, summary, excerpt: "" });

/** The end of a text, at most `max` characters; a cut one starts with `…`. */
export function clip(text: string, max = EXCERPT_MAX): string {
  if (text.length <= max) return text;
  return `…${text.slice(text.length - (max - 1))}`;
}

// --------------------------------------------------------------------------
// Pure parts
// --------------------------------------------------------------------------
/** True for a path the builder must not change; `glossary` is the project's glossary paths. */
export function isProtected(path: string, glossary: readonly string[]): boolean {
  if (PROTECTED_PREFIXES.some((p) => path.startsWith(p)) || PROTECTED_FILES.includes(path)) return true;
  return glossary.some((g) => (g.endsWith("/") ? path.startsWith(g) : path === g || path.startsWith(`${g}/`)));
}

/**
 * A story file without what a builder may change: the tick of every checklist box and the `status:` line of the
 * frontmatter. Two files that are equal after this are the same spec.
 */
export function specText(text: string): string {
  const out: string[] = [];
  let front = 0; // 0 before the frontmatter, 1 inside, 2 after
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (front < 2 && line.trim() === "---") {
      front += 1;
      out.push(line);
      continue;
    }
    if (front === 1 && /^status:/.test(line)) continue;
    out.push(line.replace(/^(\s*[-*]\s*)\[[ xX]\]/, "$1[ ]"));
  }
  return out.join("\n");
}

const norm = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The one-line `test` evidence `path#title` split at the first `#`; null when a part is missing. */
export function splitTestRef(ref: string): { file: string; title: string } | null {
  const at = ref.indexOf("#");
  if (at < 1) return null;
  const file = ref.slice(0, at).trim().replace(/^\.\//, "");
  const title = ref.slice(at + 1).trim();
  return file && title ? { file, title } : null;
}

export interface CriteriaFacts {
  type: string;
  probe: Pick<StoryProbe, "checklist" | "coverage" | "testFiles">;
  evidence: CriterionEvidence[];
  /** Paths the story changes against its base. */
  changed: ReadonlySet<string>;
  /** Content of a test file of the worktree, null when it cannot be read. */
  readTest: (file: string) => string | null;
}

/** Story types whose scenarios need a test titled `ST-NNN: <scenario>` – the types `hasScenarios` names. */
const SCENARIO_TYPES = new Set(["domain", "story", "feature-check"]);
/** Story types a `note` may prove a criterion for (E10). */
const NOTE_TYPES = new Set(["chore", "task"]);

/** Gate 4 as a function of its facts: the problems (empty = green) and the criteria only a `note` proves. */
export function criteriaProblems(id: string, facts: CriteriaFacts): { problems: string[]; unproven: string[] } {
  const problems: string[] = [];
  const unproven: string[] = [];

  if (SCENARIO_TYPES.has(facts.type)) {
    for (const scenario of facts.probe.coverage.missing) problems.push(`scenario without a test – a test must be titled exactly "${id}: ${scenario}"`);
  }

  const items = facts.probe.checklist;
  for (const item of items.filter((i) => !i.done)) problems.push(`criterion is not ticked: "${item.text}"`);

  const tests = new Set(facts.probe.testFiles);
  // The first line of an item that runs over several is a name too, as long as no other item is called the same.
  const called = (i: { text: string; first?: string }): string => norm(i.first ?? i.text);
  for (const item of items) {
    const byFirst = item.first !== undefined && items.filter((i) => called(i) === called(item)).length === 1;
    const mine = facts.evidence.filter((e) => norm(e.criterion) === norm(item.text) || (byFirst && norm(e.criterion) === called(item)));
    if (!mine.length) {
      problems.push(`criterion without evidence (name it in "criteria" exactly as written): "${item.text}"`);
      continue;
    }
    const reasons: string[] = [];
    let proven = false;
    let noteOnly = false;
    for (const e of mine) {
      const reason = evidenceProblem(e, facts, tests);
      if (reason === null) {
        if (e.kind === "note") noteOnly = true;
        else {
          proven = true;
          break;
        }
      } else reasons.push(reason);
    }
    if (proven) continue;
    if (noteOnly) unproven.push(item.text);
    else problems.push(`evidence for "${item.text}" is not valid: ${reasons.join("; ")}`);
  }
  return { problems, unproven };
}

function evidenceProblem(e: CriterionEvidence, facts: CriteriaFacts, tests: ReadonlySet<string>): string | null {
  if (e.kind === "note") {
    return NOTE_TYPES.has(facts.type) ? null : `a note proves a criterion only for chore and task, not for type "${facts.type}"`;
  }
  if (e.kind === "file") {
    const file = e.ref.trim().replace(/^\.\//, "");
    return facts.changed.has(file) ? null : `"${e.ref}" is not changed by this story`;
  }
  const split = splitTestRef(e.ref);
  if (!split) return `"${e.ref}" is not "path#title"`;
  if (!tests.has(split.file)) return `"${split.file}" is not a test file of the project`;
  const text = facts.readTest(split.file);
  if (text === null) return `"${split.file}" cannot be read`;
  return norm(text).includes(norm(split.title)) ? null : `"${split.file}" has no test titled "${split.title}"`;
}

/**
 * The excerpt of a red verify: each red step with the end of its output, at most `max` characters in all, the
 * room shared equally.
 */
export function verifyExcerpt(steps: { name: string; output: string }[], max = EXCERPT_MAX): string {
  if (!steps.length) return "";
  const headers = steps.map((s) => `── ${s.name} ──\n`);
  const room = Math.max(0, max - headers.reduce((n, h) => n + h.length, 0) - (steps.length - 1));
  const share = Math.floor(room / steps.length);
  return clip(steps.map((s, i) => `${headers[i]}${clip(s.output.trim(), share)}`).join("\n"), max);
}

// --------------------------------------------------------------------------
// A child process with its own process group
// --------------------------------------------------------------------------
interface Ran { code: number | null; timedOut: boolean; aborted: boolean; output: string }

/** The end of the output that is kept in memory; the log file has all of it. */
const KEEP = 4 * 1024 * 1024;

export interface RunOptions { cwd: string; env: Record<string, string>; timeoutMs: number; signal: AbortSignal; onData?: (chunk: string) => void }
export type { Ran };

/**
 * Runs a program (never through a shell) in its own process group. A timeout or an abort ends the group – the child and
 * everything it started – with SIGTERM, and with SIGKILL when it is still there after a few seconds. `finish.ts` pushes
 * and calls `gh` through it: a pre-push hook may run tests, and it must stop with the run.
 */
export function runCommand(command: string, args: string[], opts: RunOptions): Promise<Ran> {
  return new Promise((done) => {
    let output = "";
    let timedOut = false;
    let aborted = false;
    let finished = false;
    const child = spawn(command, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const untrack = trackChild(child.pid);
    const take = (data: Buffer): void => {
      const chunk = data.toString("utf8");
      opts.onData?.(chunk);
      output = (output + chunk).slice(-KEEP);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);

    const killGroup = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group is gone already.
      }
    };
    let hard: NodeJS.Timeout | undefined;
    const stop = (): void => {
      killGroup("SIGTERM");
      hard ??= setTimeout(() => {
        killGroup("SIGKILL");
        // A grandchild that keeps a pipe open must not keep the gate waiting.
        setTimeout(() => finish(null), 1000).unref();
      }, 3000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.timeoutMs);
    const onAbort = (): void => {
      aborted = true;
      stop();
    };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });

    const finish = (code: number | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (hard) clearTimeout(hard);
      opts.signal.removeEventListener("abort", onAbort);
      killGroup("SIGKILL"); // what the child left behind
      untrack();
      done({ code, timedOut, aborted, output });
    };
    child.on("error", (error) => {
      output += error.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

/** `node <args>` through `runCommand`. */
const runNode = (args: string[], opts: RunOptions): Promise<Ran> => runCommand(process.execPath, args, opts);

// --------------------------------------------------------------------------
// The gates
// --------------------------------------------------------------------------
interface Env {
  ctx: GateContext;
  mergeBase: string | null;
  mergeBaseError: string;
  /** Paths the story's commits change against the base. */
  committed: string[] | null;
  restoreError: string | null;
  log: (text: string) => void;
}

const parseZ = (out: string): string[] => out.split("\0").filter(Boolean);

/** `git diff --name-only` of the base against HEAD – renames count as two paths. */
function committedPaths(worktree: string, mergeBase: string): string[] | null {
  const r = git(worktree, ["diff", "--name-only", "-z", "--no-renames", mergeBase, "HEAD"]);
  return r.ok ? parseZ(r.stdout) : null;
}

export function glossaryAtBase(worktree: string, mergeBase: string): string[] {
  const shown = git(worktree, ["show", `${mergeBase}:.claude/project.json`]);
  let profile: Record<string, unknown> = {};
  if (shown.ok) {
    try {
      const parsed: unknown = JSON.parse(shown.stdout);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) profile = parsed as Record<string, unknown>;
    } catch {
      // A profile that does not parse names no glossary; the default applies.
    }
  }
  return glossaryPaths(profile);
}

function protectedPaths(env: Env): GateResult {
  const { ctx, mergeBase } = env;
  if (!mergeBase) return fail("protected-paths", `no merge base with ${ctx.base}`, env.mergeBaseError);
  if (!env.committed) return fail("protected-paths", "git diff failed", `git diff ${mergeBase} HEAD failed`);
  const dirty = dirtyPaths(ctx.worktree);
  if (!dirty.ok) return fail("protected-paths", "git status failed", dirty.detail);
  const glossary = glossaryAtBase(ctx.worktree, mergeBase);
  const hit = [...new Set([...env.committed, ...dirty.paths])].filter((p) => isProtected(p, glossary)).sort();
  if (!hit.length) return pass("protected-paths", "no protected path changed");
  return fail(
    "protected-paths",
    `${hit.length} protected file${hit.length === 1 ? "" : "s"} changed: ${hit.slice(0, 3).join(", ")}${hit.length > 3 ? ", …" : ""}`,
    `These files are not yours to change – undo the change (git checkout ${mergeBase.slice(0, 10)} -- <file>) and commit:\n${hit.map((p) => `- ${p}`).join("\n")}`,
  );
}

function committedWork(env: Env): GateResult {
  const { ctx, mergeBase } = env;
  if (env.restoreError) return fail("committed", "restoring the generated backlog failed", env.restoreError);
  const dirty = dirtyPaths(ctx.worktree);
  if (!dirty.ok) return fail("committed", "git status failed", dirty.detail);
  const open = dirty.paths.filter((p) => !p.startsWith(METRICS_DIR));
  if (open.length) {
    return fail("committed", `${open.length} uncommitted path${open.length === 1 ? "" : "s"}`, `Commit or remove these – the work tree must be clean:\n${open.slice(0, 40).map((p) => `- ${p}`).join("\n")}`);
  }
  if (!mergeBase) return fail("committed", `no merge base with ${ctx.base}`, env.mergeBaseError);
  if (ctx.story.mergedIn) {
    const marked = filesWithMarkers(ctx.worktree, env.committed ?? []);
    if (marked.length) {
      return fail("committed", `${marked.length} file${marked.length === 1 ? "" : "s"} still hold${marked.length === 1 ? "s" : ""} conflict markers`, `These files have both a line starting with "<<<<<<< " and one starting with ">>>>>>> " – resolve them, stage them by name and commit:\n${marked.slice(0, 40).map((p) => `- ${p}`).join("\n")}`);
    }
  }
  const log = git(ctx.worktree, ["log", "--format=%s", `${mergeBase}..HEAD`]);
  if (!log.ok) return fail("committed", "git log failed", why(log));
  const own = OWN_SUBJECT(ctx.story.id);
  // The orchestrator's own commits (`ST-NNN: start`, …) would make this gate pass on an empty branch.
  if (!lines(log.stdout).some((s) => !own.test(s))) return fail("committed", "no commit of the builder after the base", "Nothing has been committed. Commit the work: `ST-NNN: <what changed>`.");
  return pass("committed", "work tree clean, work committed");
}

/**
 * The changed text files that hold a line starting with `<<<<<<< ` and one starting with `>>>>>>> `: a conflict that was
 * committed with its markers. `git diff --check` is no help – it also reports the underline of a Markdown heading
 * (`=======`). A file that cannot be read, a deleted one and a binary one (a NUL byte) are not looked at.
 */
export function filesWithMarkers(worktree: string, changed: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of changed) {
    let text: Buffer;
    try {
      text = readFileSync(join(worktree, path));
    } catch {
      continue;
    }
    if (text.includes(0)) continue;
    const content = text.toString("utf8");
    if (/^<<<<<<< /m.test(content) && /^>>>>>>> /m.test(content)) out.push(path);
  }
  return out.sort();
}

/**
 * The gate report of a worktree that is in the middle of a merge: red with one result, no other gate runs. The tree can
 * look clean there – a builder who resolved everything to its own side has nothing left in `git status` – and
 * `git commit -- <files>` fails during a merge, so the gate says what to do.
 */
function unfinishedMerge(ctx: GateContext, commit: string, at: string, started: number): GateReport {
  const open = git(ctx.worktree, ["diff", "--name-only", "--diff-filter=U"]);
  const files = open.ok ? lines(open.stdout) : [];
  const excerpt = [
    files.length ? `These files are still open:\n${files.slice(0, 40).map((f) => `- ${f}`).join("\n")}` : "No file is left open, but the merge is not committed.",
    "Resolve them, stage them by name and finish with `git commit --no-edit`. Do not abort the merge.",
  ].join("\n\n");
  const result = fail("committed", "the merge is not finished", excerpt);
  try {
    appendFileSync(ctx.logFile, `\n## committed\n\nRED: ${result.summary}\n${result.excerpt}\n`);
  } catch {
    // The log is a convenience; a gate does not fail for it.
  }
  return { ok: false, at, commit, durationMs: Date.now() - started, results: [result], logFile: ctx.logFile, unproven: [], flaky: [] };
}

function storyFileAt(worktree: string, mergeBase: string, id: string): string | null {
  const listed = git(worktree, ["ls-tree", "-r", "--name-only", mergeBase, "--", "docs/stories"]);
  if (!listed.ok) return null;
  const mine = new RegExp(`^docs/stories/${escapeRegExp(id)}(-[^/]*)?\\.md$`, "i");
  return lines(listed.stdout).find((p) => mine.test(p)) ?? null;
}

function specUnchanged(env: Env): GateResult {
  const { ctx, mergeBase } = env;
  if (!mergeBase) return fail("spec-unchanged", `no merge base with ${ctx.base}`, env.mergeBaseError);
  if (!env.committed) return fail("spec-unchanged", "git diff failed", `git diff ${mergeBase} HEAD failed`);
  const path = storyFileAt(ctx.worktree, mergeBase, ctx.story.id);
  if (!path) return fail("spec-unchanged", `the story file of ${ctx.story.id} is not in the base`);
  const before = git(ctx.worktree, ["show", `${mergeBase}:${path}`]);
  if (!before.ok) return fail("spec-unchanged", `cannot read ${path} at the base`, why(before));
  const file = join(ctx.worktree, path);
  if (!existsSync(file)) return fail("spec-unchanged", `${path} was deleted or renamed`, `The story file must stay where it is: ${path}`);
  const others = env.committed.filter((p) => p !== path && STORY_FILE.test(p));
  if (others.length) return fail("spec-unchanged", `another story file changed: ${others[0]}`, `Only ${path} may change, and only its ticks and status:\n${others.map((p) => `- ${p}`).join("\n")}`);
  if (specText(before.stdout) === specText(readFileSync(file, "utf8"))) return pass("spec-unchanged", "the story differs from the base only in ticks and status");
  const diff = git(ctx.worktree, ["diff", mergeBase, "HEAD", "--", path]);
  return fail("spec-unchanged", `${path} changed beyond ticks and status`, `The story is the spec: you may only tick boxes. If it is wrong, say so with result "spec-wrong".\n${diff.ok ? diff.stdout : ""}`);
}

function criteria(env: Env): { result: GateResult; unproven: string[] } {
  const { ctx } = env;
  const probed = probeStory(ctx.worktree, ctx.story.id);
  if (!probed.ok) return { result: fail("criteria", "the story cannot be probed", probed.detail), unproven: [] };
  // What the builder changed and the orchestrator set aside for the user is changed work as well (`proposals.ts`): a criterion
  // that asks for it is proven by its path.
  const changed = new Set([...(env.committed ?? []), ...(ctx.story.proposals ?? []).flatMap((p) => p.paths)]);
  const { problems, unproven } = criteriaProblems(ctx.story.id, {
    type: ctx.story.type,
    probe: probed.story,
    evidence: ctx.criteria,
    changed,
    readTest: (file) => {
      try {
        return readFileSync(join(ctx.worktree, file), "utf8");
      } catch {
        return null;
      }
    },
  });
  if (problems.length) {
    return { result: fail("criteria", `${problems.length} problem${problems.length === 1 ? "" : "s"} with the criteria`, problems.map((p) => `- ${p}`).join("\n")), unproven };
  }
  const proven = probed.story.checklist.length;
  return { result: pass("criteria", `${proven} criteri${proven === 1 ? "on" : "a"} proven${unproven.length ? `, ${unproven.length} only by a note` : ""}`), unproven };
}

interface VerifyStep { name: string; ok: boolean; skipped?: boolean; advisory?: boolean; output?: string }

function readVerify(file: string): { ok: boolean; steps: VerifyStep[]; flaky: string[] } | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const doc = raw as { ok?: unknown; steps?: unknown; flaky?: unknown };
    if (typeof doc.ok !== "boolean" || !Array.isArray(doc.steps)) return null;
    const steps = doc.steps.filter((s): s is VerifyStep => s !== null && typeof s === "object" && typeof (s as VerifyStep).name === "string" && typeof (s as VerifyStep).ok === "boolean");
    const flaky = Array.isArray(doc.flaky) ? doc.flaky.filter((f): f is string => typeof f === "string" && f !== "") : [];
    return { ok: doc.ok, steps, flaky };
  } catch {
    return null;
  }
}

const minutes = (ms: number): string => `${+(ms / 60_000).toFixed(2)} min`;

export interface VerifyOptions {
  worktree: string;
  env: Record<string, string>;
  e2e: boolean;
  timeoutMs: number;
  /** The output of the run is appended here. */
  logFile: string;
  signal: AbortSignal;
  /** `--reuse`: a green run of the same code counts again (default). The final check of a run asks for a real one. */
  reuse?: boolean;
}

/**
 * `verify.ts [--reuse] --json` in a worktree, read as a gate result: gate 5, the check of the base before the first
 * story and the final check of the run. `flaky` is what the verify JSON names; a red or an aborted run has none.
 */
export async function runVerify(opts: VerifyOptions): Promise<{ result: GateResult; flaky: string[] }> {
  const script = join(opts.worktree, ".claude", "skills", "implement", "scripts", "verify.ts");
  if (!existsSync(script)) return { result: fail("verify", "verify.ts is missing in the worktree", script), flaky: [] };
  const log = (text: string): void => {
    try {
      mkdirSync(dirname(opts.logFile), { recursive: true });
      appendFileSync(opts.logFile, text);
    } catch {
      // The log is a convenience; a gate does not fail for it.
    }
  };
  const dir = mkdtempSync(join(tmpdir(), "kataster-verify-"));
  const jsonFile = join(dir, "verify.json");
  try {
    const ran = await runNode([script, ...(opts.reuse === false ? [] : ["--reuse"]), ...(opts.e2e ? ["--e2e"] : []), "--json", jsonFile], {
      cwd: opts.worktree,
      env: opts.env,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      onData: log,
    });
    const red = (summary: string, excerpt: string): { result: GateResult; flaky: string[] } => ({ result: fail("verify", summary, excerpt), flaky: [] });
    if (ran.timedOut) return red(`timeout after ${minutes(opts.timeoutMs)}`, ran.output);
    if (ran.aborted) return red("aborted", ran.output);
    const result = readVerify(jsonFile);
    if (!result) return red(`verify.ts wrote no result (exit ${ran.code})`, ran.output);
    if (result.ok && ran.code === 0) return { result: pass("verify", "lint, typecheck, tests and artifacts are green"), flaky: result.flaky };
    const bad = result.steps.filter((s) => !s.ok && !s.advisory && !s.skipped);
    if (!bad.length) return red(`verify.ts exited ${ran.code}${result.ok ? " although its result is green" : ""}`, ran.output);
    return red(`${bad.map((s) => s.name).join(", ")} red`, verifyExcerpt(bad.map((s) => ({ name: s.name, output: s.output ?? "" }))));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The flaky log back to what `HEAD` has – or gone, when `HEAD` has none. Whatever `verify.ts` appended there belongs to
 * the run, not to the branch: the orchestrator writes the lines itself, on the integration branch (5.8).
 */
export function resetFlakyLog(worktree: string): void {
  if (git(worktree, ["cat-file", "-e", `HEAD:${FLAKY_LOG}`]).ok) git(worktree, ["checkout", "HEAD", "--", FLAKY_LOG]);
  else {
    git(worktree, ["rm", "-q", "-f", "--cached", "--ignore-unmatch", "--", FLAKY_LOG]);
    rmSync(join(worktree, FLAKY_LOG), { force: true });
  }
}

/**
 * Before the gates, no gate itself: a hook renders `BACKLOG.md` and `DONE.md` again when a box is ticked. They are
 * put back to the base and committed (`ST-NNN: restore the generated backlog`) – nothing else is.
 */
function restoreGenerated(env: Env): void {
  const { ctx, mergeBase } = env;
  if (!mergeBase) return;
  const atBase = (f: string): boolean => git(ctx.worktree, ["cat-file", "-e", `${mergeBase}:${f}`]).ok;
  // `git diff` does not see an untracked file: one the base does not have counts when it is there at all.
  const differing = [...GENERATED, FLAKY_LOG].filter((f) =>
    atBase(f) ? !git(ctx.worktree, ["diff", "--quiet", mergeBase, "--", f]).ok : existsSync(join(ctx.worktree, f)) || git(ctx.worktree, ["cat-file", "-e", `HEAD:${f}`]).ok,
  );
  if (!differing.length) return;
  for (const f of differing) {
    const existed = atBase(f);
    const done = existed ? git(ctx.worktree, ["checkout", mergeBase, "--", f]) : git(ctx.worktree, ["rm", "-q", "-f", "--ignore-unmatch", "--", f]);
    // `git rm` leaves a file that is not in the index (an untracked one) where it is.
    if (!existed) rmSync(join(ctx.worktree, f), { force: true });
    if (!done.ok) {
      env.restoreError = `git ${existed ? "checkout" : "rm"} ${f}: ${why(done)}`;
      return;
    }
  }
  // What the restore left in the index and nothing the builder staged elsewhere.
  if (git(ctx.worktree, ["diff", "--cached", "--quiet", "HEAD", "--", ...differing]).ok) return;
  const commit = git(ctx.worktree, ["commit", "-q", "-m", `${ctx.story.id}: restore the generated backlog`, "--", ...differing]);
  if (!commit.ok) env.restoreError = `git commit: ${why(commit)}`;
}

/** The gates in their fixed order. */
export async function runGates(ctx: GateContext): Promise<GateReport> {
  const started = Date.now();
  mkdirSync(dirname(ctx.logFile), { recursive: true });
  const log = (text: string): void => {
    try {
      appendFileSync(ctx.logFile, text);
    } catch {
      // The log is a convenience; a gate does not fail for it.
    }
  };
  const head = git(ctx.worktree, ["rev-parse", "HEAD"]);
  const commit = head.ok ? head.stdout.trim() : "";
  const at = new Date().toISOString();
  log(`# gates for ${ctx.story.id} at ${commit || "?"} (${at})\n`);

  // Before anything else, restoreGenerated included: it would commit into a merge that is not finished.
  if (git(ctx.worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) return unfinishedMerge(ctx, commit, at, started);

  const base = git(ctx.worktree, ["merge-base", ctx.base, "HEAD"]);
  const env: Env = {
    ctx,
    mergeBase: base.ok ? base.stdout.trim() : null,
    mergeBaseError: base.ok ? "" : `git merge-base ${ctx.base} HEAD: ${why(base)}`,
    committed: null,
    restoreError: null,
    log,
  };
  if (env.mergeBase) {
    restoreGenerated(env);
    env.committed = committedPaths(ctx.worktree, env.mergeBase);
  }

  const results: GateResult[] = [];
  let unproven: string[] = [];
  let flaky: string[] = [];
  const steps: [GateName, () => GateResult | Promise<GateResult>][] = [
    ["protected-paths", () => protectedPaths(env)],
    ["committed", () => committedWork(env)],
    ["spec-unchanged", () => specUnchanged(env)],
    [
      "criteria",
      () => {
        const r = criteria(env);
        unproven = r.unproven;
        return r.result;
      },
    ],
    [
      "verify",
      async () => {
        const state = join(ctx.worktree, ".claude", "state", "last-verify.json");
        const reuse = ctx.reuse && existsSync(ctx.ownVerify);
        // What the worktree holds is the builder's to write; only the orchestrator's own copy counts.
        if (reuse) {
          try {
            mkdirSync(dirname(state), { recursive: true });
            copyFileSync(ctx.ownVerify, state);
          } catch (error) {
            return fail("verify", "the verify state could not be kept", error instanceof Error ? error.message : String(error));
          }
        }
        const r = await runVerify({ worktree: ctx.worktree, env: ctx.env, e2e: ctx.e2e ?? false, timeoutMs: ctx.timeoutMs, logFile: ctx.logFile, signal: ctx.signal, reuse });
        flaky = r.flaky;
        try {
          if (existsSync(state)) {
            mkdirSync(dirname(ctx.ownVerify), { recursive: true });
            copyFileSync(state, ctx.ownVerify);
          } else {
            rmSync(ctx.ownVerify, { force: true });
          }
        } catch (error) {
          return fail("verify", "the verify state could not be kept", error instanceof Error ? error.message : String(error));
        }
        return r.result;
      },
    ],
  ];
  for (const [name, gate] of steps) {
    log(`\n## ${name}\n`);
    let result: GateResult;
    try {
      result = await gate();
    } catch (error) {
      result = fail(name, "the gate failed to run", error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
    log(`\n${result.ok ? "ok" : "RED"}: ${result.summary}\n${result.excerpt ? `${result.excerpt}\n` : ""}`);
    results.push(result);
    if (!result.ok) break;
  }
  resetFlakyLog(ctx.worktree);
  return { ok: results.every((r) => r.ok), at, commit, durationMs: Date.now() - started, results, logFile: ctx.logFile, unproven, flaky };
}
