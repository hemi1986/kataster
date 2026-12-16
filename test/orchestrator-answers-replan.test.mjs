import assert from "node:assert/strict";
import { test } from "node:test";
import { answers, lineOf, readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { commit, finding, implemented, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: what ends a second time: the same finding after the extra round, and a merge blocker nobody may accept
// --------------------------------------------------------------------------
const STORY = [["ST-001", "extract-helper", { risk: "medium" }]];
/** Raised to the full lane: the acceptance tester looks again at what it rejected, so a finding can survive its fix round. */
const buildsRisky = () => builds({ riskFound: "the helper is on the payment path" });
const CRITERIA = [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }];

/** A fix pass that names the finding as fixed. */
const fixes = (file = "src/more.ts", id = "AT-1") => (request) => {
  commit(request.cwd, file, `export const ${file.replace(/\W/g, "_")} = 1;\n`, "ST-001: fix");
  return ok(implemented({ resolved: [{ id, action: "fixed", note: "tried" }], criteria: CRITERIA }), { session: "ses_b" });
};
const stillOpen = (id = "AT-1") => () => ok(reviewed({ verdict: "fix", previous: [{ id, state: "still-open" }] }));
const passes = () => ok(reviewed());
const survivor = () => [buildsRisky(), passes, () => ok(reviewed({ verdict: "fix", findings: [finding()] })), fixes(), stillOpen()];

test("still-open: the extra round is exactly one – the same finding again blocks again, with the same question, open anew", async () => {
  const p = project({ stories: STORY });
  const r = await launch(p, survivor());
  type(p, "Q-001", "ok");
  const a = await answers(p, r, [fixes("src/again.ts"), stillOpen()]);
  assert.equal(a.state.stories["ST-001"].phase, "blocked");
  assert.equal(a.state.stories["ST-001"].blocked.kind, "still-open");
  const questions = storeOf(p).questions;
  assert.deepEqual(questions.map((q) => [q.id, q.appliedAt, q.earlier]), [["Q-001", null, ["ok"]]], "no new ID for the same question");
  assert.match(readDoc(p), /Earlier answer: ok\n\n\*\*Answer:\*\*\n/);
});

test("a finding with a merge blocker cannot be accepted: B sends the story back to planning and answers does not resume it", async () => {
  const p = project({ stories: STORY });
  const blocker = finding({ severity: "blocker", mergeBlocker: "security" });
  const r = await launch(p, [builds(), () => ok(reviewed({ verdict: "fix", findings: [blocker] })), fixes("src/more.ts", "CR-1"), stillOpen("CR-1")]);
  const [q] = storeOf(p).questions;
  assert.deepEqual(q.options.map((o) => [o.key, o.effect]), [["A", "round"], ["B", "replan"]]);
  assert.match(q.options[1].answer, /Send the story back to planning/);
  assert.doesNotMatch(readDoc(p), /Accept the finding/);

  type(p, "Q-001", "B");
  const a = await answers(p, r);
  assert.equal(a.adapter.calls.length, 0);
  assert.equal(a.state.stories["ST-001"].phase, "blocked");
  assert.equal(a.state.stories["ST-001"].blocked.kind, "spec");
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-001: applied – ST-001 stays blocked (spec)");
  assert.match(readDoc(p), /## Blocked without a question\n\n- `ST-001` – blocked \(spec\): sent back to planning by the answer to Q-001/);
  assert.equal(subjects(p.dir, r.branch)[0], "ST-001: answered questions");
});
