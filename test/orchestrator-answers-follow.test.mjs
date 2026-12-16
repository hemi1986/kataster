import assert from "node:assert/strict";
import { test } from "node:test";
import { writeQuestions } from "../.claude/orchestrator/questions.ts";
import { answers, openQuestionsOf, type } from "./fixtures/orchestrator/answers.mjs";
import { blockedRun, buildsSecond } from "./fixtures/orchestrator/answers-merged.mjs";
import { implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: a second run over an answered story, and what an answer does not start
// --------------------------------------------------------------------------
const blocks = (...questions) => () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions }), { session: "ses_b" });
const currency = question({ question: "Which currency?", kind: "product" });

test("a new run counts its IDs anew: the earlier answer is not displaced by the one with the same ID", async () => {
  const { p, r } = await blockedRun();
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  type(p, "Q-001", "Round to the cent");
  const first = await answers(p, r, [blocks(currency)]);
  assert.equal(first.state.run, "2026-12-15-2");
  assert.equal(first.state.stories["ST-002"].blocked?.kind, "question");

  type(p, "Q-001", "Euro only", "2026-12-15-2");
  const a = await answers(p, first, [buildsSecond((request) => {
    assert.match(request.prompt, /Answer: Round to the cent\n/);
    assert.match(request.prompt, /Answer: Euro only\n/);
  })]);
  assert.equal(a.state.stories["ST-002"].phase, "done", a.state.stories["ST-002"].blocked?.detail);
  const table = openQuestionsOf(a.state.integrationWorktree);
  assert.match(table, /\| Which rounding\? \| 2026-12-15 \| Round to the cent \|/);
  assert.match(table, /\| Which currency\? \| 2026-12-15 \| Euro only \|/);
});

test("a new run carries what was recorded, also what was recorded by the same answers", async () => {
  const { p, r } = await blockedRun();
  r.store.update((st) => {
    st.stories["ST-002"].answered = [{ id: "Q-009", question: "Which unit?", answer: "Pieces", askedAt: "2026-12-15T10:00:00.000Z", recorded: true }];
    return st;
  });
  r.store.updateQuestions((s) => ({
    ...s,
    questions: [...s.questions, { ...s.questions[0], id: "Q-002", source: "code-reviewer", question: "Which label?", blocking: false }],
  }));
  writeQuestions(p.dir, r.store, r.store.read(), new Date(2026, 11, 15, 11));
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  type(p, "Q-001", "ok");
  type(p, "Q-002", "Stock");
  const a = await answers(p, { ...r, state: r.store.read() }, [buildsSecond((request) => {
    assert.match(request.prompt, /## Decided by the user\n\n- Which unit\? → Pieces\n- Which label\? → Stock\n/);
  })]);
  assert.equal(a.state.stories["ST-002"].phase, "done", a.state.stories["ST-002"].blocked?.detail);
});

test("answers to non-blocking questions alone leave the count of blocked stories: no further story starts", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }], ["ST-002", "check-stock", {}], ["ST-003", "count-stock", {}]], limits: { maxFailures: 1 } });
  const r = await launch(p, [builds(), () => ok(reviewed({ questions: [question()] })), blocks(currency)]);
  assert.equal(r.state.stop.reason, "max-failures");
  type(p, "Q-001", "Digits only");
  const a = await answers(p, r);
  assert.equal(a.adapter.calls.length, 0);
  assert.equal(a.state.stories["ST-003"], undefined);
  assert.equal(a.state.consecutiveBlocked, 1);
  assert.match(openQuestionsOf(r.integration), /\| ST-001 \| Which rounding\? \| 2026-12-15 \| Digits only \|/);
  assert.equal(a.result.status, "finished");
  assert.ok(a.result.finish, "the finish ran");
});
