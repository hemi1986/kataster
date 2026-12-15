/**
 * Git calls of the orchestrator: an argument list, never a shell, and a result object instead of an exception.
 * A failed call, a missing `git` and a timeout are all `ok: false`; nothing here throws.
 *
 * `stdout` is the raw output – trimming it would shift the columns of `git status --porcelain`.
 */
import { spawnSync } from "node:child_process";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** The exit code; -1 when git did not run or was stopped (a missing program, a timeout). */
  code: number;
}

export interface GitOptions {
  /** Added to the environment of the call. */
  env?: Record<string, string>;
  timeoutMs?: number;
}

export function git(cwd: string, args: string[], options: GitOptions = {}): GitResult {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: options.timeoutMs,
    // A fetch that would ask for a password fails instead of waiting for a person nobody has.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...options.env },
  });
  if (r.error) return { ok: false, stdout: r.stdout ?? "", stderr: r.stderr || r.error.message, code: -1 };
  const code = r.status ?? -1;
  return { ok: code === 0, stdout: r.stdout, stderr: r.stderr, code };
}

/** The non-empty lines of a git output, trimmed. */
export const lines = (output: string): string[] => output.split("\n").map((l) => l.trim()).filter(Boolean);

/** The text a failed call leaves for a message: its error output, else its output, else the exit code. */
export const why = (r: GitResult): string => r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`;

/**
 * The paths `git status --porcelain -z` lists, without the status columns. A rename counts as its new path.
 * Metrics are not left out here – the caller decides what is work.
 */
export function dirtyPaths(cwd: string): { ok: true; paths: string[] } | { ok: false; detail: string } {
  const r = git(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (!r.ok) return { ok: false, detail: `git status: ${why(r)}` };
  const parts = r.stdout.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) i += 1;
  }
  return { ok: true, paths };
}
