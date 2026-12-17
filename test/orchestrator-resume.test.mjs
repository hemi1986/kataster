import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { worktreeHarness } from "./fixtures/orchestrator/killed-driver.mjs";
import { BRANCH, builds, launch, project, sh, write } from "./fixtures/orchestrator/project.mjs";
import { fakeGh, hook, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: `kataster staffellauf resume` on a run that stopped – what it takes up, what it repairs and what it refuses
// --------------------------------------------------------------------------
const one = (opts = {}) => project({ stories: [["ST-001", "extract-helper", {}]], ...opts });
const runFile = (r) => readFileSync(join(r.store.dir, "run.json"), "utf8");

/** A run that Ctrl+C stopped while the builder worked: the step ended, the story is `verifying`. `costUsd` is its cost. */
async function interrupted(p, { costUsd = null } = {}) {
  const drain = new AbortController();
  const r = await launch(p, [(request) => {
    drain.abort();
    const reply = builds()(request);
    return { ...reply, usage: { ...reply.usage, costUsd } };
  }], { drain: drain.signal });
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "interrupted");
  assert.equal(r.state.stories["ST-001"].phase, "verifying");
  return r;
}

// Side by side: each case has a project of its own.
describe("resume", { concurrency: true }, () => {
  test("`auth` in the middle of the run stops it; resume goes on in a new session and finishes the story", async () => {
    const p = one();
    const r = await launch(p, [() => failure("auth", "log in first")]);
    assert.equal(r.result.stop.reason, "harness-unavailable");
    assert.equal(r.state.stories["ST-001"].phase, "implementing");
    const next = await again(p, r, { adapter: worktreeHarness() });
    assert.equal(next.result.status, "finished", JSON.stringify(next.result));
    assert.equal(next.state.stories["ST-001"].phase, "done");
    assert.equal(next.state.stop.reason, "nothing-left");
  });

  test("resume: `build` is now `resume`, so the builder is told that an earlier pass was cut off", async () => {
    const p = one();
    const r = await launch(p, [() => failure("auth")]);
    const next = await again(p, r, { script: [builds()] });
    assert.match(next.adapter.calls[0].prompt, /an earlier pass was cut off/);
    assert.equal(next.adapter.calls[0].session, null);
  });

  test("resume with a used-up budget changes nothing and names the flag; with --budget-usd the whole run gets the new limit", async () => {
    const p = one({ limits: { budgetUsd: 1 } });
    const r = await interrupted(p, { costUsd: 1.5 });
    const before = runFile(r);
    for (const budgetUsd of [undefined, 1.2]) {
      const refused = await again(p, r, { budgetUsd });
      assert.equal(refused.prepared.ok, false);
      assert.match(refused.prepared.detail, /cost budget of run 2026-12-15 is used up: \$1\.50 of \$1\.(00|20) – nothing is changed\. .*kataster staffellauf resume 2026-12-15 --budget-usd <n>/);
    }
    assert.equal(runFile(r), before);
    const next = await again(p, r, { budgetUsd: 5, adapter: worktreeHarness() });
    assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.prepared));
    assert.equal(next.state.limits.budgetUsd, 5);
  });

  test("resume on a branch that is merged: refused, nothing is changed", async () => {
    const p = one();
    const r = await interrupted(p);
    sh(r.integration, "commit", "-q", "--allow-empty", "-m", "a story of this run");
    sh(p.dir, "merge", "-q", "--no-ff", "-m", "taken", BRANCH);
    const before = runFile(r);
    const refused = await again(p, r);
    assert.equal(refused.prepared.ok, false);
    assert.match(refused.prepared.detail, /staffellauf\/2026-12-15 of run 2026-12-15 is merged or gone – nothing is changed/);
    assert.equal(runFile(r), before);
  });

  test("worktrees that somebody removed are added again from their branches; a story whose branch is gone too is refused", async () => {
    const p = one();
    const r = await interrupted(p);
    const story = join(p.worktrees, "st-001");
    rmSync(story, { recursive: true, force: true });
    rmSync(r.integration, { recursive: true, force: true });
    const next = await again(p, r, { adapter: worktreeHarness() });
    assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.prepared));

    const q = one();
    const s = await interrupted(q);
    sh(q.dir, "worktree", "remove", "--force", join(q.worktrees, "st-001"));
    sh(q.dir, "branch", "-q", "-D", "st-001-extract-helper");
    const refused = await again(q, s);
    assert.equal(refused.prepared.ok, false);
    assert.match(refused.prepared.detail, /worktree of ST-001 .* and its branch 'st-001-extract-helper' are both gone/);
  });

  test("an integration worktree that is not clean is stashed with a warning, never reset", async () => {
    const p = one();
    const r = await interrupted(p);
    write(r.integration, "src/order.ts", "export const order = 'by hand';\n");
    write(r.integration, "notes.txt", "keep me\n");
    const next = await again(p, r, { adapter: worktreeHarness() });
    assert.match(next.prepared.warnings.join("\n"), /integration worktree was not clean \(.*notes\.txt.*\) – stashed as 'kataster 2026-12-15 resume: integration worktree'/);
    assert.equal(sh(r.integration, "show", "stash@{0}^3:notes.txt"), "keep me");
    assert.equal(next.state.stories["ST-001"].phase, "done");
  });

  test("a reviewer that was cut off leaves files behind: resume stashes them and notes it, then the review runs", async () => {
    const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
    const drain = new AbortController();
    const r = await launch(p, [builds(), () => {
      drain.abort();
      return failure("rate-limit", "slow down", { retryAfterMs: 60_000 });
    }], { drain: drain.signal });
    assert.equal(r.state.stories["ST-001"].phase, "reviewing");
    write(r.state.stories["ST-001"].worktree, "scratch.txt", "half a review\n");
    const next = await again(p, r, { adapter: worktreeHarness() });
    const story = next.state.stories["ST-001"];
    assert.ok(story.notes.some((n) => /code-reviewer left 1 uncommitted path \(stashed\): scratch\.txt/.test(n)), JSON.stringify(story.notes));
    assert.equal(story.phase, "done");
  });

  test("`finish-failed`, then resume: only the finish runs again – no further story starts", async () => {
    const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "second-thing", {}]], limits: { maxStories: 1 } });
    const bare = withOrigin(p);
    const gh = fakeGh(p, { createUrl: "https://github.example/shop/pull/12" });
    hook(p, "pre-push", 'echo "no push today" >&2\nexit 1');
    const r = await launch(p, [builds()]);
    assert.equal(r.result.stop.reason, "finish-failed");
    rmSync(join(p.dir, ".git", "hooks", "pre-push"));
    const next = await again(p, r, { script: [] });
    assert.equal(next.result.status, "finished", JSON.stringify(next.result));
    assert.equal(next.adapter.calls.length, 0);
    assert.deepEqual(Object.keys(next.state.stories), ["ST-001"]);
    assert.equal(next.state.pr, "https://github.example/shop/pull/12");
    assert.ok(sh(bare, "rev-parse", `refs/heads/${BRANCH}`));
    assert.ok(gh.calls().length > 0);
    assert.ok(!existsSync(join(p.worktrees, "st-002")));
  });
});
