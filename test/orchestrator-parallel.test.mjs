import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildsStory, gatedHarness, parallelProject } from "./fixtures/orchestrator/parallel.mjs";
import { launch } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T16: stories side by side – what starts when and what waits for what
// --------------------------------------------------------------------------
const THREE = [["ST-001", "one", {}], ["ST-002", "two", {}], ["ST-003", "three", { touches: ["src/one/**"] }]];
const phases = (state) => Object.fromEntries(Object.values(state.stories).map((s) => [s.id, s.phase]));

describe("parallel", { concurrency: true }, () => {
  test("stories whose touches overlap never run together: the third waits for the first and is cut from what it merged", async () => {
    const p = parallelProject(THREE);
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002", "ST-003"] });
    const driving = launch(p, null, { adapter: h, overrides: { parallel: 3 } });
    await h.until(() => h.flight.has("ST-001") && h.flight.has("ST-002"), "the first two stories");
    assert.equal(h.flight.has("ST-003"), false, "ST-003 overlaps with ST-001");
    h.release("ST-001");
    h.release("ST-002");
    await h.until(() => h.flight.has("ST-003"), "ST-003");
    const third = h.calls.find((c) => c.story === "ST-003");
    assert.ok(third.seen.includes("one"), `ST-003 started when ST-001 was merged: its worktree has ${third.seen}`);
    h.release("ST-003");
    const r = await driving;
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done", "ST-003": "done" });
    assert.equal(r.state.parallel, 3);
    assert.equal(h.peak, 2);
    assert.equal(h.closed, 1, "the harness is closed once, when everything has ended");
    const [a, b] = ["ST-001", "ST-002"].map((id) => h.calls.find((c) => c.story === id).slot);
    assert.deepEqual([a, b].sort(), ["0", "1"], "a slot of its own each");
    assert.ok(["0", "1"].includes(third.slot));
    assert.deepEqual(r.state.stories["ST-003"].conflictKeys, ["src/one/**"], "the keys are kept with the story");
  });
  test("a story without touches (`touches: []`) holds `*`: it runs alone, the next one starts when it is merged", async () => {
    const p = parallelProject([["ST-001", "one", { touches: [] }], ["ST-002", "two", {}]]);
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002"] });
    const driving = launch(p, null, { adapter: h, overrides: { parallel: 3 } });
    await h.until(() => h.flight.has("ST-001"), "ST-001");
    h.release("ST-001");
    await h.until(() => h.flight.has("ST-002"), "ST-002");
    assert.deepEqual(h.calls.find((c) => c.story === "ST-002").seen, ["one"], "it started after ST-001 was merged");
    h.release("ST-002");
    const r = await driving;
    assert.deepEqual(r.state.stories["ST-001"].conflictKeys, ["*"]);
    assert.equal(h.peak, 1);
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done" });
  });
  test("a story that is nothing left to wait for ends the run only when nothing runs: a dependency that gets merged starts the next", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", { dependsOn: ["ST-001"] }]]);
    const h = gatedHarness(buildsStory(p.slugs));
    const r = await launch(p, null, { adapter: h, overrides: { parallel: 3 } });
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done" });
    assert.equal(r.state.stop.reason, "nothing-left");
    assert.equal(r.result.status, "finished");
  });
});
