import assert from "node:assert/strict";
import { test } from "node:test";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";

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
