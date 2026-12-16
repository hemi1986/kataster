import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stepEnv } from "../.claude/orchestrator/driver.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { commit, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, RUN, builds, checkout, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// One story from `ready` to `done`
// --------------------------------------------------------------------------
test("a story of the fast lane goes from ready to done on the integration branch, and the main checkout stays as it was", async () => {
  const p = project();
  const before = checkout(p.dir);
  const r = await launch(p, [builds()], { only: ["ST-001"] });

  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.match(story.mergeCommit, /^[0-9a-f]{40}$/);
  assert.deepEqual(story.steps.map((s) => s.step).filter((s) => s !== "gates"), ["implement", "merge"]);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.equal(r.adapter.left, 0);

  // The commits: start, the builder's, the merge, done.
  assert.deepEqual(subjects(p.dir, BRANCH), [
    "ST-001: done", "Merge ST-001: extract helper", "ST-001: tick the criteria", "ST-001: extract the helper", "ST-001: start", "base",
  ]);
  // The integration branch has the story done, rendered into the backlog files.
  const integration = r.integration;
  assert.match(readFileSync(join(integration, "docs/stories/ST-001-extract-helper.md"), "utf8"), /^status: done$/m);
  assert.match(readFileSync(join(integration, "docs/stories/DONE.md"), "utf8"), /ST-001/);
  assert.ok(existsSync(join(integration, "src/helper.ts")));
  // The story's worktree is gone, its branch stays.
  assert.ok(!existsSync(join(p.worktrees, "st-001")));
  assert.ok(git(p.dir, ["rev-parse", "--verify", "--quiet", "refs/heads/st-001-extract-helper"]).ok);
  assert.deepEqual(checkout(p.dir), before, "the main checkout – HEAD, index, files – is untouched");
  assert.equal(sh(p.dir, "branch", "--show-current"), "main");
  // The state is on disk, with the step files.
  assert.ok(existsSync(join(r.store.dir, "steps", "st-001-01-implement.json")));
  assert.equal(JSON.parse(readFileSync(join(r.store.dir, "run.json"), "utf8")).status, "finished");
  assert.match(readFileSync(join(r.store.dir, "log.jsonl"), "utf8"), /"type":"run-end"/);
  assert.ok(r.lines.includes("ST-001: done"));
});

test("the builder gets the environment of an orchestrated step and an unchanged story file apart from its ticks", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  const request = r.adapter.calls[0];
  assert.equal(request.agent, "story-builder");
  assert.deepEqual(request.env, { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: RUN, KATASTER_STORY: "ST-001", KATASTER_SLOT: "0" });
  assert.deepEqual(request.env, stepEnv(RUN, "ST-001", 0));
  assert.equal(request.cwd, join(p.worktrees, "st-001"));
  assert.match(request.prompt, /ST-001: Extract helper|ST-001 – extract helper/);
});

// --------------------------------------------------------------------------
// A red gate: the next round sees the excerpt
// --------------------------------------------------------------------------
test("a red gate sends the builder back with the gate's output, the second round is green and merges", async () => {
  const p = project({ check: true });
  const r = await launch(p, [
    builds(),
    (request) => {
      assert.match(request.prompt, /ok\.txt is missing/, "the excerpt of the red gate is in the prompt");
      assert.match(request.prompt, /Fix story ST-001/);
      assert.equal(request.session, "ses_b", "the builder's session goes on");
      commit(request.cwd, "ok.txt", "yes\n", "ST-001: add the file the check wants");
      return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_b" });
    },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.equal(story.fixRounds, 1);
  assert.deepEqual(story.steps.map((s) => `${s.step}:${s.result}`).filter((s) => !s.startsWith("gates:ok")), ["implement:ready", "gates:red: verify", "implement:ready", "merge:merged"]);
  assert.ok(existsSync(join(r.integration, "ok.txt")));
  assert.ok(existsSync(join(r.store.dir, "gates", "st-001-02.log")), "the gate log of the red run is kept");
});

test("maxFixRounds red rounds block the story, and a blocked story does not stop the run", async () => {
  const p = project({ check: true, limits: { maxFixRounds: 1 } });
  const r = await launch(p, [builds(), (request) => {
    commit(request.cwd, "src/more.ts", "export {};\n", "ST-001: more");
    return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_b" });
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "fix-rounds");
  assert.equal(story.fixRounds, 1);
  assert.equal(r.state.consecutiveBlocked, 1);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"], "nothing of the story reached the integration branch");
  assert.ok(existsSync(join(p.worktrees, "st-001")), "the worktree of a blocked story stays for the user");
});

// --------------------------------------------------------------------------
// What the builder says
// --------------------------------------------------------------------------
test("a builder that is blocked by a question blocks the story and keeps the question", async () => {
  const p = project();
  const r = await launch(p, [() => ok(implemented({ result: "blocked", summary: "The rounding is not specified.", criteria: [], questions: [question()] }))]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "question");
  assert.ok(story.notes.some((n) => n.includes("Which rounding?")));
});

test("output that is not valid twice blocks the story with invalid-output", async () => {
  const p = project();
  const r = await launch(p, [() => ok({ result: "ready" }), () => ok({ result: "ready" })]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "invalid-output");
  assert.equal(r.adapter.calls.length, 2, "exactly one retry");
});

// --------------------------------------------------------------------------
// Lanes this version does not build
// --------------------------------------------------------------------------
test("a story of the light or the full lane is skipped with a line, and no step is started for it", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, []);
  assert.ok(r.lines.some((l) => /ST-001: skipped – lane light: needs reviews \(T09\)/.test(l)), r.lines.join("\n"));
  assert.deepEqual(r.state.stories, {});
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.equal(r.adapter.calls.length, 0);
});

test("a builder that reports a risk raises the lane, and the story waits for the reviews of T09 as blocked", async () => {
  const p = project();
  const r = await launch(p, [builds({ riskFound: "the helper is used by the payment path" })]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.lane, "full");
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "step-failed");
  assert.match(story.blocked.detail, /needs reviews \(T09\)/);
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"]);
});
