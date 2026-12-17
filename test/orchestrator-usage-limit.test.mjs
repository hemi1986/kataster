import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { listRuns } from "../.claude/orchestrator/store.ts";
import { localTime } from "../.claude/orchestrator/step.ts";
import { commit, failure, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, NOW, project, run } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13b: a usage limit is waited for, and after any rate limit the work goes on in a new session
// --------------------------------------------------------------------------
const HOUR = 3_600_000;
const limit = (hours, session = null) => () => failure("rate-limit", "usage limit", { retryAfterMs: hours * HOUR, session });
const one = (limits = {}, stories = [["ST-001", "extract-helper", {}]]) => project({ stories, limits });
const log = (r) => readFileSync(join(r.store.dir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

/** A clock that `sleep` moves; `jump` is what the first sleep really takes. */
function clock({ jump } = {}) {
  let t = NOW.getTime();
  const slept = [];
  return {
    slept,
    now: () => new Date((t += 1000)),
    sleep: async (ms) => {
      t += slept.length === 0 && jump ? jump : ms;
      slept.push(ms);
    },
  };
}

describe("usage limit", { concurrency: true }, () => {
  test("a reset in four hours mid-build: the run waits, builds on as `resume` in a new session and is done", async () => {
    const c = clock();
    const half = (request) => {
      commit(request.cwd, "src/half.ts", "export const half = 1;\n", "ST-001: half of it");
      return limit(4, "ses_a")();
    };
    const r = await launch(one(), [half, builds()], c);
    const story = r.state.stories["ST-001"];
    assert.equal(story.phase, "done", JSON.stringify(story));
    assert.equal(story.fixRounds, 0);
    const [, second] = r.adapter.calls;
    assert.equal(second.session, null);
    assert.match(second.prompt, /an earlier pass was cut off/);
    assert.ok(c.slept.every((ms) => ms <= 60_000), "slices of at most a minute");
    const [record] = story.steps;
    assert.ok(record.waitedMs > 3.9 * HOUR && record.waitedMs <= record.ms, `${record.waitedMs} of ${record.ms}`);
    const entry = log(r).find((e) => e.type === "usage-limit");
    assert.deepEqual([entry.story, entry.step], ["ST-001", "implement"]);
    assert.equal(r.lines.filter((l) => l.includes(`usage limit reached – waiting until ${localTime(new Date(entry.until))}`)).length, 1);
  });

  test("a review that hits a rate limit starts again from the top, its leftovers stashed", async () => {
    const half = (request) => {
      writeFileSync(join(request.cwd, "scratch.txt"), "half a review\n");
      return failure("rate-limit", "429", { retryAfterMs: 1000, session: "ses_r" });
    };
    const r = await launch(one({}, [["ST-001", "extract-helper", { risk: "medium" }]]), [builds(), half, () => ok(reviewed())], clock());
    const [, first, second] = r.adapter.calls;
    assert.equal(second.session, null);
    assert.equal(second.prompt, first.prompt);
    assert.equal(r.state.stories["ST-001"].phase, "done");
    assert.match(r.state.stories["ST-001"].notes.join("\n"), /scratch\.txt/);
  });

  for (const [name, hours, limits, script, waits, message] of [
    ["a reset in three days is too long", 72, {}, 1, false, /longer than limits\.usageLimitWaitMinutes \(330\)/],
    ["0 never waits", 4, { usageLimitWaitMinutes: 0 }, 1, false, /usageLimitWaitMinutes is 0/],
    ["a limit that is back right after the wait stops the run", 4, {}, 2, true, /back right after the wait/],
  ]) {
    test(name, async () => {
      const c = clock();
      const r = await launch(one(limits), Array.from({ length: script }, () => limit(hours)), c);
      assert.deepEqual([r.result.status, r.result.stop.reason], ["stopped", "harness-unavailable"]);
      assert.match(r.result.stop.detail, message);
      assert.match(r.result.stop.detail, /usage limit until \d{4}-\d\d-\d\d \d\d:\d\d: .*`kataster staffellauf resume`/);
      assert.equal(c.slept.length > 0, waits);
      assert.equal(r.adapter.calls.length, script);
      assert.equal(r.state.stories["ST-001"].phase, "implementing");
    });
  }

  test("a call that succeeds in between lets the run wait a second time", async () => {
    const r = await launch(one(), [limit(1), () => ok({ nonsense: true }), limit(1), builds()], clock());
    assert.equal(r.state.stories["ST-001"].phase, "done", JSON.stringify(r.result));
  });

  test("a hint of 0 is no hint: the waits still add up to the limit", async () => {
    const c = clock();
    const zero = () => failure("rate-limit", "429", { retryAfterMs: 0 });
    const r = await launch(one({ rateLimitWaitMinutes: 3 }), [zero, zero, zero], c);
    assert.deepEqual(c.slept, [60_000, 120_000]);
    assert.equal(r.result.stop.reason, "harness-unavailable");
  });

  test("a clock that jumps ahead ends the wait after one slice", async () => {
    const c = clock({ jump: 5 * HOUR });
    const r = await launch(one(), [limit(4), builds()], c);
    assert.deepEqual(c.slept, [60_000]);
    assert.equal(r.state.stories["ST-001"].phase, "done");
  });

  test("the first Ctrl+C ends the wait; `run status` shows the reset while it is ahead", async () => {
    const p = one();
    const drain = new AbortController();
    let slices = 0;
    const r = await launch(p, [limit(4)], { drain: drain.signal, sleep: async () => {
      slices += 1;
      drain.abort();
    } });
    assert.equal(slices, 1);
    assert.equal(r.result.stop.reason, "interrupted");

    const status = () => JSON.parse(run(p, ["status", "--json"]).stdout).usageLimitUntil;
    r.store.log({ type: "usage-limit", story: "ST-001", step: "implement", until: "2000-01-01T00:00:00.000Z" });
    assert.equal(status(), null);
    r.store.log({ type: "usage-limit", story: "ST-001", step: "implement", until: "2999-01-01T00:00:00.000Z" });
    assert.equal(status(), "2999-01-01T00:00:00.000Z");
    assert.match(run(p, ["status"]).stdout, /^Usage limit: resets at 2999-01-01 /m);
  });

  test("a run.json from before the field reads with the default", async () => {
    const p = one({ usageLimitWaitMinutes: 0 });
    const r = await launch(p, [limit(4)], clock());
    const old = JSON.parse(readFileSync(r.store.file, "utf8"));
    delete old.limits.usageLimitWaitMinutes;
    writeFileSync(r.store.file, JSON.stringify(old));
    assert.equal(r.store.read().limits.usageLimitWaitMinutes, 330);
    assert.equal(listRuns(p.dir)[0].limits.usageLimitWaitMinutes, 330);
  });
});
