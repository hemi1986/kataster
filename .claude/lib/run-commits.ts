/**
 * Commits of a run – for the run export (`run-export.ts`).
 *
 *   commitsOf     what a shell call committed: every `git commit` of the command (`shell.ts` tells the command that
 *                 runs from text that is only passed along), paired with what git printed for it
 *   repoLookup    the same commit in a repository (`--repo`): by the hash git printed, else by its subject within
 *                 the time of the session, searched in every ref and in the reflog – with its files and diffs
 *
 * This file is the only reader of the repository. It never guesses: no match is `null`, and the export says so.
 * No imports from discovery.ts – the export runs before `npm install --prefix .claude`.
 */
import { gitRaw } from "./git.ts";
import { segments } from "./shell.ts";

export interface CommitStats {
  files: number;
  additions: number;
  deletions: number;
}
export interface PrintedCommit {
  hash: string;
  subject: string;
  stats?: CommitStats;
}
export interface ShellCommit {
  subject?: string;
  message?: string;
  hash?: string;
  stats?: CommitStats;
}
export interface CommitFile {
  path: string;
  previousPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  binary?: true;
  diff: string;
}
export interface RepoCommit {
  by: "hash" | "subject";
  hash: string;
  subject: string;
  message: string;
  stats: CommitStats;
  files: CommitFile[];
}
export interface CommitQuery {
  hash?: string;
  subject?: string;
  /** Start and end of the shell call, in ms. */
  call: [number, number];
  /** Start and end of the session, in ms. */
  window: [number, number];
}
export type CommitLookup = (query: CommitQuery) => RepoCommit | null;

export interface CommitCall {
  subject?: string;
  message?: string;
}

const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--super-prefix", "--config-env"]);
const HEREDOC_MESSAGE = /^\$\(\s*cat\s+<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?:\n|\)|$)/;
const UNRESOLVED = /\$\(|`|\$[A-Za-z_{]/;

/** Every `git commit` a command line runs, with the message when the command holds it literally. */
export function commitCalls(command: string): CommitCall[] {
  const out: CommitCall[] = [];
  for (const seg of segments(command)) {
    if (seg.head !== "git") continue;
    const words = seg.words;
    let i = words.findIndex((w) => w.split("/").pop() === "git") + 1;
    while (i < words.length && words[i].startsWith("-")) i += GIT_VALUE_OPTIONS.has(words[i]) ? 2 : 1;
    if (words[i] !== "commit") continue;
    const args = words.slice(i + 1);
    if (args.includes("--dry-run")) continue;
    const parts: string[] = [];
    let known = true;
    for (let a = 0; a < args.length; a++) {
      const arg = args[a];
      if (arg === "--") break;
      if (arg === "--message" || /^-[A-Za-z]*m$/.test(arg)) parts.push(args[++a] ?? "");
      else if (arg.startsWith("--message=")) parts.push(arg.slice("--message=".length));
      else if (
        /^(-F|--file|-C|-c|--reuse-message|--reedit-message|--fixup|--squash|--template|-t)$/.test(arg) ||
        /^--(file|reuse-message|reedit-message|fixup|squash|template)=/.test(arg)
      ) {
        known = false;
      }
    }
    const resolved = parts.map((p) => {
      const m = HEREDOC_MESSAGE.exec(p);
      // a quoted tag (<<'EOF') makes the body literal; anything else may still hold a substitution
      if (m) return m[1] || !UNRESOLVED.test(m[3]) ? m[3] : null;
      return UNRESOLVED.test(p) ? null : p;
    });
    if (!parts.length || resolved.includes(null)) known = false;
    const message = known ? (resolved as string[]).map((p) => p.trim()).filter(Boolean).join("\n\n") : undefined;
    out.push(message ? { subject: message.split("\n")[0], message } : {});
  }
  return out;
}

const COMMIT_LINE = /^\[([^\]]*?) ([0-9a-f]{7,40})\] (.*)$/;
const STAT_LINE = /^ (\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/;

/** What git printed for each commit: `[branch 1a2b3c4] Subject`, and the statistics when they follow. */
export function commitOutputs(output: string): PrintedCommit[] {
  const lines = output.split("\n").map((l) => l.replace(/\r$/, ""));
  const out: PrintedCommit[] = [];
  lines.forEach((line, i) => {
    const m = COMMIT_LINE.exec(line);
    if (!m) return;
    // the statistics follow within a few lines (`--amend` prints a date first), before the next commit
    let stats: CommitStats | undefined;
    for (const next of lines.slice(i + 1, i + 4)) {
      if (COMMIT_LINE.test(next)) break;
      const s = STAT_LINE.exec(next);
      if (s) {
        stats = { files: Number(s[1]), additions: Number(s[2] ?? 0), deletions: Number(s[3] ?? 0) };
        break;
      }
    }
    out.push({ hash: m[2], subject: m[3], ...(stats ? { stats } : {}) });
  });
  return out;
}

const NOTHING = /nothing to commit|nothing added to commit|no changes added to commit/;

/** The commits one shell call made: what the command says, paired with what git printed. */
export function commitsOf(command: string, output: string): ShellCommit[] {
  const calls = commitCalls(command);
  if (!calls.length) return [];
  const printed = commitOutputs(output);
  const free = [...printed];
  const inOrder = printed.length === calls.length;
  const failed = NOTHING.test(output);
  const out: ShellCommit[] = [];
  calls.forEach((call, i) => {
    const at = inOrder ? 0 : free.findIndex((p) => call.subject !== undefined && p.subject === call.subject);
    const line = inOrder ? printed[i] : at >= 0 ? free.splice(at, 1)[0] : undefined;
    if (!line && failed) return;
    const subject = line?.subject ?? call.subject;
    out.push({
      ...(subject !== undefined ? { subject } : {}),
      ...(call.message !== undefined && (!line || call.subject === line.subject) ? { message: call.message } : {}),
      ...(line ? { hash: line.hash } : {}),
      ...(line?.stats ? { stats: line.stats } : {}),
    });
  });
  return out;
}

const DIFF = ["-c", "core.quotePath=false"];
const DIFF_OPTIONS = ["-M", "--no-color", "--no-ext-diff", "--no-textconv"];
const STATUS: Record<string, CommitFile["status"]> = { A: "added", D: "deleted", R: "renamed" };

/** The files of one commit against its first parent (a root commit: against nothing). */
function commitFiles(root: string, hash: string): CommitFile[] {
  const parent = gitRaw(root, ["rev-parse", "--verify", "--quiet", `${hash}^1`]) !== null;
  const diff = (format: string[]): string =>
    (parent
      ? gitRaw(root, [...DIFF, "diff", ...format, ...DIFF_OPTIONS, `${hash}^1`, hash])
      : gitRaw(root, [...DIFF, "diff-tree", "--root", "-r", "--no-commit-id", ...format, ...DIFF_OPTIONS, hash])) ?? "";
  const names = diff(["--name-status", "-z"]).split("\0");
  const sections = diff(["-p"]).split(/^(?=diff --git )/m).filter((s) => s.startsWith("diff --git "));
  const files: CommitFile[] = [];
  for (let i = 0; i + 1 < names.length; ) {
    const letter = names[i][0];
    const renamed = letter === "R" || letter === "C";
    const previousPath = renamed ? names[i + 1] : undefined;
    const path = names[i + (renamed ? 2 : 1)];
    i += renamed ? 3 : 2;
    files.push({ path, ...(letter === "R" ? { previousPath } : {}), status: STATUS[letter] ?? "modified", additions: 0, deletions: 0, diff: "" });
  }
  // the patch lists the files in the same order; when it does not, no file gets a diff rather than a wrong one
  if (sections.length !== files.length) return files;
  files.forEach((file, i) => {
    const lines = sections[i].replace(/\n$/, "").split("\n");
    const first = lines.findIndex((l) => l.startsWith("@@"));
    if (lines.some((l, n) => (first < 0 || n < first) && (l.startsWith("Binary files ") || l === "GIT binary patch"))) file.binary = true;
    if (first < 0) return;
    const hunks = lines.slice(first);
    file.additions = hunks.filter((l) => l.startsWith("+")).length;
    file.deletions = hunks.filter((l) => l.startsWith("-")).length;
    const from = file.status === "added" ? "/dev/null" : `a/${file.previousPath ?? file.path}`;
    const to = file.status === "deleted" ? "/dev/null" : `b/${file.path}`;
    file.diff = [`--- ${from}`, `+++ ${to}`, ...hunks].join("\n");
  });
  return files;
}

/** A lookup in the repository at `root`; null when that is no git repository. */
export function repoLookup(root: string): CommitLookup | null {
  if (gitRaw(root, ["rev-parse", "--git-dir"]) === null) return null;
  const used = new Set<string>();
  let all: { hash: string; ms: number; subject: string }[] | null = null;
  const candidates = (): { hash: string; ms: number; subject: string }[] =>
    (all ??= (gitRaw(root, ["log", "--all", "--reflog", "--format=%H%x00%ct%x00%s"]) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, seconds, ...subject] = line.split("\0");
        return { hash, ms: Number(seconds) * 1000, subject: subject.join("\0") };
      }));
  const within = (ms: number, [from, to]: [number, number]): boolean => ms >= from - 1000 && ms <= to + 1000;

  const find = (query: CommitQuery): { by: "hash" | "subject"; hash: string } | null => {
    if (query.hash) {
      const full = gitRaw(root, ["rev-parse", "--verify", "--quiet", `${query.hash}^{commit}`])?.trim();
      if (full) return { by: "hash", hash: full };
    }
    if (!query.subject) return null;
    const inWindow = candidates().filter((c) => c.subject === query.subject && within(c.ms, query.window) && !used.has(c.hash));
    if (!inWindow.length) return null;
    // the commit the call itself made; else the earliest – a squash or a rebased copy is made after the branch commit
    const inCall = inWindow.filter((c) => within(c.ms, query.call));
    const pool = inCall.length ? inCall : inWindow;
    return { by: "subject", hash: pool.reduce((a, b) => (b.ms < a.ms ? b : a)).hash };
  };

  return (query) => {
    const found = find(query);
    if (!found) return null;
    used.add(found.hash);
    const [short, body] = (gitRaw(root, ["show", "-s", "--format=%h%x00%B", found.hash]) ?? "").split("\0");
    const message = (body ?? "").trim();
    const files = commitFiles(root, found.hash);
    return {
      by: found.by,
      hash: short.trim(),
      subject: message.split("\n")[0],
      message,
      stats: {
        files: files.length,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
      },
      files,
    };
  };
}
