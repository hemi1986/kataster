/**
 * `kataster staffellauf` (plan 5.10, T08): the command line of the orchestrator.
 *
 *   kataster staffellauf [--stories ST-001,ST-002 | --feature <slug>] [--max-stories n] [--parallel n] [--harness opencode|claude]
 *                [--budget-usd n] [--base <branch>] [--no-push]        a new run
 *   kataster staffellauf --check [--base <branch>]            the checks before a run, no model call
 *   kataster staffellauf --dry-run [--stories …] [--max-stories n] [--budget-usd n] [--base <branch>] [--markdown]
 *                                                     the checks, then the rehearsal: the order, where the run
 *                                                     would end, what it leaves and the open questions on the way;
 *                                                     `--markdown` prints it as a document with the criteria of
 *                                                     every story, on stdout and nothing else (no file is written)
 *   kataster staffellauf status [--json]                      the latest run: story, phase, rounds, time, tokens, reason
 *   kataster staffellauf answers [<run>] [--budget-usd n] [--max-stories n]
 *                                                     apply what was typed into `.kataster/questions-<run>.md` and go
 *                                                     on (`answers.ts`); without a run: the latest with open questions
 *   kataster staffellauf resume [<run>] [--budget-usd n] [--max-stories n]
 *                                                     go on with a run that was cut off or stopped (`resume.ts`);
 *                                                     without a run: the latest of those
 *   kataster staffellauf retry ST-NNN [--budget-usd n] [--max-stories n]
 *                                                     try a blocked story again without an answer (`resume.ts`)
 *   kataster staffellauf export <run> --out <dir>             the sessions of a run as `kataster.run` files and `index.json`
 *                                                     (`export.ts`)
 *
 * Exit codes: 0 finished · 1 error · 2 wrong use · 3 stopped, `resume` possible – or finished with a story blocked or waiting
 * for one (`answers`, `retry`; the run is `finished`, so `resume` refuses it).
 *
 * Ctrl+C: the first lets the step in hand end, the second ends the children, a third one quits at once.
 *
 * `--base <branch>` cuts the run from `origin/<branch>` instead of the default branch and opens its pull request against
 * that branch – a larger feature built in several runs on a feature branch. The run keeps it (`baseBranch` in its state),
 * so `resume`, `answers` and `retry` go on against it; the finish never pushes it.
 *
 * `--parallel n` (1 to 4, over `orchestrator.maxParallel`) builds up to n stories at the same time (`scheduler.ts`): those whose
 * `touches` and aggregate overlap never run together. `--harness` (or `orchestrator.harness`)
 * picks the adapter: OpenCode (`harness/opencode.ts`) or Claude Code (`harness/claude.ts`); one harness serves the whole
 * run.
 *
 * The orchestrator commits, merges and pushes (T11: the finish, `finish.ts`). A harness session that started it could get
 * around a `deny` of the project (plan E5), so it refuses to start inside one, and it is in no `ALLOW` list.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { exportRunSessions, scriptExporter } from "./export.ts";
import { parseArgs } from "../lib/args.ts";
import { loadPrices, type PriceTable } from "../lib/metrics.ts";
import { parseStoryIds, type Selection, type SelectionAsk } from "../lib/selection.ts";
import { ADOPT_STATE_FILE, runningRun, STATE_FILE } from "../lib/lease.ts";
import { applyAnswers, runWithOpenQuestions } from "./answers.ts";
import { loadOrchestratorConfig, type OrchestratorConfig } from "./config.ts";
import { runLimits } from "./decide.ts";
import { drive, readProfile, type RunResult, startRun } from "./driver.ts";
import { git, lines } from "./git.ts";
import { createClaudeAdapter } from "./harness/claude.ts";
import { createOpenCodeAdapter } from "./harness/opencode.ts";
import type { HarnessAdapter, PreflightIssue, PreflightStory } from "./harness/types.ts";
import { driverAlive, driverAtWork, endChildren, listRuns, openStore, readDriver, takeDriver, type Store, type TakenDriver } from "./store.ts";
import { questionsDocPath } from "./questions.ts";
import { rehearse, renderPlan, renderRehearsal, selectFrom } from "./rehearsal.ts";
import { resumeRun, retryStory, type ResumeOptions, type Resumed } from "./resume.ts";
import { localTime, priceOfChoice } from "./step.ts";
import { classifyNote } from "./summary.ts";
import type { HarnessName, RehearsalProbe, RunState } from "./types.ts";
import { checkedOut, defaultBranch, probeBacklog, probeRehearsal } from "./worktree.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const MIN_NODE = [22, 18] as const;

const USAGE = `Usage:
  kataster staffellauf [--stories ST-001,ST-002 | --feature <slug>] [--max-stories <n>] [--parallel <n>] [--harness opencode|claude]
               [--budget-usd <n>] [--base <branch>] [--no-push]
  kataster staffellauf --check [--base <branch>]
  kataster staffellauf --dry-run [--stories ST-001,ST-002 | --feature <slug>] [--max-stories <n>] [--budget-usd <n>] [--base <branch>]
               [--markdown]
  kataster staffellauf status [--json]
  kataster staffellauf answers [<run>] [--budget-usd <n>] [--max-stories <n>]
  kataster staffellauf resume [<run>] [--budget-usd <n>] [--max-stories <n>]
  kataster staffellauf retry ST-NNN [--budget-usd <n>] [--max-stories <n>]
  kataster staffellauf export <run> --out <dir>

  resume [<run>]       go on with a run that was cut off or has stopped (the latest one without <run>); harness, limits,
                       base branch and delivery are the run's
  retry ST-NNN         try a blocked story of the newest run that has it blocked again, without an answer (not a
                       question: \`answers\`; not a \`spec\` block: rework the story)
  export <run>         write the sessions of the run (a builder's session over all its rounds is one) as \`kataster.run\`
                       files into --out, and index.json: every model step with its story, round and file. A session
                       that is not found is a warning and has no file. Redaction and checks are those of \`kataster export-run\`
  answers [<run>]      apply what you typed into .kataster/questions-<run>.md (the latest run with open questions
                       without <run>) and go on: a story continues when every question that blocks it is answered
  --stories <ids>      build only these stories (comma separated). The run refuses to start when one of them depends on
                       an unfinished story it would not build; answers, resume and retry keep the selection
  --feature <slug>     build only the stories of this feature that are \`ready\` when the run starts, with the same check
  --max-stories <n>    stories the run may start (default: orchestrator.limits.maxStories). With answers, resume and
                       retry: the new limit for the whole run that goes on
  --parallel <n>       stories at the same time, 1 to 4 (default: orchestrator.maxParallel, 1)
  --harness <name>     opencode (default) or claude (orchestrator.harness) – one harness for the whole run
  --budget-usd <n>     stop starting stories when the steps have cost this much. With answers, resume and retry: the new
                       limit for the whole run that goes on; a used-up limit refuses to continue a story
  --base <branch>      cut the run from origin/<branch> instead of the default branch (repo.defaultBranch) and open its
                       pull request against <branch> – for a feature built in several runs that goes to the default
                       branch as one pull request. The run keeps it: answers, resume and retry go on against it
  --no-push            do not push the integration branch or open a pull request (the run is local, \`finish.push\` off)
  --check              only the checks before a run; calls no model
  --dry-run            the checks, then a rehearsal with the same limits: the order the stories would be built in
                       if each of them ends done, where the run would end, which stories it leaves and why, and the
                       open questions of the model on the way; calls no model, creates no branch or worktree
  --markdown           with --dry-run: print the rehearsal as a Markdown document with the criteria of every story,
                       and nothing else, to stdout (\`kataster staffellauf --dry-run --markdown > plan.md\`)

At the end of a run that merged a story: a last check of the integration branch (no reuse of an earlier run), the summary in
<run>/summary.md, a push of the integration branch (never the default branch, never the base branch, never --force) and a
pull request through gh against the base branch – a draft when the last check is red. No remote 'origin': nothing is
pushed, and that is no error.

Ctrl+C once: the step in hand ends, then the run stops. Twice: the step is stopped. A third one quits at once.

Exit codes: 0 finished with every story merged (also with a red last check) · 1 error · 2 wrong use · 3 stopped
(\`kataster staffellauf resume\` goes on; also when the push or the pull request failed) or finished with a story blocked or
waiting for one (\`kataster staffellauf answers\` and \`kataster staffellauf retry\` go on; the run is finished, \`resume\` refuses it)`;

const say = (line = ""): void => void process.stdout.write(`${line}\n`);
const warn = (line: string): void => void process.stderr.write(`${line}\n`);

function usage(message: string): never {
  warn(`${message}\n\n${USAGE}`);
  process.exit(2);
}

// --------------------------------------------------------------------------
// The checks before a run
// --------------------------------------------------------------------------
const versionAtLeast = (version: string, min: readonly [number, number]): boolean => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > min[0] || (major === min[0] && minor >= min[1]);
};

/**
 * With a cost budget: the OpenCode steps whose cost cannot be computed. OpenCode reports 0 with a subscription, and then
 * the budget would count nothing for them.
 */
export function unpricedWarning(config: OrchestratorConfig, budgetUsd: number | null, prices: PriceTable): string | null {
  if (budgetUsd === null || config.harness !== "opencode") return null;
  const unpriced = Object.entries(config.steps).flatMap(([step, choice]) => {
    if (!choice.opencode) return [`${step} (names no model)`];
    return priceOfChoice(choice.opencode, "opencode", prices) ? [] : [`${step} (${choice.opencode.model})`];
  });
  if (!unpriced.length) return null;
  return `the budget of ${budgetUsd} USD may not count these steps, no price is known for them: ${unpriced.join(", ")} – name the model in orchestrator.steps and its price in metrics.prices`;
}

/** Everything that keeps a run from starting (`error`) or is worth knowing (`warning`), without a model call. */
export async function preflight(
  root: string, profile: Record<string, unknown>, adapter: HarnessAdapter | null, configErrors: string[],
  budget?: { config: OrchestratorConfig; usd: number | null }, stories?: PreflightStory[], baseBranch?: string,
): Promise<PreflightIssue[]> {
  const issues: PreflightIssue[] = [];
  const error = (message: string): void => void issues.push({ level: "error", message });
  const warning = (message: string): void => void issues.push({ level: "warning", message });

  if (!versionAtLeast(process.versions.node, MIN_NODE)) error(`Node ${MIN_NODE.join(".")} or newer is needed (it strips the types of the .ts files), this is ${process.versions.node}`);

  const top = git(root, ["rev-parse", "--show-toplevel"]);
  const gitDir = git(root, ["rev-parse", "--absolute-git-dir"]);
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!top.ok) error(`${root} is not a git repository`);
  else if (gitDir.ok && common.ok && gitDir.stdout.trim() !== common.stdout.trim()) error(`${root} is a linked worktree – start the run in the main checkout (${dirname(common.stdout.trim())})`);
  if (top.ok) {
    const tracked = git(root, ["ls-files", "--error-unmatch", ".claude/orchestrator/probe.ts"]);
    if (!tracked.ok) error(".claude/ is not committed – the worktrees of the run are cut from a commit and would lack the workflow; commit it first");
    else {
      const dirty = git(root, ["status", "--porcelain", "--", ".claude"]);
      if (dirty.ok && lines(dirty.stdout).length) warning(`uncommitted changes in .claude/ – the worktrees see the committed state only: ${lines(dirty.stdout).slice(0, 5).join(", ")}`);
    }
    const stories = git(root, ["status", "--porcelain", "--", "docs/stories"]);
    if (stories.ok && lines(stories.stdout).length) warning(`uncommitted files in docs/stories/ – the run is cut from a commit and does not see them: ${lines(stories.stdout).slice(0, 5).join(", ")}`);
  }
  // `--base`: the run fetches it first, so a branch that is only on origin and not fetched yet is no error – but worth a word.
  if (top.ok && baseBranch !== undefined) {
    const known = [`refs/heads/${baseBranch}`, `refs/remotes/origin/${baseBranch}`].some((ref) => git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).ok);
    if (!known) warning(`the base branch '${baseBranch}' (--base) is neither a local branch nor origin/${baseBranch} yet – the run fetches it and stops when origin does not have it either`);
  }
  if (!existsSync(join(root, ".claude", "node_modules", "yaml"))) error(".claude/node_modules/yaml is missing – run `npm install --prefix .claude`");

  const marathon = runningRun(STATE_FILE);
  if (marathon) error(`the story marathon ${marathon} is running – end it first`);
  const adopt = runningRun(ADOPT_STATE_FILE);
  if (adopt) error(`the adopt run ${adopt} is running – end it first`);
  const driver = readDriver(root);
  if (driver && driverAlive(root, driver)) error(driverAtWork(root, driver));

  for (const message of configErrors) error(`.claude/project.json: ${message}`);

  const setup = profile.setup;
  const envFile = setup !== null && typeof setup === "object" ? (setup as Record<string, unknown>).envFile : undefined;
  const orchestrator = profile.orchestrator;
  const copy = orchestrator !== null && typeof orchestrator === "object" ? ((orchestrator as Record<string, unknown>).worktree as Record<string, unknown> | undefined)?.copy : undefined;
  if (typeof envFile === "string" && envFile && !(Array.isArray(copy) && copy.includes(envFile))) {
    warning(`setup.envFile is ${envFile}, but orchestrator.worktree.copy does not name it – a story's worktree will not have it`);
  }
  const commands = profile.commands;
  const hasCommand = commands !== null && typeof commands === "object" && ["lint", "typecheck", "test"].some((k) => {
    const command = (commands as Record<string, unknown>)[k];
    return typeof command === "string" && command.trim() !== "";
  });
  let hasScript = false;
  try {
    const scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {};
    hasScript = ["lint", "typecheck", "test"].some((k) => typeof scripts[k] === "string");
  } catch {
    // no package.json
  }
  if (!hasCommand && !hasScript) warning("no lint, typecheck or test command is configured (commands in .claude/project.json) – the verify gate checks nothing");

  const unpriced = budget ? unpricedWarning(budget.config, budget.usd, loadPrices(root).prices) : null;
  if (unpriced) warning(unpriced);

  if (adapter) issues.push(...(await adapter.preflight(root, stories)));
  const refused = refusedWarning(root);
  if (refused) warning(refused);
  return issues;
}

/** The commands the harness refused in the newest run of this checkout, as one warning; null when there were none. */
export function refusedWarning(root: string): string | null {
  const run = listRuns(root)[0];
  if (!run) return null;
  const refused = Object.values(run.stories)
    .flatMap((story) => story.notes)
    .map(classifyNote)
    .filter((note) => note.kind === "refused")
    .map((note) => note.text.replace(/\s+/g, " ").trim());
  if (!refused.length) return null;
  const distinct = [...new Set(refused)];
  const dir = openStore(root, run.run).dir;
  // A run that stopped before its finish has no summary; its notes are in the state.
  const summary = join(dir, "summary.md");
  const more = distinct.length > 5 ? `; and ${distinct.length - 5} more` : "";
  return `the harness refused ${refused.length} ${refused.length === 1 ? "command" : "commands"} in run ${run.run}: ${distinct.slice(0, 5).map((c) => `\`${c}\``).join(", ")}${more} – see ${existsSync(summary) ? summary : join(dir, "run.json")}`;
}

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * A new run only: a selected story whose branch another worktree has checked out cannot be set up
 * (`createStoryWorktree`), so it is an error before the base verify – most often a worktree an earlier run left.
 */
export function leftoverWorktrees(root: string, stories: readonly PreflightStory[]): PreflightIssue[] {
  const where = checkedOut(root);
  if (!where) return [];
  const runs = listRuns(root);
  return stories.flatMap(({ id, branch }): PreflightIssue[] => {
    const path = branch ? where.get(branch) : undefined;
    if (path === undefined) return [];
    const owner = runs.find((run) => run.stories[id] && real(dirname(run.integrationWorktree)) === real(dirname(path)));
    return [{ level: "error", message: `${id}: its branch '${branch}' is checked out in ${path} – ${wayOut(root, id, path, owner)} (or leave the story out with --stories)` }];
  });
}

/** What frees the branch: the run that owns the worktree goes on, else git. */
function wayOut(root: string, id: string, path: string, owner: RunState | undefined): string {
  if (owner) {
    let open = false;
    try {
      open = openStore(root, owner.run).readQuestions()?.questions.some((q) => q.appliedAt === null) ?? false;
    } catch {
      // a broken question store: the story's own state still says what to do
    }
    const of = `a worktree of run ${owner.run}`;
    if (open) return `${of}, which has open questions: answer them, then \`kataster staffellauf answers ${owner.run}\``;
    if (owner.stories[id].phase === "blocked") return `${of}: go on with \`kataster staffellauf retry ${id}\``;
    if (owner.status !== "finished") return `${of}: go on with \`kataster staffellauf resume ${owner.run}\``;
  }
  if (!existsSync(path)) return "that folder is gone: run `git worktree prune`";
  return real(path) === real(root) ? "switch this checkout to another branch" : `switch that worktree to another branch or remove it (\`git worktree remove ${shellWord(path)}\`)`;
}

function report(issues: PreflightIssue[]): boolean {
  for (const i of issues) warn(`${i.level === "error" ? "error" : "warning"}: ${i.message}`);
  return issues.some((i) => i.level === "error");
}

// --------------------------------------------------------------------------
// status
// --------------------------------------------------------------------------
const minutes = (ms: number): string => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);
const tokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** When the usage limit a run waited for last resets, as long as that is still ahead; else null. */
function usageLimitUntil(run: string): Date | null {
  let log: string;
  try {
    log = readFileSync(join(openStore(ROOT, run).dir, "log.jsonl"), "utf8");
  } catch {
    return null;
  }
  const last = log.split("\n").filter((l) => l.includes('"usage-limit"')).at(-1);
  if (!last) return null;
  try {
    const until = new Date((JSON.parse(last) as { until?: string }).until ?? "");
    return until.getTime() > Date.now() ? until : null;
  } catch {
    return null;
  }
}

function statusCommand(json: boolean): number {
  const run = listRuns(ROOT)[0];
  if (!run) {
    say("No orchestrator run here yet – `kataster staffellauf` starts one.");
    return 0;
  }
  const rows = Object.values(run.stories).map((s) => ({
    story: s.id,
    phase: s.phase,
    rounds: s.fixRounds,
    ms: s.steps.reduce((sum, st) => sum + st.ms, 0),
    tokens: s.steps.reduce((sum, st) => sum + (st.usage ? st.usage.input + st.usage.output + st.usage.cacheRead + st.usage.cacheWrite : 0), 0),
    reason: s.blocked ? `${s.blocked.kind}: ${s.blocked.detail}` : "",
  }));
  const limit = usageLimitUntil(run.run);
  if (json) {
    say(JSON.stringify({ run: run.run, status: run.status, branch: run.integrationBranch, stop: run.stop, pr: run.pr, usageLimitUntil: limit?.toISOString() ?? null, stories: rows }, null, 2));
    return 0;
  }
  say(`Run ${run.run} on ${run.integrationBranch} – ${run.status}${run.stop ? ` (${run.stop.reason}: ${run.stop.detail})` : ""}`);
  if (limit) say(`Usage limit: resets at ${localTime(limit)}`);
  if (!rows.length) return 0;
  const cells = [["Story", "Phase", "Rounds", "Time", "Tokens", "Reason"], ...rows.map((r) => [r.story, r.phase, String(r.rounds), minutes(r.ms), tokens(r.tokens), r.reason])];
  const width = cells[0].map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  for (const row of cells) say(row.map((c, i) => (i === row.length - 1 ? c : c.padEnd(width[i]))).join("  ").trimEnd());
  return 0;
}

// --------------------------------------------------------------------------
// The loop with its terminal
// --------------------------------------------------------------------------
/** A path for a command line: as it is when it needs no quoting, else in single quotes. */
const shellWord = (path: string): string => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`);

/**
 * What the builders changed that is the user's to apply (`proposals.ts`): per patch the paths and the finished command. Nothing
 * when no story has a proposal.
 */
export function proposalLines(runDir: string, worktree: string, stories: readonly RunState["stories"][string][]): string[] {
  const out: string[] = [];
  for (const story of stories) {
    for (const p of story.proposals ?? []) {
      out.push(`  ${story.id}: ${p.paths.join(", ")}`, `    git -C ${shellWord(worktree)} apply --3way --index ${shellWord(join(runDir, p.file))}`);
    }
  }
  if (!out.length) return [];
  return ["", "Proposed changes – apply them before you merge (builders changed files that are not theirs to change; they are in no merge):", ...out, `Then commit them in ${worktree} and push the branch.`];
}

/** Drives a run that has its state, with Ctrl+C, and prints how it ended. */
async function driveRun(state: RunState, store: Store, adapter: HarnessAdapter, config: OrchestratorConfig): Promise<{ code: number; baseRed: boolean }> {
  const drain = new AbortController();
  const abort = new AbortController();
  let signals = 0;
  const onSignal = (): void => {
    signals += 1;
    if (signals > 2) {
      // The harness processes and gate commands have process groups of their own: nothing else ends them now.
      try {
        endChildren(ROOT);
      } catch {
        // quitting comes first; the next driver ends what is left
      }
      process.exit(130);
    }
    if (signals === 1) {
      warn("interrupted – finishing the step in hand (press again to stop it)");
      drain.abort();
    } else {
      warn("stopping the step in hand (press again to quit at once)");
      abort.abort();
    }
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const result = await drive(state, { adapter, store, config, root: ROOT, now: () => new Date(), signal: abort.signal, drain: drain.signal });
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);

  const final = store.read();
  say();
  say(`Run ${state.run}: ${result.status}${result.stop ? ` – ${result.stop.reason}: ${result.stop.detail}` : ""}`);
  for (const s of Object.values(final?.stories ?? {})) say(`  ${s.id}  ${s.phase}${s.blocked ? ` (${s.blocked.kind}: ${s.blocked.detail})` : ""}`);
  const finish = result.finish;
  if (finish) {
    if (finish.pr) say(`Pull request: ${finish.pr}${finish.verify === "red" ? " (a draft: the final check is red)" : ""}`);
    else if (finish.note) say(finish.note);
    else if (finish.pushed) say(`Pushed ${state.integrationBranch}. No pull request was opened.`);
    say(`Summary: ${finish.summaryPath}`);
    if (finish.verify === "red") say(`The final check of ${state.integrationBranch} is RED – read ${join(store.dir, "final-verify.log")} before you merge.`);
  } else if (Object.keys(final?.stories ?? {}).length) {
    say(`The integration branch ${state.integrationBranch} is local.`);
  }
  const stories = Object.values(final?.stories ?? {});
  const proposed = proposalLines(store.dir, state.integrationWorktree, stories);
  if (proposed.length) for (const line of proposed) say(line);
  const waiting = finish?.waiting ?? [];
  if (waiting.length) {
    say();
    say("Waiting – ready stories that were not started because they wait for a blocked or a held story:");
    for (const w of waiting) say(`  ${w.id}  ${w.why}`);
  }
  if (store.readQuestions()?.questions.some((q) => q.appliedAt === null)) {
    say(`Questions: ${questionsDocPath(ROOT, state.run)} – answer them, then \`kataster staffellauf answers ${state.run}\`.`);
  }
  if (result.status === "stopped") {
    say(`Go on with \`kataster staffellauf resume ${state.run}${result.stop?.reason === "budget" ? " --budget-usd <n>" : ""}\`.`);
  }
  const baseRed = result.stop?.reason === "integration-red" && stories.every((s) => s.steps.length === 0);
  const code = exitCode(result, stories, waiting);
  // A finished run with a blocked story, or with ready stories that wait for one, is `finished`: `resume` refuses it, and what
  // goes on is `answers` and `retry`.
  if (code === 3 && result.status === "finished") {
    const blocked = stories.filter((s) => s.phase === "blocked");
    say(`${blocked.length ? `${blocked.map((s) => s.id).join(", ")} ${blocked.length === 1 ? "is" : "are"} blocked` : "Stories wait"}. Go on with \`kataster staffellauf answers ${state.run}\` (when the questions are answered) or \`kataster staffellauf retry ST-NNN\` – not with \`resume\`: the run is finished.`);
  }
  return { code, baseRed };
}

/**
 * The exit code of a run: 1 for a red base (a finished run the user has something to fix for), 3 for a stopped run – and for a
 * finished one that left a story blocked or ready stories waiting for one – else 0.
 */
export function exitCode(result: Pick<RunResult, "status" | "stop">, stories: readonly Pick<RunState["stories"][string], "phase">[], waiting: readonly unknown[]): number {
  if (result.status !== "finished") return 3;
  if (result.stop?.reason === "integration-red") return 1;
  return stories.some((s) => s.phase === "blocked") || waiting.length ? 3 : 0;
}

/** Takes the driver's place for `work`; another driver at work is an error. */
async function asDriver(adapter: HarnessAdapter, work: () => Promise<number>): Promise<number> {
  let taken: TakenDriver;
  try {
    taken = takeDriver(ROOT);
  } catch (e) {
    warn(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (taken.warning) warn(`warning: ${taken.warning}`);
  if (taken.orphans) warn(`warning: ${taken.orphans}`);
  try {
    return await work();
  } catch (e) {
    warn(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    await adapter.close();
    taken.release();
  }
}

/** Refuses inside a harness session (plan E5): the run commits and merges. */
function insideHarness(): boolean {
  if (!process.env.CLAUDECODE && !process.env.OPENCODE) return false;
  warn("kataster staffellauf commits and merges for you: start it in a terminal of your own, not inside a Claude Code or OpenCode session.");
  return true;
}

const adapterFor = (harness: HarnessName, config: OrchestratorConfig): HarnessAdapter =>
  harness === "claude" ? createClaudeAdapter({ permissionMode: config.claude.permissionMode }) : createOpenCodeAdapter();

/** The stories of a run that are still to be built. */
const unfinished = (run: RunState): PreflightStory[] => Object.values(run.stories).filter((s) => s.phase !== "done");

/** The `ready` stories a new run may build, only those `--stories` or `--feature` selects; none when the backlog cannot be read. */
function backlogStories(ask: SelectionAsk | null): PreflightStory[] {
  const probed = probeBacklog(ROOT);
  if (!probed.ok) return [];
  return ask ? probed.entries.filter((e) => (ask.feature !== null ? e.feature === ask.feature : ask.stories?.includes(e.id))) : probed.entries;
}

// --------------------------------------------------------------------------
// answers
// --------------------------------------------------------------------------
/** `--budget-usd`, checked the same way for `run`, `answers`, `resume` and `retry`. */
function budgetOf(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!(Number.isFinite(n) && n > 0)) usage(`--budget-usd must be a number above 0, is '${raw}'.`);
  return n;
}

/** `--max-stories`, checked the same way for `run`, `answers`, `resume` and `retry`. */
function maxStoriesOf(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) usage(`--max-stories must be a whole number from 1 up, is '${raw}'.`);
  return n;
}

/** `--base`: a name git accepts for a branch, without a leading `origin/` (the run fetches from origin itself). */
function baseOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const name = raw.trim();
  if (!name || name.startsWith("-")) usage(`--base takes the name of a branch, is '${raw}'.`);
  if (name.startsWith("origin/")) usage(`--base takes the branch, not the remote ref: --base ${name.slice("origin/".length)}`);
  if (!git(ROOT, ["check-ref-format", "--branch", name]).ok) usage(`--base takes the name of a branch, '${raw}' is none.`);
  return name;
}

async function answersCommand(argv: string[]): Promise<number> {
  const name = argv[0] && !argv[0].startsWith("-") ? argv[0] : null;
  const args = parseArgs({ usage: USAGE, values: ["--budget-usd", "--max-stories"] }, name ? argv.slice(1) : argv);
  const budgetUsd = budgetOf(args.values.get("--budget-usd"));
  const maxStories = maxStoriesOf(args.values.get("--max-stories"));
  if (insideHarness()) return 2;

  const run = name ? listRuns(ROOT).find((r) => r.run === name) : runWithOpenQuestions(ROOT);
  if (!run) {
    if (name) {
      warn(`error: no run '${name}' here`);
      return 1;
    }
    say("No run has open questions.");
    return 0;
  }
  const profile = readProfile(ROOT);
  const loaded = loadOrchestratorConfig(profile);
  const config: OrchestratorConfig = { ...loaded.config, harness: run.harness };
  const adapter = adapterFor(config.harness, config);
  if (report(await preflight(ROOT, profile, adapter, loaded.errors, { config, usd: budgetUsd ?? run.limits.budgetUsd }, unfinished(run)))) return 1;

  return asDriver(adapter, async () => {
    const answered = applyAnswers({ root: ROOT, config, profile, now: () => new Date(), run, budgetUsd, maxStories });
    if (!answered.ok) {
      warn(`error: ${answered.detail}`);
      return 1;
    }
    for (const w of answered.warnings) warn(`warning: ${w}`);
    for (const line of answered.lines) say(line);
    const go = answered.go;
    if (!go) {
      say("No story to continue and nothing applied – no run was started.");
      return 0;
    }
    say(`Run ${go.state.run} on ${go.state.integrationBranch} (from ${go.state.base}), harness ${config.harness}`);
    const result = await driveRun(go.state, go.store, adapter, config);
    if (result.baseRed && go.undo) {
      go.undo();
      say("The answers are not marked as applied: nothing was built on them.");
    }
    return result.code;
  });
}

// --------------------------------------------------------------------------
// resume and retry
// --------------------------------------------------------------------------
/** A run that is taken up again: its harness, the checks, the driver's place, its preparation and the loop. */
async function goOn(run: RunState, limits: { budgetUsd?: number; maxStories?: number }, prepare: (options: ResumeOptions) => Resumed): Promise<number> {
  const profile = readProfile(ROOT);
  const loaded = loadOrchestratorConfig(profile);
  // Harness, limits and `finish` are the run's (the last two are in its state), not the configuration's of today.
  const config: OrchestratorConfig = { ...loaded.config, harness: run.harness, finish: run.finish ?? loaded.config.finish };
  const adapter = adapterFor(config.harness, config);
  if (report(await preflight(ROOT, profile, adapter, loaded.errors, { config, usd: limits.budgetUsd ?? run.limits.budgetUsd }, unfinished(run)))) return 1;

  return asDriver(adapter, async () => {
    // Read again: what the driver before this one still wrote counts.
    const fresh = listRuns(ROOT).find((r) => r.run === run.run) ?? run;
    const prepared = prepare({ root: ROOT, config, profile, now: () => new Date(), run: fresh, ...limits });
    if (!prepared.ok) {
      warn(`error: ${prepared.detail}`);
      return 1;
    }
    for (const w of prepared.warnings) warn(`warning: ${w}`);
    say(`Run ${run.run} on ${run.integrationBranch} goes on, harness ${config.harness}`);
    return (await driveRun(prepared.state, prepared.store, adapter, config)).code;
  });
}

async function resumeCommand(argv: string[]): Promise<number> {
  const name = argv[0] && !argv[0].startsWith("-") ? argv[0] : null;
  const args = parseArgs({ usage: USAGE, values: ["--budget-usd", "--max-stories"] }, name ? argv.slice(1) : argv);
  const limits = { budgetUsd: budgetOf(args.values.get("--budget-usd")), maxStories: maxStoriesOf(args.values.get("--max-stories")) };
  if (insideHarness()) return 2;
  const runs = listRuns(ROOT);
  const run = name ? runs.find((r) => r.run === name) : runs.find((r) => r.status !== "finished");
  if (!run) {
    if (name) {
      warn(`error: no run '${name}' here`);
      return 1;
    }
    say("No run to resume.");
    return 0;
  }
  if (run.status === "finished") {
    warn(`error: run ${run.run} is finished – \`kataster staffellauf answers ${run.run}\` or \`kataster staffellauf retry ST-NNN\` continue blocked stories, \`kataster staffellauf\` starts a new run`);
    return 1;
  }
  return goOn(run, limits, resumeRun);
}

async function retryCommand(argv: string[]): Promise<number> {
  const id = argv[0]?.toUpperCase() ?? "";
  if (!/^ST-\d+$/.test(id)) usage("retry takes the ID of a blocked story, like ST-001.");
  const args = parseArgs({ usage: USAGE, values: ["--budget-usd", "--max-stories"] }, argv.slice(1));
  const limits = { budgetUsd: budgetOf(args.values.get("--budget-usd")), maxStories: maxStoriesOf(args.values.get("--max-stories")) };
  if (insideHarness()) return 2;
  const run = listRuns(ROOT).find((r) => r.stories[id]?.phase === "blocked");
  if (!run) {
    warn(`error: ${id} is not blocked in any run here`);
    return 1;
  }
  return goOn(run, limits, (options) => retryStory({ ...options, story: id }));
}

// --------------------------------------------------------------------------
// export
// --------------------------------------------------------------------------
function exportCommand(argv: string[]): number {
  const name = argv[0] && !argv[0].startsWith("-") ? argv[0] : null;
  const args = parseArgs({ usage: USAGE, values: ["--out"] }, name ? argv.slice(1) : argv);
  if (!name) usage("export takes the name of a run.");
  const out = args.values.get("--out") ?? usage("export needs --out <dir>.");
  if (insideHarness()) return 2;
  const run = listRuns(ROOT).find((r) => r.run === name);
  if (!run) {
    warn(`error: no run '${name}' here`);
    return 1;
  }
  // The command runs in the repository; a relative path belongs to where the user stands (`src/cli.mjs`).
  const dir = resolve(process.env.KATASTER_CALLER_CWD ?? process.cwd(), out);
  const done = exportRunSessions(run, dir, scriptExporter(ROOT, run.harness));
  for (const w of done.warnings) warn(`warning: ${w}`);
  for (const e of done.errors) warn(`error: ${e}`);
  const written = new Set(done.index.steps.map((s) => s.file).filter(Boolean)).size;
  say(`${written} ${written === 1 ? "session" : "sessions"} of ${done.index.steps.length} model ${done.index.steps.length === 1 ? "step" : "steps"} written to ${dir} (index.json lists every step)`);
  return done.errors.length ? 1 : 0;
}

// --------------------------------------------------------------------------
// run
// --------------------------------------------------------------------------
export async function main(argv: string[]): Promise<number> {
  const [first, ...rest] = argv;
  const word = first && !first.startsWith("-") ? first : null;
  if (word === "answers") return answersCommand(rest);
  if (word === "resume") return resumeCommand(rest);
  if (word === "retry") return retryCommand(rest);
  if (word === "export") return exportCommand(rest);
  if (word && word !== "status") usage(`Unknown command: ${word}`);
  const args = parseArgs(
    { usage: USAGE, flags: ["--check", "--dry-run", "--markdown", "--no-push", "--json"], values: ["--stories", "--feature", "--max-stories", "--parallel", "--harness", "--budget-usd", "--base"] },
    word ? rest : argv,
  );

  if (word === "status") return statusCommand(args.flags.has("--json"));
  if (args.flags.has("--markdown") && !args.flags.has("--dry-run")) usage("--markdown goes with --dry-run.");

  if (insideHarness()) return 2;

  const int = (name: string, min: number, max = Number.MAX_SAFE_INTEGER): number | undefined => {
    const raw = args.values.get(name);
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) usage(`${name} must be a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ` to ${max}` : " up"}, is '${raw}'.`);
    return n;
  };
  const maxStories = maxStoriesOf(args.values.get("--max-stories"));
  const parallel = int("--parallel", 1, 4);
  const budgetUsd = budgetOf(args.values.get("--budget-usd"));
  const harness = args.values.get("--harness");
  if (harness !== undefined && harness !== "opencode" && harness !== "claude") usage(`--harness must be opencode or claude, is '${harness}'.`);
  const ids = args.values.has("--stories") ? parseStoryIds(args.values.get("--stories") ?? "") : null;
  if (args.values.has("--stories") && !ids) usage("--stories takes story IDs like ST-001,ST-002.");
  const feature = args.values.has("--feature") ? (args.values.get("--feature") ?? "").trim() : null;
  if (feature === "") usage("--feature needs the slug of a feature.");
  if (ids && feature !== null) usage("--stories and --feature do not go together.");
  const ask: SelectionAsk | null = ids || feature !== null ? { stories: ids, feature } : null;
  const baseBranch = baseOf(args.values.get("--base"));

  const profile = readProfile(ROOT);
  const loaded = loadOrchestratorConfig(profile);
  const config: OrchestratorConfig = loaded.config;
  if (harness) config.harness = harness as HarnessName;
  if (args.flags.has("--no-push")) config.finish.push = false;
  const adapter = adapterFor(config.harness, config);

  const selected = backlogStories(ask);
  const issues = await preflight(ROOT, profile, adapter, loaded.errors, { config, usd: budgetUsd ?? config.limits.budgetUsd }, selected, baseBranch);
  issues.push(...leftoverWorktrees(ROOT, selected));
  const failed = report(issues);
  if (failed) return 1;
  // A run judges the selection on its base (`startRun`). Here only this checkout can be read, so it is a warning.
  const judged = (probe: RehearsalProbe): Selection | null => {
    const selection = ask ? selectFrom(probe, ask) : null;
    for (const e of selection?.errors ?? []) warn(`warning: a run would refuse to start, judged from this checkout: ${e}`);
    for (const w of selection?.warnings ?? []) warn(`warning: ${w}`);
    return selection;
  };
  if (args.flags.has("--check")) {
    const probed = ask ? probeRehearsal(ROOT) : null;
    if (probed?.ok) judged(probed.probe);
    else if (probed) warn(`warning: the selection was not checked: ${probed.detail}`);
    say("Checks passed – nothing was started. (The base is not verified here: that needs the integration worktree and a verify run; `kataster staffellauf` does it before the first story.)");
    return 0;
  }
  if (args.flags.has("--dry-run")) {
    const probed = probeRehearsal(ROOT);
    if (!probed.ok) {
      warn(`error: ${probed.detail}`);
      return 1;
    }
    const limits = runLimits(config.limits, { maxStories, budgetUsd });
    const only = judged(probed.probe)?.ids ?? null;
    const rehearsal = rehearse({ probe: probed.probe, only, limits });
    const base = baseBranch ?? defaultBranch(profile);
    if (args.flags.has("--markdown")) {
      for (const line of renderPlan(rehearsal, { probe: probed.probe, only, limits, base })) say(line);
      return 0;
    }
    for (const line of renderRehearsal(rehearsal, { probe: probed.probe, only, limits })) say(line);
    say(`Base branch: ${base}${baseBranch === undefined ? " (the default branch; --base picks another)" : ""} – the run is cut from it (origin/${base} after a fetch) and its pull request targets it.`);
    say("The order is the serial one: with --parallel, stories whose touches and aggregate do not overlap start together.");
    say("The base is not verified by --dry-run; `kataster staffellauf` does it before the first story.");
    return 0;
  }

  // ---- the run ----------------------------------------------------------------
  return asDriver(adapter, async () => {
    const started = startRun({ root: ROOT, config, profile, now: new Date(), only: null, select: ask, ...(baseBranch === undefined ? {} : { baseBranch }), overrides: { maxStories, budgetUsd, parallel } });
    if (!started.ok) {
      warn(`error: ${started.detail}`);
      return 1;
    }
    for (const w of started.warnings) warn(`warning: ${w}`);
    const store = openStore(ROOT, started.state.run);
    store.create(started.state);
    say(`Run ${started.state.run} on ${started.state.integrationBranch} (from ${started.state.base}), harness ${config.harness}`);
    return (await driveRun(started.state, store, adapter, config)).code;
  });
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      warn(`error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      process.exitCode = 1;
    },
  );
}
