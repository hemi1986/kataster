import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { applyAnswers } from "../.claude/orchestrator/answers.ts";
import { drive, readProfile } from "../.claude/orchestrator/driver.ts";
import { implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { type } from "./fixtures/orchestrator/answers.mjs";
import { buildsStory, gatedHarness, parallelProject } from "./fixtures/orchestrator/parallel.mjs";
import { launch, NOW } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T16 follow-up: stories that `answers` takes up together – the scheduler's rules hold for them as for new ones
// --------------------------------------------------------------------------
const phases = (state) => Object.fromEntries(Object.values(state.stories).map((s) => [s.id, s.phase]));
const asks = () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions: [question()] }), { session: "ses_b" });

/** `kataster staffellauf answers` on the run of `r`, then the loop with `adapter` – the part of `main.ts` the test needs. */
async function answeredWith(p, r, adapter) {
  let t = NOW.getTime() + 100_000;
  const now = () => new Date((t += 1000));
  const applied = applyAnswers({ root: p.dir, config: p.config, profile: readProfile(p.dir), now, run: r.state });
  assert.ok(applied.ok, applied.detail);
  assert.ok(applied.go, "a story goes on");
  const { store, state } = applied.go;
  const driving = drive(state, { adapter, store, config: p.config, root: p.dir, now, signal: new AbortController().signal, say: () => {} });
  return { driving: driving.then((result) => ({ result, state: store.read() })), store };
}

/** The first run: every builder asks; the stories block one after the other or side by side, as the project lets them. */
async function blockedProject(stories, { together = false } = {}) {
  const p = parallelProject(stories);
  const h = gatedHarness(() => asks(), { hold: together ? stories.map(([id]) => id) : [] });
  const first = launch(p, null, { adapter: h, overrides: { parallel: 2 } });
  if (together) {
    await h.until(() => h.flight.size === stories.length, "the builders");
    for (const [id] of stories) h.release(id);
  }
  const r = await first;
  assert.deepEqual(Object.values(r.state.stories).map((s) => s.phase), stories.map(() => "blocked"));
  stories.forEach(([id], i) => type(p, `Q-00${i + 1}`, "A"));
  return { p, r };
}

describe("parallel resumed", { concurrency: true }, () => {
  for (const [name, touches] of [["the same touches", ["src/shared/**"]], ["touches: []", []]]) {
    test(`two answered stories with ${name} that blocked one after the other run one after the other, in the slot they had`, async () => {
      const { p, r } = await blockedProject([["ST-001", "one", { touches }], ["ST-002", "two", { touches }]]);
      assert.deepEqual(Object.values(r.state.stories).map((s) => s.slot), [0, 0], "they never ran together: both had slot 0");
      const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002"] });
      const { driving } = await answeredWith(p, r, h);
      await h.until(() => h.flight.size === 1, "the first builder");
      for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
      assert.equal(h.flight.size, 1, "the second waits for the first");
      const [first] = [...h.flight];
      const second = first === "ST-001" ? "ST-002" : "ST-001";
      h.release(first);
      await h.until(() => h.flight.has(second), "the second builder");
      h.release(second);
      const end = await driving;
      assert.deepEqual(phases(end.state), { "ST-001": "done", "ST-002": "done" });
      assert.equal(h.peak, 1, "never more than one at a time");
      assert.deepEqual(h.calls.map((c) => c.slot), ["0", "0"]);
      assert.equal(end.result.status, "finished");
    });
  }

  test("two answered stories without an overlap that blocked side by side go on side by side, in slots 0 and 1", async () => {
    const { p, r } = await blockedProject([["ST-001", "one", {}], ["ST-002", "two", {}]], { together: true });
    const slots = Object.fromEntries(Object.values(r.state.stories).map((s) => [s.id, s.slot]));
    assert.deepEqual(Object.values(slots).sort(), [0, 1]);
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002"] });
    const { driving } = await answeredWith(p, r, h);
    await h.until(() => h.flight.size === 2, "both builders at the same time");
    for (const call of h.calls) assert.equal(call.slot, String(slots[call.story]), `${call.story} keeps its slot`);
    h.release("ST-001");
    h.release("ST-002");
    const end = await driving;
    assert.deepEqual(phases(end.state), { "ST-001": "done", "ST-002": "done" });
    assert.equal(h.peak, 2);
  });
});
