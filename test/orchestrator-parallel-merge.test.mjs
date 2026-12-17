import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { buildsStory, gatedHarness, parallelProject } from "./fixtures/orchestrator/parallel.mjs";
import { launch, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T16: stories that end together – the merges one after the other, what a builder changed beyond its touches
// --------------------------------------------------------------------------
const phases = (state) => Object.fromEntries(Object.values(state.stories).map((s) => [s.id, s.phase]));

describe("parallel", { concurrency: true }, () => {
  test("two stories that end at the same time: the merges go one after the other, the second after a rebase with a gate run of its own", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}]], { track: true });
    const h = gatedHarness(buildsStory(p.slugs), { hold: ["ST-001", "ST-002"] });
    const driving = launch(p, null, { adapter: h, overrides: { parallel: 2 } });
    await h.until(() => h.flight.size === 2, "both builders");
    h.release("ST-001");
    h.release("ST-002");
    const r = await driving;
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done" });
    const merges = sh(p.dir, "log", "--first-parent", "--merges", "--format=%s", r.branch).split("\n");
    assert.equal(merges.length, 2);
    const [secondId] = merges[0].match(/ST-00\d/);
    const [firstId] = merges[1].match(/ST-00\d/);
    // Whoever merged second ran its gates once more on top of the first one – the log shows both directories in its worktree.
    const log = p.testLog();
    const saw = (id) => log.filter((l) => l.startsWith(`start ${id.toLowerCase()} `));
    assert.ok(saw(secondId).some((l) => l.endsWith("one,two")), `${secondId}: ${saw(secondId).join(" | ")}`);
    assert.ok(saw(firstId).every((l) => !l.endsWith("one,two")), `${firstId}: ${saw(firstId).join(" | ")}`);
    // `gates.exclusive`: no two runs of the project's tests at the same time.
    let open = 0;
    for (const line of log) {
      open += line.startsWith("start ") ? 1 : -1;
      assert.ok(open <= 1, `two test runs at once: ${log.join(" | ")}`);
    }
    const second = r.state.stories[secondId];
    assert.equal(second.steps.filter((s) => s.step === "merge").length, 1);
    assert.ok(!r.state.stories[firstId].steps.some((s) => s.result.startsWith("red")));
  });
  test("a story's builder changed a file its touches do not name: a note says so, nothing stops", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", { touches: [] }]]);
    const extra = { "ST-001": { "src/shared.ts": "export const shared = 2;\n" }, "ST-002": { "src/other.ts": "export const other = 2;\n" } };
    const r = await launch(p, null, { adapter: gatedHarness(buildsStory(p.slugs, { extra })) });
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done" });
    assert.match(r.state.stories["ST-001"].notes.join("\n"), /also changed outside touches \(src\/one\/\*\*\): src\/shared\.ts/);
    assert.doesNotMatch(r.state.stories["ST-001"].notes.join("\n"), /index\.ts|ST-001-one\.md/, "its own files and its story file are no deviation");
    assert.deepEqual(r.state.stories["ST-002"].notes.filter((n) => n.includes("outside touches")), [], "no touches, no comparison");
    assert.match(readFileSync(join(r.store.dir, "summary.md"), "utf8"), /ST-001: also changed outside touches/);
  });
  test("--parallel 1 builds one story after the other, as before", async () => {
    const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}]]);
    const h = gatedHarness(buildsStory(p.slugs));
    const r = await launch(p, null, { adapter: h });
    assert.equal(r.state.parallel, 1);
    assert.equal(h.peak, 1);
    assert.deepEqual(h.calls.map((c) => c.slot), ["0", "0"]);
    assert.deepEqual(phases(r.state), { "ST-001": "done", "ST-002": "done" });
  });
});
