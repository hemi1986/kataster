import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answers, openQuestionsOf, readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { commit, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builder } from "./fixtures/orchestrator/interactions.mjs";
import { builds, launch, project, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: the blocks of the review and the round limit – one more round, accept, or back to planning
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

test("still-open: B accepts the finding – the story merges, the summary and OPEN_QUESTIONS.md name it", async () => {
  const p = project({ stories: STORY });
  const r = await launch(p, survivor());
  assert.equal(r.state.stories["ST-001"].blocked.kind, "still-open");
  const [q] = storeOf(p).questions;
  assert.deepEqual([q.source, q.blocking, q.recommended, q.options.map((o) => o.effect)], ["orchestrator", true, "A", ["round", "accept"]]);
  assert.match(q.question, /^AT-1 \(src\/helper\.ts:3\): The name says nothing\.$/);
  assert.match(readDoc(p), /- \*\*A\*\* – One more fix round, fix it like this: AT-1 Name it after the domain term\.\n[^]*- \*\*B\*\* – Accept the finding and note it/);

  type(p, "Q-001", "B");
  const a = await answers(p, r);
  assert.equal(a.adapter.calls.length, 0, "nothing is built and nothing is reviewed again");
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.deepEqual(a.state.stories["ST-001"].notes.filter((n) => n.startsWith("accepted")), ["accepted by the user: AT-1 src/helper.ts:3: The name says nothing."]);
  assert.match(readFileSync(join(a.store.dir, "summary.md"), "utf8"), /## Findings accepted by the user\n\n- ST-001: AT-1 src\/helper\.ts:3: The name says nothing\./);
  assert.match(openQuestionsOf(r.integration), /\| ST-001 \| AT-1 \(src\/helper\.ts:3\): The name says nothing\. \| 2026-12-15 \| Accept the finding and note it \|/);
  assert.equal(subjects(p.dir, r.branch)[0], "ST-001: done");
});

test("still-open: free text is the order of one more round, past the round limit, and the rounds stay counted", async () => {
  const p = project({ stories: STORY, limits: { maxFixRounds: 1 } });
  const r = await launch(p, survivor());
  assert.equal(r.state.stories["ST-001"].blocked.kind, "still-open");
  assert.equal(r.state.stories["ST-001"].fixRounds, 1, "the limit is used up");

  type(p, "Q-001", "Call it priceHelper.");
  const a = await answers(p, r, [
    (request) => {
      assert.match(request.prompt, /Answer: Call it priceHelper\./);
      assert.match(request.prompt, /## Findings to fix\n\n- \*\*AT-1\*\*/, "the open finding goes with the answer");
      return fixes("src/price.ts")(request);
    },
    () => ok(reviewed({ previous: [{ id: "AT-1", state: "fixed" }] })),
  ]);
  const story = a.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 2, "not reset, and the extra round counted");
});

test("a run that finished with max-stories: `answers --max-stories` continues the blocked story and starts the next one", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "second-thing", {}]], limits: { maxStories: 1 } });
  const r = await launch(p, [() => ok(implemented({ result: "blocked", summary: "open", criteria: [], questions: [question()] }))]);
  assert.equal(r.state.stop.reason, "max-stories");
  assert.deepEqual(Object.keys(r.state.stories), ["ST-001"]);

  type(p, "Q-001", "ok");
  const a = await answers(p, r, [builds(), builder("ST-002", "second-thing")], { maxStories: 2 });
  assert.equal(a.state.limits.maxStories, 2);
  assert.deepEqual(Object.values(a.state.stories).map((s) => [s.id, s.phase]), [["ST-001", "done"], ["ST-002", "done"]], JSON.stringify(a.state.stories));
});
