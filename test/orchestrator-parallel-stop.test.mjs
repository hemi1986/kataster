import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { buildsStory, gatedHarness, parallelProject, stateUntil } from "./fixtures/orchestrator/parallel.mjs";
import { launch, NOW } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T16: a halt, Ctrl+C and a usage limit with several stories under way
// --------------------------------------------------------------------------
const phases = (state) => Object.fromEntries(Object.values(state.stories).map((s) => [s.id, s.phase]));

describe("parallel", { concurrency: true }, () => {
  test("one runner halts: the others end the step in hand and start no new one; resume goes on with both, in their slots", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}]]);
    const build = buildsStory(p.slugs);
    const h = gatedHarness((request) => (request.story === "ST-001" ? failure("auth", "log in first") : build(request)), { hold: ["ST-001", "ST-002"] });
    const driving = launch(p, null, { adapter: h, overrides: { parallel: 2 } });
    await h.until(() => h.flight.size === 2, "both builders");
    h.release("ST-001");
    await h.until(() => h.flight.size === 1, "the first call to end");
    const [first] = h.calls;
    // The halt is set once the first answer is applied; the second step is still under way and ends on its own.
    h.release("ST-002");
    const r = await driving;
    assert.deepEqual([r.result.status, r.result.stop.reason], ["stopped", "harness-unavailable"]);
    assert.deepEqual(phases(r.state), { "ST-001": "implementing", "ST-002": "verifying" }, "its answer was applied, but nothing started after it – no gates, no review");
    assert.equal(h.calls.length, 2);
    assert.equal(h.closed, 1);

    const next = gatedHarness(buildsStory(p.slugs));
    const resumed = await again(p, r, { adapter: next });
    assert.equal(resumed.result.status, "finished", JSON.stringify(resumed.result));
    assert.deepEqual(phases(resumed.state), { "ST-001": "done", "ST-002": "done" });
    assert.deepEqual(next.calls.map((c) => [c.story, c.slot]), [["ST-001", first.slot]], "only the builder of ST-001 has work; it kept its slot");
    assert.match(next.calls[0].prompt, /an earlier pass was cut off/);
  });
  test("a runner that throws: the other ends its step first, then the harness is closed, then the error goes on", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}]]);
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002"] });
    let closedWhenThrown = null;
    const driving = launch(p, null, {
      adapter: h,
      overrides: { parallel: 2 },
      onSay: (line) => {
        if (line === "ST-001: done") throw new Error("the terminal is gone");
      },
    });
    driving.catch(() => { closedWhenThrown = h.closed; });
    await h.until(() => h.flight.size === 2, "both builders");
    h.release("ST-001");
    // ST-001 is merged and its runner throws at "done"; ST-002 is still in its step, and nothing has been closed or reported yet.
    const file = join(p.dir, ".claude/state/orchestrator", "2026-12-15", "run.json");
    await stateUntil({ read: () => JSON.parse(readFileSync(file, "utf8")) }, (state) => state.stories["ST-001"]?.phase === "done", "ST-001 to be merged");
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.closed, 0);
    assert.equal(closedWhenThrown, null);
    h.release("ST-002");
    await assert.rejects(driving, /the terminal is gone/);
    assert.equal(closedWhenThrown, 1, "closed before the error was handed on");
    assert.equal(h.calls.filter((c) => c.story === "ST-002").length, 1);
  });

  test("Ctrl+C twice with three builders under way and `resume`: none of the three is lost, each keeps its slot", async () => {
    const stories = [["ST-001", "one", {}], ["ST-002", "two", {}], ["ST-003", "three", {}]];
    const p = parallelProject(stories);
    const abort = new AbortController();
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002", "ST-003"] });
    const driving = launch(p, null, { adapter: h, signal: abort.signal, overrides: { parallel: 3 } });
    await h.until(() => h.flight.size === 3, "three builders");
    abort.abort();
    for (const id of ["ST-001", "ST-002", "ST-003"]) h.release(id);
    const r = await driving;
    assert.deepEqual([r.result.status, r.result.stop.reason], ["stopped", "interrupted"]);
    assert.deepEqual(phases(r.state), { "ST-001": "implementing", "ST-002": "implementing", "ST-003": "implementing" });
    const slots = Object.fromEntries(Object.values(r.state.stories).map((s) => [s.id, s.slot]));
    assert.deepEqual(Object.values(slots).sort(), [0, 1, 2]);

    const next = gatedHarness(buildsStory(p.slugs));
    const resumed = await again(p, r, { adapter: next });
    assert.equal(resumed.result.status, "finished", JSON.stringify(resumed.result));
    assert.deepEqual(phases(resumed.state), { "ST-001": "done", "ST-002": "done", "ST-003": "done" });
    for (const call of next.calls) assert.equal(call.slot, String(slots[call.story]), `${call.story} goes on in its slot`);
    assert.equal(next.calls.length, 3);
    assert.ok(next.peak >= 1);
  });
  test("a usage limit at one of the runners: no model step and no story starts until the reset; gates and merges of the others go on", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}], ["ST-003", "three", {}], ["ST-004", "four", {}]]);
    const build = buildsStory(p.slugs);
    let limited = false;
    const h = gatedHarness((request) => {
      if (request.story === "ST-001" && !limited) {
        limited = true;
        return failure("rate-limit", "usage limit", { retryAfterMs: 4 * 3_600_000 });
      }
      return build(request);
    });
    // A clock the test moves: a wait ends when `jump` says so, not when a timer does.
    let offset = 0;
    let tick = 0;
    const sleepers = [];
    const now = () => new Date(NOW.getTime() + offset + (tick += 1000));
    const sleep = (ms) => new Promise((resolve) => {
      sleepers.push({ ms, resolve });
      h.poke();
    });
    const jump = (ms) => {
      offset += ms;
      for (const s of sleepers.splice(0)) s.resolve();
    };
    const driving = launch(p, null, { adapter: h, overrides: { parallel: 3 }, now, sleep });
    // ST-002 and ST-003 are merged while ST-001 waits, and the main loop waits as well: two sleepers (ST-001's step, the loop).
    await h.until(() => sleepers.length >= 2, "the step and the loop that wait for the reset");
    const file = join(p.dir, ".claude/state/orchestrator", "2026-12-15", "run.json");
    const state = () => JSON.parse(readFileSync(file, "utf8"));
    await stateUntil({ read: state }, (s) => ["ST-002", "ST-003"].every((id) => s.stories[id]?.phase === "done"), "the gates and the merges of the others");
    assert.equal(h.calls.some((c) => c.story === "ST-004"), false, "ST-004 has not started");
    assert.equal(state().stories["ST-004"], undefined);
    jump(5 * 3_600_000);
    const r = await driving;
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done", "ST-003": "done", "ST-004": "done" });
    assert.equal(r.lines.filter((l) => l.includes("usage limit reached")).length, 1, "one line, not one per story");
    assert.equal(h.calls.filter((c) => c.story === "ST-001").length, 2);
  });
});
