import assert from "node:assert/strict";
import { test } from "node:test";
import { describeLane, storyLane, storyRisk } from "../.claude/lib/lane.ts";

const lane = (meta, gated = null) => storyLane(meta, gated).lane;

test("the lane is read from type and risk – nothing else", () => {
  assert.equal(lane({ type: "chore", risk: "low" }), "fast");
  assert.equal(lane({ type: "task", risk: "low" }), "fast");
  assert.equal(lane({ type: "chore" }), "light", "a chore without a risk is reviewed");
  assert.equal(lane({ type: "task", risk: "medium" }), "light");
  assert.equal(lane({ type: "chore", risk: "high" }, "risk 'high'"), "light");
  assert.equal(lane({ type: "domain", risk: "low" }), "light");
  assert.equal(lane({ type: "story", risk: "LOW" }), "light", "the legacy type, any case");
  assert.equal(lane({ type: "domain" }), "full");
  assert.equal(lane({ type: "domain", risk: "medium" }), "full");
  assert.equal(lane({ type: "domain", risk: "high" }, "risk 'high'"), "full");
  // Tech tasks and spikes keep the acceptance tester: their checklist evidence is what it checks.
  assert.equal(lane({ type: "tech-task", risk: "low" }), "full");
  assert.equal(lane({ type: "spike", risk: "low" }), "full");
  assert.equal(lane({}), "full", "no type is a domain story");
});

test("a gate label outranks risk: low", () => {
  assert.equal(lane({ type: "chore", risk: "low", labels: ["security"] }, "label 'security'"), "light");
  assert.equal(lane({ type: "domain", risk: "low", labels: ["auth:roles"] }, "label 'auth:roles'"), "full");
  assert.match(storyLane({ type: "chore", risk: "low" }, "label 'security'").why, /type chore, risk low – not low: label 'security'/);
});

test("the reviewers and the line a script prints", () => {
  assert.deepEqual(storyLane({ type: "chore", risk: "low" }, null).reviewers, []);
  assert.deepEqual(storyLane({ type: "domain", risk: "low" }, null).reviewers, ["code-reviewer"]);
  assert.deepEqual(storyLane({ type: "domain" }, null).reviewers, ["code-reviewer", "acceptance-tester"]);
  assert.equal(describeLane(storyLane({ type: "chore", risk: "low" }, null)), "fast – no review (type chore, risk low)");
  assert.equal(describeLane(storyLane({ type: "domain" }, null)), "full – code-reviewer and acceptance-tester (type domain, no risk set – counts as medium)");
  assert.equal(storyRisk({ risk: "urgent" }), "medium");
});
