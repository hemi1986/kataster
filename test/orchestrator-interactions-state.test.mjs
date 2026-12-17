// T09b: a run state written before the fields `feature` and `interactions` stays valid and `kataster staffellauf status` shows it.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runStateErrors } from "../.claude/orchestrator/store.ts";
import { builds, launch, project, run } from "./fixtures/orchestrator/project.mjs";

const x = (story, effect) => ({ story, effect });

// --------------------------------------------------------------------------
// The state file: old ones stay valid
// --------------------------------------------------------------------------
async function finishedRun() {
  const p = project();
  const r = await launch(p, [builds()]);
  return { p, r };
}

test("runStateErrors: a story without feature and interactions is valid; one that has them wrong is not", async () => {
  const { r } = await finishedRun();
  const state = structuredClone(r.state);
  assert.deepEqual(runStateErrors(state), []);
  delete state.stories["ST-001"].feature;
  delete state.stories["ST-001"].interactions;
  assert.deepEqual(runStateErrors(state), [], "an old state");
  state.stories["ST-001"].feature = null;
  state.stories["ST-001"].interactions = [x("ST-002", "e")];
  assert.deepEqual(runStateErrors(state), []);
  for (const [field, value, text] of [["feature", 7, /feature: must be a string or null/], ["feature", "", /feature/], ["interactions", "ST-002", /interactions/], ["interactions", [{ story: "ST-002" }], /interactions/], ["interactions", [x("", "e")], /interactions/]]) {
    const bad = structuredClone(state);
    bad.stories["ST-001"][field] = value;
    assert.match(runStateErrors(bad).join("|"), text, `${field} = ${JSON.stringify(value)}`);
  }
});

test("kataster staffellauf status still shows a run written before T09b", async () => {
  const { p, r } = await finishedRun();
  const file = join(r.store.dir, "run.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  for (const s of Object.values(state.stories)) {
    delete s.feature;
    delete s.interactions;
  }
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  const table = run(p, ["status"]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Run 2026-12-15 on staffellauf\/2026-12-15 – finished/);
  assert.match(table.stdout, /ST-001\s+done/);
  assert.equal(JSON.parse(run(p, ["status", "--json"]).stdout).stories[0].story, "ST-001");
});
