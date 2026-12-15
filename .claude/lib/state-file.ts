/**
 * A state file with one writer at a time: the lock (`<path>.lock`, created exclusively, naming its holder) and the
 * atomic write (a temp file in the same directory, then a rename).
 *
 * The marathon (`lib/marathon.ts`, which re-exports these) and the orchestrator (`orchestrator/store.ts`) write
 * their state through it. No import from `discovery.ts`: a caller that works on another checkout than the one this
 * file sits in passes the path it wants shown (`LockOptions.rel`).
 */
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

/** The lock could not be taken: a live writer holds it and did not let go in time. */
export class StateLockError extends Error {}

export interface LockOptions {
  /** How long to wait for a lock another writer holds. */
  waitMs?: number;
  /** A lock older than this belongs to a writer that hangs or died on another host. */
  staleMs?: number;
  warn?: (message: string) => void;
  /** The script that writes the locked file, for the text of the error. */
  owner?: string;
  /** How a path is shown in a message; default: as given. */
  rel?: (path: string) => string;
  /** The error for a lock that stays taken; default `StateLockError`. */
  fail?: (message: string) => Error;
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Why the lock file is stale, or null while its writer may still be at work. */
function staleReason(lock: string, staleMs: number): { reason: string; content: string } | null {
  let content: string;
  let age: number;
  try {
    content = readFileSync(lock, "utf8");
    age = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return null; // gone in the meantime – the next attempt takes it
  }
  let holder: { pid?: unknown; host?: unknown; at?: unknown } | null = null;
  try {
    holder = JSON.parse(content);
  } catch {
    // a writer died between creating the file and writing who it is
    return age > 2000 ? { reason: "no holder recorded", content } : null;
  }
  const who = `pid ${String(holder?.pid ?? "?")}, since ${String(holder?.at ?? "?")}`;
  if (holder?.host === hostname() && Number.isInteger(holder?.pid)) {
    try {
      process.kill(holder.pid as number, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") return { reason: `${who} – that process is gone`, content };
    }
  }
  return age > staleMs ? { reason: `${who} – held for ${Math.round(age / 1000)} s`, content } : null;
}

/**
 * Takes `<path>.lock` and returns the function that gives it back. The lock file is created exclusively and names
 * its holder; a lock whose process is gone, or that is older than `staleMs`, is broken with a warning. A live lock
 * is waited for; when it does not go away the call fails rather than write next to another writer.
 */
export function acquireLock(path: string, opts: LockOptions = {}): () => void {
  const waitMs = opts.waitMs ?? Number(process.env.KATASTER_MARATHON_LOCK_WAIT_MS ?? 10_000);
  const staleMs = opts.staleMs ?? 60_000;
  const warn = opts.warn ?? ((m: string) => console.error(`⚠ ${m}`));
  const owner = opts.owner ?? "the script that writes it";
  const show = opts.rel ?? ((p: string) => p);
  const fail = opts.fail ?? ((m: string) => new StateLockError(m));
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const stale = staleReason(lock, staleMs);
      if (stale) {
        // Break only the lock that was judged: another process may have replaced it since.
        let still = false;
        try {
          still = readFileSync(lock, "utf8") === stale.content;
        } catch {
          // gone already
        }
        if (still) {
          warn(`stale lock ${show(lock)} (${stale.reason}) – broken`);
          rmSync(lock, { force: true });
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw fail(`${show(path)} is locked by another writer – try again, or remove ${show(lock)} when no ${owner} is running`);
      }
      sleep(25);
    }
  }
  let held = true;
  const release = (): void => {
    if (!held) return;
    held = false;
    rmSync(lock, { force: true });
    process.off("exit", release);
  };
  // A command that exits while it holds the lock must not leave it behind for the next one to break.
  process.on("exit", release);
  return release;
}

/** Runs `fn` while holding `<path>.lock`. */
export function withStateLock<T>(path: string, fn: () => T, opts: LockOptions = {}): T {
  const release = acquireLock(path, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

/** Atomic JSON write: a temp file in the same directory, then a rename. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}
