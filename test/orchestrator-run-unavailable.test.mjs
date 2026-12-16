import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CRITERIA } from "./fixtures/orchestrator/conflict.mjs";
import { commit, failure, implemented, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// An outage of the provider is no fault of a story (run 2026-12-16: two stories blocked, then `nothing-left`).
const down = () => failure("unavailable", "provider.internal: server_error: Account authentication is unavailable", { session: "ses_b" });

test("a provider that is down twice and then answers: the story is done and nothing was blocked", async () => {
  const slept = [];
  const r = await launch(project(), [down, down, builds()], { sleep: async (ms) => { slept.push(ms); } });
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.equal(story.blocked, null);
  assert.equal(story.fixRounds, 0);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.deepEqual(slept, [60_000, 120_000]);
  assert.deepEqual(r.adapter.calls.map((c) => c.session), [null, "ses_b", "ses_b"]);
  assert.equal(r.lines.filter((l) => /provider is unavailable – waiting/.test(l)).length, 2);
});

test("an outage longer than the limit stops the run: the story keeps its phase, is not blocked, and no other one starts", async () => {
  const r = await launch(project({ limits: { rateLimitWaitMinutes: 3 } }), [down, down, down], { sleep: async () => {} });
  const story = r.state.stories["ST-001"];
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "harness-unavailable");
  assert.match(r.result.stop.detail, /the model provider is unavailable: waited 3 min of 3/);
  assert.equal(story.phase, "implementing");
  assert.equal(story.blocked, null);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.equal(Object.values(r.state.stories).filter((s) => s.phase !== "planned").length, 1);
});

// T13: `resume` takes such a run up where it is – nothing is blocked, nothing has to be unblocked by hand.
const outlasting = () => project({ stories: [["ST-001", "extract-helper", {}]], limits: { rateLimitWaitMinutes: 3 } });
const noWait = async () => {};

test("an outage while building, then `resume`: the builder finds its commits and uncommitted changes and the story is done", async () => {
  const p = outlasting();
  const half = (request) => {
    commit(request.cwd, "src/helper.ts", "export const helper = () => 1;\n", "ST-001: extract the helper");
    writeFileSync(join(request.cwd, "src/order.ts"), "export const order = 2;\n");
    return down();
  };
  const r = await launch(p, [half, down, down], { sleep: noWait });
  assert.deepEqual([r.result.status, r.result.stop.reason], ["stopped", "harness-unavailable"]);
  assert.equal(r.state.stories["ST-001"].phase, "implementing");

  let found = null;
  const next = await again(p, r, { script: [(request) => {
    found = readFileSync(join(request.cwd, "src/order.ts"), "utf8");
    sh(request.cwd, "commit", "-q", "-am", "ST-001: finish the change");
    const story = "docs/stories/ST-001-extract-helper.md";
    commit(request.cwd, story, readFileSync(join(request.cwd, story), "utf8").replaceAll("- [ ]", "- [x]"), "ST-001: tick the criteria");
    return ok(implemented({ criteria: CRITERIA }));
  }] });
  assert.equal(found, "export const order = 2;\n", "the uncommitted change was still there");
  assert.equal(next.adapter.calls[0].session, null);
  assert.match(next.adapter.calls[0].prompt, /an earlier pass was cut off/);
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.state.stories["ST-001"]));
  assert.equal(next.result.status, "finished");
});

test("an outage while reviewing, then `resume`: the same reviewer looks at the story and it is done", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]], limits: { rateLimitWaitMinutes: 3 } });
  const halfReview = (request) => {
    writeFileSync(join(request.cwd, "scratch.txt"), "half a review\n");
    return down();
  };
  const r = await launch(p, [builds(), halfReview, down, down], { sleep: noWait });
  assert.deepEqual([r.result.status, r.result.stop.reason], ["stopped", "harness-unavailable"]);
  assert.equal(r.state.stories["ST-001"].phase, "reviewing");

  const next = await again(p, r, { script: [() => ok(reviewed({ summary: "Looks right." }))] });
  assert.equal(next.adapter.calls[0].agent, "code-reviewer");
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.state.stories["ST-001"]));
  assert.equal(next.result.status, "finished");
});
