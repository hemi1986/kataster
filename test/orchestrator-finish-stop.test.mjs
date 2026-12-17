import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, hook, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: Ctrl+C during the finish, and a run without a merged story
// --------------------------------------------------------------------------
const remoteBranch = (bare) => git(bare, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]);

test("Ctrl+C during the final check: the run is stopped as interrupted, nothing is pushed", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, {});
  const abort = new AbortController();
  const r = await launch(p, [builds()], { signal: abort.signal, onSay: (l) => { if (/^checking staffellauf\/.* \(final verify/.test(l)) abort.abort(); } });
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "interrupted");
  assert.match(r.result.stop.detail, /during the final check/);
  assert.equal(remoteBranch(bare).ok, false);
  assert.deepEqual(gh.calls(), []);
});

test("Ctrl+C during the push ends the push, even one a pre-push hook holds, and stops the run as interrupted", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, {});
  hook(p, "pre-push", "sleep 60");
  const abort = new AbortController();
  const started = Date.now();
  const r = await launch(p, [builds()], { signal: abort.signal, onSay: (l) => { if (/^pushing staffellauf\//.test(l)) setTimeout(() => abort.abort(), 300); } });
  assert.ok(Date.now() - started < 30_000, "the hook was ended, not waited for");
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "interrupted");
  assert.match(r.result.stop.detail, /during the push/);
  assert.equal(remoteBranch(bare).ok, false);
  assert.deepEqual(gh.calls(), []);
});

test("without a merged story only the summary is written: no check, no push, no pull request", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, {});
  const r = await launch(p, [() => ok(implemented({ result: "blocked", summary: "needs a decision", questions: [question({ question: "Which tax rate?" })] }))]);
  assert.equal(r.result.status, "finished");
  assert.equal(r.state.stories["ST-001"].phase, "blocked");
  assert.equal(r.result.finish.verify, "skipped");
  assert.equal(r.result.finish.pushed, false);
  assert.ok(!existsSync(join(r.store.dir, "final-verify.log")), "no check");
  assert.equal(remoteBranch(bare).ok, false);
  assert.deepEqual(gh.calls(), []);
  const text = readFileSync(join(r.store.dir, "summary.md"), "utf8");
  assert.match(text, /No story was merged: nothing was checked, pushed or opened\./);
  assert.match(text, /## Stories not merged\n\n- ST-001 – extract helper – blocked \(question\): needs a decision/);
  assert.match(text, /## Open questions\n\n- \*\*ST-001\*\* · domain · builder · blocks the story: Which tax rate\?/);
});
