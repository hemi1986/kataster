import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { exitCode } from "../.claude/orchestrator/main.ts";
import { commit, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project, storyFile } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// Protected changes: a story that is rewritten by a proposal is held back; the end of a run names what waits, and the exit code says so
// --------------------------------------------------------------------------
const SPIKE = [
  "---", "id: ST-001", "title: Revise the stock stories", "type: spike", "priority: should", "status: ready", "risk: low", "---", "",
  "## Question", "Which stories have to change?", "", "## Acceptance Criteria", "",
  "- [ ] The answer is written down", "- [ ] The dependent stories are revised", "",
].join("\n");

/** The spike's builder: its answer, and a rewrite of the story file of ST-002 that a builder may not make. */
const revises = (request) => {
  commit(request.cwd, "docs/spikes/answer.md", "ST-002 has to change.\n", "ST-001: the answer");
  const other = join(request.cwd, "docs/stories/ST-002-check-stock.md");
  commit(request.cwd, "docs/stories/ST-002-check-stock.md", `${readFileSync(other, "utf8")}\n<!-- revised -->\n`, "ST-001: revise ST-002");
  const own = join(request.cwd, "docs/stories/ST-001-revise.md");
  commit(request.cwd, "docs/stories/ST-001-revise.md", readFileSync(own, "utf8").replaceAll("- [ ]", "- [x]"), "ST-001: tick the criteria");
  return ok(implemented({
    criteria: [
      { criterion: "The answer is written down", kind: "file", ref: "docs/spikes/answer.md" },
      { criterion: "The dependent stories are revised", kind: "file", ref: "docs/stories/ST-002-check-stock.md" },
    ],
  }), { session: "ses_s" });
};

test("a spike that rewrites another story: the spike is done, the other story does not start and waits, and the run exits 3", async () => {
  const p = project({
    stories: [["ST-002", "check-stock", {}]],
    files: { "docs/stories/ST-001-revise.md": SPIKE },
  });
  const r = await launch(p, [revises, () => ok(reviewed()), () => ok(reviewed())]);
  assert.equal(r.state.stories["ST-001"].phase, "done", r.state.stories["ST-001"].blocked?.detail);
  assert.equal(r.state.stories["ST-001"].proposals[0].paths[0], "docs/stories/ST-002-check-stock.md");
  assert.equal(r.state.stories["ST-002"], undefined, "ST-002 was not started in this run");
  assert.equal(r.adapter.calls.length, 3, "the spike's builder and its two reviewers – no step for ST-002");
  // The reviewers are told the change counts as made.
  assert.match(r.adapter.calls[1].prompt, /## Set aside for the user\n\n[^\n]*count as made[\s\S]*docs\/stories\/ST-002-check-stock\.md/);
  assert.match(r.adapter.calls[1].prompt, /never report that it is missing from the branch|do not report that they are missing from the branch/);

  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.deepEqual(r.result.finish.waiting, [{ id: "ST-002", title: "check stock", why: "held: ST-001 proposes a change to it" }]);
  assert.equal(exitCode(r.result, Object.values(r.state.stories), r.result.finish.waiting), 3);
  const summary = readFileSync(join(r.store.dir, "summary.md"), "utf8");
  assert.match(summary, /## Waiting\n\n- ST-002 – check stock – held: ST-001 proposes a change to it\n/);
  assert.match(summary, /## Proposed changes – apply them before you merge\n/);
});

test("a story that waits for a blocked one: the run is finished, exit 3, both are named – and what merged is delivered", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "use-helper", { dependsOn: ["ST-001"] }], ["ST-003", "tidy-up", { dependsOn: ["ST-002"] }], ["ST-004", "check-stock", {}]] });
  const asks = () => ok(implemented({ result: "blocked", summary: "open", criteria: [], questions: [question()] }));
  // ST-004 has no dependency: it merges. ST-001 asks, and ST-002 and ST-003 wait for it, one through the other.
  const r = await launch(p, [asks, builds({}, {})]);
  const phases = Object.fromEntries(Object.values(r.state.stories).map((s) => [s.id, s.phase]));
  assert.equal(phases["ST-001"], "blocked");
  assert.equal(r.result.status, "finished");
  assert.deepEqual(r.result.finish.waiting.map((w) => [w.id, w.why]), [
    ["ST-002", "waits for ST-001 (blocked: question)"],
    ["ST-003", "waits for ST-001 (blocked: question), through ST-002"],
  ]);
  assert.equal(exitCode(r.result, Object.values(r.state.stories), r.result.finish.waiting), 3);
});

test("a run without a blocked or waiting story exits 0", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.deepEqual(r.result.finish.waiting, []);
  assert.equal(exitCode(r.result, Object.values(r.state.stories), r.result.finish.waiting), 0);
  assert.doesNotMatch(readFileSync(join(r.store.dir, "summary.md"), "utf8"), /## Waiting|## Proposed changes/);
});

test("exitCode: stopped is 3, a red base is 1, finished is 0 unless a story is blocked or waits", () => {
  const done = [{ phase: "done" }];
  assert.equal(exitCode({ status: "stopped", stop: null }, done, []), 3);
  assert.equal(exitCode({ status: "finished", stop: { reason: "integration-red" } }, done, []), 1);
  assert.equal(exitCode({ status: "finished", stop: { reason: "budget" } }, done, []), 0, "a limit alone is no reason");
  assert.equal(exitCode({ status: "finished", stop: null }, [...done, { phase: "blocked" }], []), 3);
  assert.equal(exitCode({ status: "finished", stop: null }, done, [{}]), 3);
});
