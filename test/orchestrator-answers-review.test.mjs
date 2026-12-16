import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answers, lineOf, openQuestionsOf, readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { commit, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: the reviewers' questions, and the round limit over red checks
// --------------------------------------------------------------------------
const STORY = [["ST-001", "extract-helper", { risk: "medium" }]];
const CRITERIA = [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }];

/** A fix pass that names the finding as fixed. */
const fixes = (file = "src/more.ts", id = "AT-1") => (request) => {
  commit(request.cwd, file, `export const ${file.replace(/\W/g, "_")} = 1;\n`, "ST-001: fix");
  return ok(implemented({ resolved: [{ id, action: "fixed", note: "tried" }], criteria: CRITERIA }), { session: "ses_b" });
};

test("fix-rounds over red checks: there is nothing to accept, A is one more round with the checks as the order", async () => {
  const p = project({ check: true, limits: { maxFixRounds: 0 } });
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "fix-rounds");
  const [q] = storeOf(p).questions;
  assert.match(q.question, /not through after its fix rounds: verify/);
  assert.deepEqual(q.options.map((o) => o.effect), ["round", "replan"]);

  type(p, "Q-001", "ok");
  const a = await answers(p, r, [(request) => {
    assert.match(request.prompt, /## What the checks found\n\n### verify/);
    commit(request.cwd, "ok.txt", "ok\n", "ST-001: fix the check");
    return ok(implemented({ criteria: CRITERIA }), { session: "ses_b" });
  }]);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
});

test("a question of an earlier review round is in the document, also when the story is merged; its answer is committed on the integration branch", async () => {
  const p = project({ stories: STORY });
  const asked = question({ question: "How is a book number built?", kind: "domain" });
  const r = await launch(p, [
    builds(),
    () => ok(reviewed({ verdict: "fix", findings: [finding()], questions: [asked, question({ question: "Which lint rule?", kind: "technical" })] })),
    fixes("src/more.ts", "CR-1"),
  ]);
  assert.equal(r.state.stories["ST-001"].phase, "done", r.state.stories["ST-001"].blocked?.detail);
  assert.deepEqual(storeOf(p).questions.map((q) => [q.question, q.source, q.blocking]), [["How is a book number built?", "code-reviewer", false]]);
  assert.match(readDoc(p), /### Q-001 · domain · story `ST-001`\n\n\*\*How is a book number built\?\*\*/);

  type(p, "Q-001", "Digits only");
  const a = await answers(p, r);
  assert.equal(a.adapter.calls.length, 0);
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-001: applied");
  assert.equal(subjects(p.dir, r.branch)[0], "ST-001: answered questions");
  assert.match(openQuestionsOf(r.integration), /\| ST-001 \| How is a book number built\? \| 2026-12-15 \| Digits only \|/);
  assert.equal(a.state.status, "finished");
  assert.doesNotMatch(readFileSync(join(a.store.dir, "summary.md"), "utf8"), /## Open questions[^]*How is a book number built/, "answered, so no open question");
});

test("a reviewer that blocks with a question: the answer is one more round of the builder, with the blocking findings", async () => {
  const p = project({ stories: STORY });
  const r = await launch(p, [builds(), () => ok(reviewed({ verdict: "block", summary: "Cannot be solved.", findings: [finding()], questions: [question({ kind: "technical" })] }))]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "review-block");
  assert.deepEqual(storeOf(p).questions.map((q) => [q.source, q.blocking]), [["code-reviewer", true]], "the reviewer's own question, none of the orchestrator's");
  type(p, "Q-001", "A");
  const a = await answers(p, r, [
    (request) => {
      assert.match(request.prompt, /Answer: Round up/);
      assert.match(request.prompt, /\*\*CR-1\*\*/);
      return fixes("src/more.ts", "CR-1")(request);
    },
    () => ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] })),
  ]);
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.equal(a.state.stories["ST-001"].fixRounds, 1);
});
