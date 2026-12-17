import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { TWO_FILES, integrationMoves } from "./fixtures/orchestrator/conflict.mjs";
import { implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: a conflict round that ends blocked leaves no merge standing in the story's worktree
// --------------------------------------------------------------------------
const buildsThenMoves = (p) => (request) => {
  const result = builds({}, { extra: TWO_FILES })(request);
  integrationMoves(p);
  return result;
};

/** The merge stood in the worktree when the builder was called; now the story is blocked and the merge is gone. */
function assertLeft(p, r, kind) {
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, kind);
  const where = join(p.worktrees, "st-001");
  assert.equal(git(where, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok, false, "the merge was aborted");
  assert.equal(sh(where, "status", "--porcelain"), "");
  assert.ok(story.notes.some((n) => /merge with staffellauf\/2026-12-15 was aborted: the story is blocked/.test(n)), story.notes.join("\n"));
  assert.ok(!subjects(p.dir, BRANCH).some((s) => s.startsWith("Merge ST-001")), "nothing of the story is on the integration branch");
}

test("the builder answers blocked in the conflict round: the story is blocked and its worktree is not in the middle of a merge", async () => {
  const p = project();
  let sawMerge = false;
  const r = await launch(p, [
    buildsThenMoves(p),
    (request) => {
      sawMerge = git(request.cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;
      return ok(implemented({ result: "blocked", summary: "Which side wins?", criteria: [], questions: [question()] }));
    },
  ]);
  assert.ok(sawMerge, "the merge stood while the builder worked");
  assert.equal(r.adapter.calls.length, 2);
  assertLeft(p, r, "question");
});

test("the builder says the spec is wrong in the conflict round: the same", async () => {
  const p = project();
  const r = await launch(p, [buildsThenMoves(p), () => ok(implemented({ result: "spec-wrong", summary: "The two stories contradict.", criteria: [], questions: [question()] }))]);
  assertLeft(p, r, "spec");
});

test("a conflict round whose step fails twice blocks the story, and the merge is aborted", async () => {
  const p = project();
  const r = await launch(p, [buildsThenMoves(p), () => ok({ result: "ready" }), () => ok({ result: "ready" })]);
  assert.equal(r.adapter.calls.length, 3, "exactly one retry");
  assertLeft(p, r, "invalid-output");
});
