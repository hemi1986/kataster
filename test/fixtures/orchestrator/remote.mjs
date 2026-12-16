/**
 * A remote for the tests of the finish: a bare repository as `origin` and a `gh` on the PATH that is the stand-in of
 * `fake-gh.mjs`. Nothing here reaches a real remote or the real `gh`: the PATH of this process is changed, so every child
 * it starts – the driver's `gh` included – finds the stand-in first.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readProfile } from "../../../.claude/orchestrator/driver.ts";
import { git } from "../../../.claude/orchestrator/git.ts";
import { sh } from "./project.mjs";

const stand = resolve(dirname(fileURLToPath(import.meta.url)), "fake-gh.mjs");

/** A bare repository as `origin`; `main` is pushed and fetched, `review.pullRequest` is `gh`. Returns the bare repository's path. */
export function withOrigin(p, { pullRequest = "gh", profile = {} } = {}) {
  const bare = join(p.scratch, "origin.git");
  const made = git(p.scratch, ["init", "--bare", "-q", "-b", "main", bare]);
  if (!made.ok) throw new Error(made.stderr);
  const file = join(p.dir, ".claude", "project.json");
  const edited = JSON.parse(readFileSync(file, "utf8"));
  edited.review = { ...edited.review, pullRequest };
  Object.assign(edited, profile);
  writeFileSync(file, `${JSON.stringify(edited, null, 2)}\n`);
  sh(p.dir, "commit", "-q", "-am", "the review goes through gh");
  sh(p.dir, "remote", "add", "origin", bare);
  sh(p.dir, "push", "-q", "origin", "main");
  sh(p.dir, "fetch", "-q", "origin");
  p.profile = readProfile(p.dir);
  return bare;
}

/** Puts `gh` – the stand-in – first on the PATH. `set` changes what it answers; `calls` is what it was asked. */
export function fakeGh(p, state = {}) {
  const dir = join(p.scratch, "fake-gh");
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "gh");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${stand}" "$@"\n`);
  chmodSync(file, 0o755);
  process.env.FAKE_GH_DIR = dir;
  process.env.PATH = `${bin}${delimiter}${process.env.PATH.split(delimiter).filter((d) => !d.endsWith(`${join("fake-gh", "bin")}`)).join(delimiter)}`;
  const set = (next) => writeFileSync(join(dir, "state.json"), JSON.stringify(next));
  set(state);
  return {
    set,
    calls: () => {
      try {
        return readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch {
        return [];
      }
    },
  };
}

/** A hook of the main checkout (hooks are shared by the worktrees): `body` is the script after the shebang. */
export function hook(p, name, body) {
  const file = join(p.dir, ".git", "hooks", name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}
