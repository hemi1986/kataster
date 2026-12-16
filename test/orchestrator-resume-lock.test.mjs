import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { worktreeHarness } from "./fixtures/orchestrator/killed-driver.mjs";
import { builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: a git that was killed leaves `index.lock` behind – `resume` and `retry` refuse, they delete nothing
// --------------------------------------------------------------------------
const one = () => project({ stories: [["ST-001", "extract-helper", {}]] });
const runFile = (r) => readFileSync(join(r.store.dir, "run.json"), "utf8");
const lockOf = (worktree) => resolve(worktree, sh(worktree, "rev-parse", "--git-path", "index.lock"));

/** Refused while the lock is there, with nothing changed; after deleting it the story gets done. */
async function refusedThenDone(p, r, worktree, options = {}) {
  const lock = lockOf(worktree);
  writeFileSync(lock, "");
  const before = runFile(r);
  const refused = await again(p, r, options);
  assert.equal(refused.prepared.ok, false);
  assert.ok(refused.prepared.detail.includes(lock), refused.prepared.detail);
  assert.match(refused.prepared.detail, /a git that was cut off left the lock behind.*no git is at work.*delete the file and call the command again/);
  assert.equal(runFile(r), before);
  assert.ok(existsSync(lock), "nothing deletes it for the user");
  rmSync(lock);
  const next = await again(p, r, { ...options, adapter: worktreeHarness() });
  assert.ok(next.prepared.ok, next.prepared.detail);
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.state.stories["ST-001"]));
}

/** A run that Ctrl+C stopped while the builder worked. */
async function interrupted(p) {
  const drain = new AbortController();
  const r = await launch(p, [(request) => {
    drain.abort();
    return builds()(request);
  }], { drain: drain.signal });
  assert.equal(r.state.stories["ST-001"].phase, "verifying");
  return r;
}

describe("a lock left behind", { concurrency: true }, () => {
  test("resume: in the story's worktree", async () => {
    const p = one();
    const r = await interrupted(p);
    await refusedThenDone(p, r, r.state.stories["ST-001"].worktree);
  });

  test("resume: in the integration worktree", async () => {
    const p = one();
    const r = await interrupted(p);
    await refusedThenDone(p, r, r.integration);
  });

  test("retry: in the story's worktree", async () => {
    const p = one();
    const r = await launch(p, [() => failure("crash", "a"), () => failure("crash", "b")]);
    assert.equal(r.state.stories["ST-001"].blocked.kind, "step-failed");
    await refusedThenDone(p, r, r.state.stories["ST-001"].worktree, { story: "ST-001" });
  });
});
