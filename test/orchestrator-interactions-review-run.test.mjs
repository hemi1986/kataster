// T09d: a run with two stories of one feature and the fake harness – only a reviewer of the first story reports.
// (The block case and the other feature are in `orchestrator-interactions-review-block.test.mjs`.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { openStore } from "../.claude/orchestrator/store.ts";
import { FOUND, builder, reviewer, stories, x } from "./fixtures/orchestrator/interactions.mjs";
import { RUN, launch, project } from "./fixtures/orchestrator/project.mjs";

test("a reviewer of story A reports about B: the builder and the reviewer of B read it, and the state keeps it", async () => {
  const p = project({ stories: stories() });
  const seen = {};
  const effect = "pay-order must reject an order that is not placed yet";
  const r = await launch(p, [
    builder("ST-001", "place-order", {}, seen),
    reviewer("ST-001", { interactions: [x("ST-002", effect)] }, seen),
    builder("ST-002", "pay-order", {}, seen),
    reviewer("ST-002", {}, seen),
  ]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.equal(r.state.stories["ST-002"].phase, "done");
  assert.ok(!seen["ST-001:review"].includes(FOUND), "nothing was reported before");
  const line = `- ST-001 about ST-002: ${effect}\n`;
  assert.ok(seen["ST-002:build"].includes(FOUND) && seen["ST-002:build"].includes(line), "the builder of B");
  assert.ok(seen["ST-002:review"].includes(FOUND) && seen["ST-002:review"].includes(line), "the reviewer of B");
  assert.ok(seen["ST-002:build"].includes("Reports of the builders and reviewers of those stories, from this run or an earlier one in this checkout, not decisions"));
  assert.deepEqual(r.state.stories["ST-001"].interactions, [x("ST-002", effect)]);
  assert.deepEqual(openStore(p.dir, RUN).read().stories["ST-001"].interactions, [x("ST-002", effect)], "in the file, so after `resume` too");
});

test("what the builder and the reviewer of A report about B: both lines, one text only once", async () => {
  const p = project({ stories: stories() });
  const seen = {};
  await launch(p, [
    builder("ST-001", "place-order", { interactions: [x("ST-002", "same text"), x("ST-002", "from the builder")] }, seen),
    reviewer("ST-001", { interactions: [x("ST-002", "same text"), x("ST-002", "from the reviewer")] }, seen),
    builder("ST-002", "pay-order", {}, seen),
    reviewer("ST-002", {}, seen),
  ]);
  const lines = seen["ST-002:build"].split("\n").filter((l) => l.startsWith("- ST-001 about ST-002:"));
  assert.deepEqual(lines, ["- ST-001 about ST-002: same text", "- ST-001 about ST-002: from the builder", "- ST-001 about ST-002: from the reviewer"]);
});
