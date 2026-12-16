// T09d: a review with `block` keeps its reports; a story of another feature does not read them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { question } from "./fixtures/orchestrator/fake-harness.mjs";
import { FOUND, builder, feature, reviewer, stories, x } from "./fixtures/orchestrator/interactions.mjs";
import { launch, project } from "./fixtures/orchestrator/project.mjs";

test("a review with block keeps its reports, and the next story of the feature reads them", async () => {
  const p = project({ stories: stories() });
  const seen = {};
  const r = await launch(p, [
    builder("ST-001", "place-order", {}, seen),
    reviewer("ST-001", { verdict: "block", questions: [question()], interactions: [x("ST-002", "payment needs the same rounding")] }, seen),
    builder("ST-002", "pay-order", {}, seen),
    reviewer("ST-002", {}, seen),
  ]);
  assert.equal(r.state.stories["ST-001"].phase, "blocked");
  assert.deepEqual(r.state.stories["ST-001"].interactions, [x("ST-002", "payment needs the same rounding")]);
  assert.ok(seen["ST-002:build"].includes("- ST-001 about ST-002: payment needs the same rounding\n"));
});

test("a story of no or another feature does not see what a reviewer reported", async () => {
  const p = project({ stories: [["ST-001", "place-order", { feature, risk: "medium" }], ["ST-002", "ship-order", { feature: "shipping", risk: "medium" }]] });
  const seen = {};
  await launch(p, [
    builder("ST-001", "place-order", {}, seen),
    reviewer("ST-001", { interactions: [x("ST-002", "e")] }, seen),
    builder("ST-002", "ship-order", {}, seen),
    reviewer("ST-002", {}, seen),
  ]);
  assert.ok(!seen["ST-002:build"].includes(FOUND));
  assert.ok(!seen["ST-002:review"].includes(FOUND));
});
