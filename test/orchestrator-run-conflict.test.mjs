import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { TWO_FILES, integrationMoves, resolves } from "./fixtures/orchestrator/conflict.mjs";
import { BRANCH, builds, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: the conflict round – the integration branch moved on, the builder resolves the merge
// --------------------------------------------------------------------------
/** The builder, and in the same call the integration branch moves on (what a second story that merged would do). */
const buildsThenMoves = (p, over = {}) => (request) => {
  const result = builds(over, { extra: TWO_FILES })(request);
  integrationMoves(p);
  return result;
};
const events = (r) => readFileSync(join(r.store.dir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("two stories that change the same lines: after one conflict round both are on the integration branch", async () => {
  const p = project();
  const r = await launch(p, [buildsThenMoves(p), resolves()]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.equal(story.fixRounds, 1);
  assert.equal(story.mergedIn, true);
  assert.equal(r.adapter.calls.length, 2);
  // the event is the conflict's, not a failed step
  assert.ok(events(r).some((e) => e.type === "event" && e.event === "merge-conflict"));
  assert.ok(!events(r).some((e) => e.event === "step-failed"));
  assert.deepEqual(story.steps.filter((s) => s.step === "merge").map((s) => s.result), ["conflict", "merged"]);
  // what the builder is told: the files of the merge – a rebase would have named src/shared.ts only
  assert.match(r.adapter.calls[1].prompt, /Resolve the merge conflict of story ST-001/);
  assert.match(r.adapter.calls[1].prompt, /- src\/order\.ts\n- src\/shared\.ts/);
  assert.match(r.adapter.calls[1].prompt, /git commit --no-edit/);
  assert.equal(r.adapter.calls[1].session, "ses_b", "the builder's session goes on");
  // both stories' work is on the integration branch
  assert.ok(existsSync(join(r.integration, "src/helper.ts")));
  assert.equal(readFileSync(join(r.integration, "src/shared.ts"), "utf8"), "export const shared = 'both';\n");
  assert.ok(subjects(p.dir, BRANCH).includes("integration moves on: src/shared.ts"));
  assert.ok(subjects(p.dir, "st-001-extract-helper").some((s) => s.startsWith("Merge branch")), "the resolution is a merge commit on the story branch");
  assert.equal(sh(p.dir, "status", "--porcelain"), "");
});

test("a conflict until fix-rounds ends blocked, and the story's worktree is not left in the middle of a merge", async () => {
  const p = project({ limits: { maxFixRounds: 1 } });
  // the second move on the integration branch comes after the resolution – the merge conflicts again
  const again = resolves({ then: () => integrationMoves(p, [["src/shared.ts", "export const shared = 'integration-2';\n"]], "integration moves again") });
  const r = await launch(p, [buildsThenMoves(p), again]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "fix-rounds");
  assert.equal(story.fixRounds, 1);
  assert.equal(r.adapter.calls.length, 2, "no third builder call");
  const where = join(p.worktrees, "st-001");
  assert.equal(git(where, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok, false, "the merge was aborted");
  assert.equal(sh(where, "status", "--porcelain"), "");
  assert.ok(story.notes.some((n) => /merge with staffellauf\/2026-12-15 was aborted/.test(n)), story.notes.join("\n"));
  assert.ok(!subjects(p.dir, BRANCH).some((s) => s.startsWith("Merge ST-001")), "nothing of the story is on the integration branch");
});

test("a change the branch takes back itself needs no builder: the merge is clean and the story goes on with the gates", async () => {
  const p = project({ files: { "src/t.ts": "export const t = 1;\n" } });
  const r = await launch(p, [(request) => {
    const result = builds({}, { extra: [["src/t.ts", "export const t = 'story';\n"], ["src/t.ts", "export const t = 1;\n"]] })(request);
    integrationMoves(p, [["src/t.ts", "export const t = 'integration';\n"]]);
    return result;
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.equal(r.adapter.calls.length, 1, "no model call for the conflict");
  assert.equal(story.fixRounds, 0);
  assert.ok(!events(r).some((e) => e.event === "merge-conflict"));
  assert.equal(readFileSync(join(r.integration, "src/t.ts"), "utf8"), "export const t = 'integration';\n");
  assert.ok(subjects(p.dir, "st-001-extract-helper").some((s) => s.startsWith("Merge branch")));
});
