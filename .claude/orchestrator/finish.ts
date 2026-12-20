/**
 * The finish of a run (plan T11): what happens once no story is left to start and the run is not stopped.
 *
 *   1. no story merged   only `summary.md`; no check, no push, no pull request
 *   2. final check       `verify.ts` on the integration branch, without `--reuse` – the one run that sees what the pull
 *                        request holds. Red does not stop the finish: the pull request is a draft and the first line of
 *                        the summary says so
 *   3. summary           `<run>/summary.md` (`summary.ts`), redacted: it holds absolute paths and refused commands
 *   4. push              `git push -u origin refs/heads/<b>:refs/heads/<b>`, never `--force`, never the default branch
 *                        and never the run's base branch
 *   5. pull request      `gh pr list --head <b> --state open` – found: `gh pr edit` (and, with a red check, `gh pr ready
 *                        --undo` for one that is not a draft yet; green never changes the state), else `gh pr create`
 *                        against the run's base branch (`runBase`: `--base`, else the default branch)
 *
 * `finishRun` can be called again after it failed: the check runs again, a push of what is there is no harm, and an open
 * pull request is edited, not opened a second time. `resume` (T13) calls it that way. The integration worktree stays –
 * the questions (T12) need it.
 *
 * Nothing here throws for a git, a `gh` or a process failure; the outcome says what went wrong.
 */
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { readFileSync } from "node:fs";
import { type FlakyEntry, appendFlaky } from "../lib/flaky.ts";
import { redactor } from "../lib/redact.ts";
import type { OrchestratorConfig } from "./config.ts";
import { git, lines, why } from "./git.ts";
import { FLAKY_LOG, resetFlakyLog, runCommand, runVerify } from "./gates.ts";
import type { Store } from "./store.ts";
import { prBody, prTitle, renderSummary, type SummaryFacts } from "./summary.ts";
import type { RunState } from "./types.ts";
import { heldStories, type Waiting, waitingStories } from "./scheduler.ts";
import { defaultBranch, probeBacklog, RUN_BRANCH_PREFIXES, RUN_PREFIX, runBase } from "./worktree.ts";

type Obj = Record<string, unknown>;

export interface FinishDeps {
  /** The main checkout. */
  root: string;
  store: Store;
  config: Pick<OrchestratorConfig, "finish" | "gates">;
  profile: Obj;
  signal: AbortSignal;
  /** Ctrl+C once: the part of the finish in hand ends, the next one does not start. */
  drain?: AbortSignal;
  now: () => Date;
  say: (line: string) => void;
  /** Why the run ended (the driver's reason), for the summary. */
  stop: { reason: string; detail: string } | null;
}

/** What the finish did, for the terminal and the exit code. */
export interface FinishReport {
  /** Absolute path of `summary.md`. */
  summaryPath: string;
  verify: "green" | "red" | "skipped";
  pushed: boolean;
  /** The pull request that was opened or edited. */
  pr: string | null;
  /** Why there is no push or no pull request, for the terminal; null when both happened (or none was wanted). */
  note: string | null;
  /** Ready stories that were not started because they wait for a blocked or a held story. */
  waiting: Waiting[];
}

export type FinishOutcome =
  | { ok: true; report: FinishReport }
  | { ok: false; reason: "interrupted" | "finish-failed"; detail: string; report: FinishReport };

const tail = (text: string, max = 800): string => (text.length > max ? `…${text.slice(-max)}` : text).trim();

/** What the finish is to do: the run's own copy (fixed at its start), else the configuration. */
export const finishFlags = (run: Pick<RunState, "finish">, config: Pick<OrchestratorConfig, "finish">): { push: boolean; pullRequest: boolean } => run.finish ?? config.finish;

/** The test files the check of the base found flaky: the `base-verify` entries of `log.jsonl`. */
function baseFlakyOf(store: Store): string[] {
  const out = new Set<string>();
  let text = "";
  try {
    text = readFileSync(join(store.dir, "log.jsonl"), "utf8");
  } catch {
    return [];
  }
  for (const line of text.split("\n")) {
    if (!line.includes('"base-verify"')) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; flaky?: unknown };
      if (entry.type === "base-verify" && Array.isArray(entry.flaky)) for (const f of entry.flaky) if (typeof f === "string") out.add(f);
    } catch {
      // a line that does not parse is skipped – the log is advisory
    }
  }
  return [...out];
}

/**
 * Why a push is refused before it starts, or null. The integration branch is the only branch this run pushes – never the
 * default branch, never the run's base branch (`--base`).
 */
export function pushRefusal(branch: string, profile: Obj, baseBranch?: string): string | null {
  if (branch === defaultBranch(profile)) return `refusing to push '${branch}': it is the default branch`;
  if (baseBranch !== undefined && branch === baseBranch) return `refusing to push '${branch}': it is the base branch of the run`;
  if (!RUN_BRANCH_PREFIXES.some((prefix) => branch.startsWith(`${prefix}/`))) return `refusing to push '${branch}': a run pushes only its own ${RUN_PREFIX}/ branch`;
  return null;
}

/** The last URL a command printed. */
const lastUrl = (output: string): string | null => lines(output).reverse().find((l) => /^https?:\/\/\S+$/.test(l)) ?? null;

export async function finishRun(deps: FinishDeps): Promise<FinishOutcome> {
  const { root, store, config, profile, signal, say } = deps;
  const interrupted = (): boolean => signal.aborted || deps.drain?.aborted === true;
  const run = store.read();
  if (!run) throw new Error("the state of the run is gone");
  const where = run.integrationWorktree;
  const timeoutMs = run.limits.gateTimeoutMinutes * 60_000;
  const flags = finishFlags(run, config);
  const merged = Object.values(run.stories).filter((s) => s.phase === "done").length;
  const summaryPath = store.path("summary.md");
  const report: FinishReport = { summaryPath, verify: "skipped", pushed: false, pr: null, note: null, waiting: [] };
  const failed = (reason: "interrupted" | "finish-failed", detail: string): FinishOutcome => ({ ok: false, reason, detail, report });
  const backlog = profile.backlog;
  const review = profile.review;
  const tracker = backlog !== null && typeof backlog === "object" && typeof (backlog as Obj).provider === "string" ? ((backlog as Obj).provider as string) : null;
  const viaGh = review !== null && typeof review === "object" && (review as Obj).pullRequest === "gh";

  // ---- what will be delivered -------------------------------------------------
  const remotes = git(where, ["remote"]);
  const hasOrigin = remotes.ok && lines(remotes.stdout).includes("origin");
  const delivery: string[] = [];
  let wantsPush = merged > 0 && flags.push;
  if (merged > 0 && !flags.push) delivery.push("Not pushed: pushing is switched off (`finish.push` in `.claude/project.json`, or `--no-push`). The branch is local.");
  else if (merged > 0 && !hasOrigin) {
    wantsPush = false;
    delivery.push("Not pushed: this repository has no remote `origin`. The branch is local.");
  }
  const wantsPr = wantsPush && flags.pullRequest && viaGh;
  if (wantsPush && !wantsPr) delivery.push(`No pull request is opened: ${!flags.pullRequest ? "`finish.pullRequest` is off" : "`review.pullRequest` in `.claude/project.json` is not \"gh\""}.`);
  report.note = delivery.length ? delivery.map((d) => d.replace(/`/g, "")).join(" ") : null;

  // What waits for a blocked or a held story: the ready stories of the integration branch that this run did not start.
  const probed = probeBacklog(where);
  if (probed.ok) report.waiting = waitingStories({ entries: probed.entries, stories: run.stories, held: heldStories(run.stories), only: run.only });
  else say(`warning: the stories that wait could not be listed – ${probed.detail}`);

  const facts: SummaryFacts = { verify: null, baseFlaky: baseFlakyOf(store), finalFlaky: [], delivery, tracker, stop: deps.stop, waiting: report.waiting, runDir: relative(root, store.dir) };
  const redact = redactor({ directories: [root, dirname(where)], home: homedir(), tmp: tmpdir(), users: [], extra: [], env: process.env });
  /** Renders from the state as it is now, writes `summary.md` and returns the text. */
  const write = (): string => {
    const text = redact.text(renderSummary(store.read() ?? run, facts));
    store.writeText("summary.md", text);
    return text;
  };

  // ---- 1. no story merged --------------------------------------------------------
  if (merged === 0) {
    write();
    report.note = "No story was merged: nothing was checked, pushed or opened.";
    return { ok: true, report };
  }

  // ---- 2. the final check --------------------------------------------------------
  if (interrupted()) return failed("interrupted", "the run was interrupted before the final check");
  say(`checking ${run.integrationBranch} (final verify, without reuse)`);
  const started = Date.now();
  const verified = await runVerify({
    worktree: where,
    env: { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: run.run, KATASTER_SLOT: "0" },
    e2e: config.gates.e2e,
    timeoutMs,
    logFile: store.path("final-verify.log"),
    signal,
    reuse: false,
  });
  // What verify.ts appended to the flaky log is the run's, not the branch's: it is written below, once.
  resetFlakyLog(where);
  // A red check stays red; what follows it does not start any more.
  if (interrupted()) return failed("interrupted", "the run was interrupted during the final check");
  store.log({ type: "final-verify", ok: verified.result.ok, ms: Math.max(0, Date.now() - started), flaky: verified.flaky });
  const green = verified.result.ok;
  report.verify = green ? "green" : "red";
  facts.verify = { ok: green, summary: verified.result.summary };
  facts.finalFlaky = verified.flaky;
  if (!green) say(`warning: the final check is red (${verified.result.summary}) – the pull request will be a draft; log: ${store.path("final-verify.log")}`);

  if (verified.flaky.length) {
    const head = git(where, ["rev-parse", "HEAD"]);
    const at = deps.now().toISOString();
    const entries: FlakyEntry[] = verified.flaky.map((file) => ({ at, file, branch: run.integrationBranch, commit: head.ok ? head.stdout.trim() : null }));
    // Ignored (`artifacts.commitMetrics: false`): the main checkout keeps the log and nothing is committed for it.
    const ignored = git(where, ["check-ignore", "-q", FLAKY_LOG]).ok;
    try {
      appendFlaky(ignored ? root : where, entries);
    } catch (error) {
      return failed("finish-failed", `writing the flaky log: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!ignored) {
      const added = git(where, ["add", "--", FLAKY_LOG]);
      const committed = added.ok ? git(where, ["commit", "-q", "-m", `${run.run}: log the flaky tests of the final check`, "--", FLAKY_LOG]) : added;
      if (!committed.ok) return failed("finish-failed", `committing the flaky log: ${tail(why(committed))}`);
    }
  }

  // ---- 3. the summary ------------------------------------------------------------
  const text = write();
  say(`summary: ${summaryPath}`);

  // ---- 4. push ----------------------------------------------------------------------
  if (!wantsPush) return { ok: true, report };
  const branch = run.integrationBranch;
  const refused = pushRefusal(branch, profile, runBase(run, profile));
  if (refused) return failed("finish-failed", refused);
  if (interrupted()) return failed("interrupted", "the run was interrupted before the push");
  say(`pushing ${branch}`);
  const pushed = await runCommand("git", ["push", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], {
    cwd: where,
    env: { GIT_TERMINAL_PROMPT: "0" },
    timeoutMs,
    signal,
  });
  if (pushed.aborted) return failed("interrupted", "the run was interrupted during the push");
  if (pushed.timedOut) return failed("finish-failed", `git push timed out after ${run.limits.gateTimeoutMinutes} min (a pre-push hook runs here too): ${tail(pushed.output)}`);
  if (pushed.code !== 0) return failed("finish-failed", `git push ${branch} failed (exit ${pushed.code}): ${tail(pushed.output)}`);
  report.pushed = true;
  store.log({ type: "push", branch });

  // ---- 5. pull request ---------------------------------------------------------------
  if (!wantsPr) return { ok: true, report };
  if (interrupted()) return failed("interrupted", "the run was interrupted before the pull request");
  const gh = (args: string[]): Promise<Awaited<ReturnType<typeof runCommand>>> => runCommand("gh", args, { cwd: where, env: { GH_PROMPT_DISABLED: "1" }, timeoutMs, signal });
  const problem = (what: string, r: Awaited<ReturnType<typeof runCommand>>): FinishOutcome | null => {
    if (r.aborted) return failed("interrupted", `the run was interrupted during ${what}`);
    if (r.timedOut) return failed("finish-failed", `${what} timed out after ${run.limits.gateTimeoutMinutes} min`);
    if (r.code !== 0) return failed("finish-failed", `${what} failed (exit ${r.code}): ${tail(r.output)}`);
    return null;
  };

  say("pull request");
  const listed = await gh(["pr", "list", "--head", branch, "--state", "open", "--json", "url,number,isDraft"]);
  const listProblem = problem(`gh pr list --head ${branch}`, listed);
  if (listProblem) return listProblem;
  let open: { url: string; number: number; isDraft: boolean }[];
  try {
    const json = listed.output.slice(listed.output.indexOf("["), listed.output.lastIndexOf("]") + 1);
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) throw new Error("not a list");
    open = parsed
      .filter((p): p is { url: string; number: number; isDraft?: unknown } => p !== null && typeof p === "object" && typeof (p as Obj).url === "string" && Number.isInteger((p as Obj).number))
      .map((p) => ({ url: p.url, number: p.number, isDraft: p.isDraft === true }));
  } catch {
    return failed("finish-failed", `gh pr list printed no list of pull requests: ${tail(listed.output, 300)}`);
  }

  const body = prBody(text, relative(root, summaryPath));
  const bodyFile = body.cut ? store.writeText("pr-body.md", body.body) : summaryPath;
  const title = prTitle(store.read() ?? run);
  let url: string | null;
  if (open.length) {
    const edited = await gh(["pr", "edit", String(open[0].number), "--title", title, "--body-file", bodyFile]);
    const editProblem = problem(`gh pr edit ${open[0].number}`, edited);
    if (editProblem) return editProblem;
    // A red final check turns a pull request that is ready into a draft; a green one never changes the state – leaving
    // a draft is the user's call.
    if (!green && !open[0].isDraft) {
      const undone = await gh(["pr", "ready", String(open[0].number), "--undo"]);
      const undoProblem = problem(`gh pr ready ${open[0].number} --undo`, undone);
      if (undoProblem) return undoProblem;
    }
    url = open[0].url;
  } else {
    const created = await gh(["pr", "create", "--base", runBase(run, profile), "--head", branch, "--title", title, "--body-file", bodyFile, ...(green ? [] : ["--draft"])]);
    const createProblem = problem("gh pr create", created);
    if (createProblem) return createProblem;
    url = lastUrl(created.output);
    if (!url) return failed("finish-failed", `gh pr create printed no URL: ${tail(created.output, 300)}`);
  }
  report.pr = url;
  store.update((st) => {
    st.pr = url;
    return st;
  });
  store.log({ type: "pull-request", url, draft: !green, edited: open.length > 0 });
  return { ok: true, report };
}
