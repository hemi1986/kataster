import assert from "node:assert/strict";
import test from "node:test";
import { failure, implemented } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project, run } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13: `kataster staffellauf resume` and `kataster staffellauf retry` on the command line
// --------------------------------------------------------------------------
const one = () => project({ stories: [["ST-001", "extract-helper", {}]] });
/** The fake OpenCode server: a builder that answers `ready` and changes nothing. */
const SCENARIO = { FAKE_OPENCODE_SCENARIO: JSON.stringify({ steps: Array.from({ length: 6 }, () => ({ messages: [{ text: JSON.stringify(implemented()) }] })) }) };

test("without a run: `resume` says so and exits 0; `retry` and a named run that is not there exit 1", () => {
  const p = one();
  const none = run(p, ["resume"]);
  assert.deepEqual([none.status, none.stdout.trim()], [0, "No run to resume."], none.stderr);
  const named = run(p, ["resume", "2026-01-01"]);
  assert.deepEqual([named.status, named.stderr.trim()], [1, "error: no run '2026-01-01' here"]);
  const retried = run(p, ["retry", "st-001"]);
  assert.deepEqual([retried.status, retried.stderr.trim()], [1, "error: ST-001 is not blocked in any run here"]);
});

test("a finished run: `resume` without a name finds nothing, with its name it points to `answers`", async () => {
  const p = one();
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.match(run(p, ["resume"]).stdout, /No run to resume\./);
  const named = run(p, ["resume", "2026-12-15"]);
  assert.equal(named.status, 1);
  assert.match(named.stderr, /run 2026-12-15 is finished – `kataster staffellauf answers 2026-12-15` or `kataster staffellauf retry ST-NNN`/);
});

test("`resume` takes the run up with its harness; inside a harness session both words refuse", async () => {
  const p = one();
  const r = await launch(p, [() => failure("auth")]);
  assert.equal(r.result.status, "stopped");
  for (const args of [["resume"], ["retry", "ST-001"]]) {
    const inside = run(p, args, { CLAUDECODE: "1" });
    assert.equal(inside.status, 2, `${inside.stdout}${inside.stderr}`);
  }
  const resumed = run(p, ["resume"], SCENARIO);
  // The run ends `finished` with a blocked story: exit 3, and what goes on is `answers` and `retry`, not `resume`.
  assert.equal(resumed.status, 3, `${resumed.stdout}${resumed.stderr}`);
  assert.match(resumed.stdout, /Run 2026-12-15 on staffellauf\/2026-12-15 goes on, harness opencode/);
  assert.match(resumed.stdout, /ST-001\s+blocked/);
  assert.match(resumed.stdout, /ST-001 is blocked\. Go on with `kataster staffellauf answers 2026-12-15`[^\n]*`kataster staffellauf retry ST-NNN` – not with `resume`: the run is finished\./);
  assert.doesNotMatch(resumed.stdout, /Go on with `kataster staffellauf resume/);
});

test("`retry` takes up the newest run in which the story is blocked", async () => {
  const p = one();
  const r = await launch(p, [() => failure("crash", "a"), () => failure("crash", "b")]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "step-failed");
  const retried = run(p, ["retry", "ST-001"], SCENARIO);
  assert.equal(retried.status, 3, `${retried.stdout}${retried.stderr}`);
  assert.match(retried.stdout, /goes on, harness opencode[\s\S]*ST-001: building/);
});
