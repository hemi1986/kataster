import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { finishRun, pushRefusal } from "../.claude/orchestrator/finish.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { commit } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, hook, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: what the finish does when it cannot go on – and what it never does
// --------------------------------------------------------------------------
const URL = "https://github.example/shop/pull/12";
const remoteBranch = (bare) => git(bare, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]);
const deps = (p, r, over = {}) => ({ root: p.dir, store: r.store, config: p.config, profile: p.profile, signal: new AbortController().signal, now: () => new Date(), say: () => {}, stop: null, ...over });

test("a push that fails stops the run with finish-failed; the same call again, after the cause is gone, pushes and opens the pull request", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  hook(p, "pre-push", 'echo "no push today" >&2\nexit 1');
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "finish-failed");
  assert.match(r.result.stop.detail, /git push staffellauf\/2026-12-15 failed \(exit 1\).*no push today/s);
  assert.equal(r.state.status, "stopped");
  assert.equal(r.state.stories["ST-001"].phase, "done", "the stories are done and stay so");
  assert.equal(remoteBranch(bare).ok, false);
  assert.deepEqual(gh.calls(), [], "no pull request without a push");
  assert.ok(existsSync(join(r.store.dir, "summary.md")), "the summary was written before");
  assert.ok(existsSync(r.integration), "the worktree stays");

  writeFileSync(join(p.dir, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n");
  const again = await finishRun(deps(p, r));
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.report.pr, URL);
  assert.equal(remoteBranch(bare).stdout.trim(), sh(p.dir, "rev-parse", BRANCH));
  assert.equal(r.store.read().pr, URL);
  // and once more: the pull request is open now, so it is edited and nothing is opened twice
  gh.set({ open: [{ url: URL, number: 12 }] });
  const third = await finishRun(deps(p, r));
  assert.equal(third.ok, true);
  assert.deepEqual(gh.calls().slice(-2).map((c) => c.args.slice(0, 2).join(" ")), ["pr list", "pr edit"]);
});

test("a failing gh stops the run with finish-failed after the push", async () => {
  const p = project();
  const bare = withOrigin(p);
  fakeGh(p, { failCreate: true });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "finish-failed");
  assert.match(r.result.stop.detail, /gh pr create failed \(exit 1\).*the stand-in was told to/s);
  assert.equal(remoteBranch(bare).ok, true, "the push is done and stays");
  assert.equal(r.state.pr, null);
});

test("a rejected push is never forced: the branch of origin is as it was", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, {});
  // Someone else's branch of the same name on origin, with a history of its own (not fetched here, so the run keeps its name).
  const other = join(p.scratch, "other");
  sh(p.scratch, "clone", "-q", bare, other);
  sh(other, "config", "user.email", "o@example.test");
  sh(other, "config", "user.name", "O");
  sh(other, "checkout", "-q", "-b", BRANCH);
  commit(other, "theirs.txt", "someone else's work\n", "theirs");
  sh(other, "push", "-q", "origin", BRANCH);
  const theirs = sh(bare, "rev-parse", `refs/heads/${BRANCH}`);
  const r = await launch(p, [builds()]);
  assert.equal(r.result.stop.reason, "finish-failed");
  assert.match(r.result.stop.detail, /git push .* failed/);
  assert.equal(sh(bare, "rev-parse", `refs/heads/${BRANCH}`), theirs, "not overwritten");
  assert.deepEqual(gh.calls(), []);
});

test("the push is refused before it starts for the default branch and for a branch that is not the run's staffellauf/ branch", async () => {
  assert.equal(pushRefusal("main", {}), "refusing to push 'main': it is the default branch");
  assert.equal(pushRefusal("develop", { repo: { defaultBranch: "develop" } }), "refusing to push 'develop': it is the default branch");
  assert.match(pushRefusal("feature/x", {}), /refusing to push 'feature\/x': a run pushes only its own staffellauf\/ branch/);
  assert.equal(pushRefusal("staffellauf/2026-12-15", {}), null);
  assert.equal(pushRefusal("marathon/2026-12-15", {}), null, "a run from before the rename is pushed on its own branch");
  assert.match(pushRefusal("marathon", {}), /a run pushes only its own staffellauf\/ branch/);
  assert.match(pushRefusal("staffellauf-x/1", {}), /a run pushes only its own staffellauf\/ branch/);

  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, {});
  const r = await launch(p, [builds()]);
  const mainBefore = sh(bare, "rev-parse", "refs/heads/main");
  const asked = gh.calls().length;
  r.store.update((st) => ({ ...st, integrationBranch: "main" }));
  const outcome = await finishRun(deps(p, r));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "finish-failed");
  assert.match(outcome.detail, /refusing to push 'main': it is the default branch/);
  assert.equal(sh(bare, "rev-parse", "refs/heads/main"), mainBefore);
  assert.equal(gh.calls().length, asked, "gh was not called again");
});
