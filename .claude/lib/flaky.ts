/**
 * Flaky tests – the pure parts of `verify.ts`'s retry.
 *
 * A test file that fails in the suite and is green when it runs on its own failed because of timing or order, not
 * because of the code under test. Running the whole suite again until it happens to pass costs a full run per try
 * and hides which file it was. So `verify.ts` runs each failed file once more, alone: green → the step is green and
 * the file is reported as `flaky: <file>`; red again → the step is red, as before.
 *
 * The retry is conservative on purpose: it only happens when the failed files can be read from the runner's output
 * and exist, when there are few of them, and when there is a command that runs one file. A retry that cannot be shown
 * to have run the file does not count as green. `verify.retryFlaky: false` in the profile turns it off.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";

/** More failed files than this is a broken change, not flakiness: nothing is retried. */
export const MAX_RETRY_FILES = 5;

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
/** A line that reports a failure – and not one that reports a pass and merely mentions one. */
const FAIL = /\b(?:FAIL|FAILED|not ok|failed)\b|[✗✖×❌]|\btest at /;
const PASS = /^\s*(?:[✓✔√]|PASS\b|ok\b)/;
/** A path that names a test file, in the layouts of the common runners. */
const TEST_FILE =
  /(?:file:\/\/)?((?:[A-Za-z]:)?[\w@.+\-/\\()[\]]*?(?:[\w.-]+[._-](?:test|spec)\.[cm]?[jt]sx?|test_[\w-]+\.py|[\w-]+_test\.(?:py|rb|exs?)|[\w-]+_spec\.rb))(?![\w.-])/g;

/**
 * The test files a runner's output reports as failed, as `root`-relative POSIX paths, in the order they appear.
 * Only files that exist count (`exists` gets the relative path) – a path the runner printed relative to a package
 * directory is not guessed at.
 */
export function failedTestFiles(output: string, root: string, exists: (rel: string) => boolean = (rel) => existsSync(join(root, rel))): string[] {
  const found: string[] = [];
  for (const raw of output.replace(ANSI, "").split(/\r?\n/)) {
    if (!FAIL.test(raw) || PASS.test(raw)) continue;
    for (const m of raw.matchAll(TEST_FILE)) {
      const path = m[1];
      const rel = (isAbsolute(path) ? relative(root, path) : path).replaceAll("\\", "/").replace(/^\.\//, "");
      if (!rel || rel.startsWith("../") || found.includes(rel) || !exists(rel)) continue;
      found.push(rel);
    }
  }
  return found;
}

const arg = (file: string): string => (/^[\w@.+\-/]+$/.test(file) ? file : JSON.stringify(file));

export interface Retry {
  command: string;
  /** Derived from the test command instead of configured: the retry's output must name the file to count. */
  derived: boolean;
}

/**
 * The command that runs one test file: `commands.testFile` of the profile (`{file}` is replaced, or the file is
 * appended), else the test command with the file as an argument where that is what the tool does – a package
 * manager's script (`npm test -- <file>`, `pnpm test <file>`) or a runner that takes files (`vitest`, `jest`,
 * `pytest`). Null when neither applies.
 */
export function retryCommand(testCommand: string, testFile: string | undefined, file: string): Retry | null {
  const f = arg(file);
  if (testFile?.trim()) {
    const t = testFile.trim();
    return { command: t.includes("{file}") ? t.replaceAll("{file}", f) : `${t} ${f}`, derived: false };
  }
  const c = testCommand.trim();
  if (!c || /[;&|]/.test(c)) return null; // a chain of commands takes no file
  if (/^npm\s+(?:test|t|run\s+\S+)\b/.test(c)) return { command: /\s--\s/.test(c) ? `${c} ${f}` : `${c} -- ${f}`, derived: true };
  if (/^(?:pnpm|yarn|bun)\s+(?:run\s+)?\S+/.test(c)) return { command: `${c} ${f}`, derived: true };
  if (/^(?:(?:npx|bunx)\s+|pnpm\s+(?:exec|dlx)\s+)?(?:vitest|jest)\b/.test(c)) return { command: `${c} ${f}`, derived: true };
  if (/^(?:(?:python3?|uv run|poetry run)\s+(?:-m\s+)?)?pytest\b/.test(c)) return { command: `${c} ${f}`, derived: true };
  return null;
}

/** `verify.retryFlaky` of the profile: on unless it is explicitly `false`. */
export function retryEnabled(profile: unknown): boolean {
  return (profile as { verify?: { retryFlaky?: unknown } } | null | undefined)?.verify?.retryFlaky !== false;
}

/** Why the failed step is not retried; null when it is. */
export function retryRefusal(files: string[], retry: Retry | null, enabled = true): string | null {
  if (!enabled) return "the retry is turned off (`verify.retryFlaky` in .claude/project.json)";
  if (!files.length) return "no failed test file could be read from the output";
  if (files.length > MAX_RETRY_FILES) return `${files.length} test files failed – more than ${MAX_RETRY_FILES} is not flakiness`;
  if (!retry) return "no command runs one test file – set `commands.testFile` in .claude/project.json (e.g. \"npx vitest run {file}\")";
  return null;
}

/** What a runner prints when its filter matched nothing – with an option like `--passWithNoTests` that exits 0. */
const RAN_NOTHING = /\bno tests? (?:files? )?(?:found|ran|were run)\b|\bcollected 0 items\b|\b0 tests? (?:passed|ran|run)\b/i;

/**
 * A retry counts as green when it passed and – for a derived command – its output shows the file ran: the runner
 * names it, outside the lines in which a package manager echoes the command (`> vitest run "src/a.test.ts"`,
 * `$ jest src/a.test.ts`), and does not say that nothing ran.
 */
export function retryGreen(status: number | null, output: string, file: string, retry: Retry): boolean {
  if (status !== 0) return false;
  if (!retry.derived) return true;
  const said = output.replace(ANSI, "").split(/\r?\n/).filter((line) => !/^\s*[>$]\s/.test(line)).join("\n");
  return said.includes(basename(file)) && !RAN_NOTHING.test(said);
}

// --------------------------------------------------------------------------
// The log – one line per flaky file and run, next to the collected metrics
// --------------------------------------------------------------------------
export interface FlakyEntry {
  at: string;
  file: string;
  branch: string | null;
  commit: string | null;
}

export const flakyFile = (root: string): string => join(root, "docs", "stories", "metrics", "flaky.jsonl");

export function appendFlaky(root: string, entries: FlakyEntry[]): void {
  if (!entries.length) return;
  const path = flakyFile(root);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, entries.map((x) => `${JSON.stringify(x)}\n`).join(""), "utf8");
}

export function readFlaky(root: string): FlakyEntry[] {
  const path = flakyFile(root);
  if (!existsSync(path)) return [];
  const out: FlakyEntry[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const x = JSON.parse(line) as FlakyEntry;
      if (typeof x?.file === "string" && typeof x.at === "string") out.push(x);
    } catch {
      // a line a merge broke is skipped – the log is advisory
    }
  }
  return out;
}

/** The log as the report shows it: per file how often and when last, the most frequent first. */
export function flakySummary(entries: FlakyEntry[], since: number | null = null): { file: string; times: number; last: string }[] {
  const by = new Map<string, { file: string; times: number; last: string }>();
  for (const x of entries) {
    if (since !== null && Date.parse(x.at) < since) continue;
    const row = by.get(x.file) ?? { file: x.file, times: 0, last: x.at };
    row.times += 1;
    if (x.at > row.last) row.last = x.at;
    by.set(x.file, row);
  }
  return [...by.values()].sort((a, b) => b.times - a.times || a.file.localeCompare(b.file));
}
