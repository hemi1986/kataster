import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { answers, docOf, lineOf, openQuestionsOf, readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { failure, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, checkout, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: a blocked story asks, the user answers in the document, `answers` goes on
// --------------------------------------------------------------------------
const asks = (...questions) => () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions }), { session: "ses_b" });
const rounding = question();
const currency = question({ question: "Which currency?", kind: "product", options: [{ key: "A", answer: "Euro", consequence: "one" }, { key: "B", answer: "Franc", consequence: "two" }], recommended: "B" });

test("a blocked story's question is in the document at once; the answer continues the story and lands in OPEN_QUESTIONS.md", async () => {
  const p = project();
  const before = checkout(p.dir);
  let atBlock = null;
  const r = await launch(p, [asks(rounding)], { onSay: (l) => {
    if (l.startsWith("ST-001: blocked")) queueMicrotask(() => (atBlock = existsSync(docOf(p))));
  } });
  assert.equal(r.state.stories["ST-001"].blocked.kind, "question");
  assert.equal(atBlock, true, "written when the story blocked, not only at the end");
  assert.deepEqual(checkout(p.dir), before, "the document is ignored by git");
  const doc = readDoc(p);
  assert.match(doc, /^---\nkataster: story-questions\n/);
  assert.match(doc, /### Q-001 · domain · story `ST-001` · blocks\n\n\*\*Which rounding\?\*\*\n\nEvidence\n- The story does not say\.\n\nRecommended: \*\*A\*\*/);
  assert.deepEqual(storeOf(p).questions.map((q) => [q.id, q.story, q.source, q.blocking, q.appliedAt]), [["Q-001", "ST-001", "builder", true, null]]);

  type(p, "Q-001", "B");
  const a = await answers(p, r, [(request) => {
    assert.match(request.prompt, /## Answers\n\n### Q-001 – Which rounding\?\n\nAnswer: Round down/);
    assert.equal(request.session, null, "the blocked pass had not set a session to go on with");
    return builds()(request);
  }]);
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-001: applied");
  assert.equal(a.state.stories["ST-001"].phase, "done", a.state.stories["ST-001"].blocked?.detail);
  assert.equal(a.state.status, "finished");
  assert.equal(a.state.run, r.state.run, "the same run");
  assert.equal(subjects(p.dir, r.branch)[0], "ST-001: done");
  assert.match(openQuestionsOf(r.integration), /\| ST-001 \| Which rounding\? \| 2026-12-15 \| Round down \|/);
  assert.doesNotMatch(openQuestionsOf(r.integration), /\| – \| – \|/, "the placeholder row is gone");
  assert.match(sh(r.integration, "show", "--name-only", "--format=", "HEAD"), /docs\/stories\/OPEN_QUESTIONS\.md/, "in the commit of the merge's books");
  assert.equal(sh(p.dir, "log", "--format=%s", "main..st-001-extract-helper", "--", "docs/stories/OPEN_QUESTIONS.md"), "", "never on the story branch");
  assert.ok(storeOf(p).questions[0].appliedAt);
  assert.match(readDoc(p), /## Applied\n\n- Q-001 · story `ST-001` – Which rounding\? → B\n/);

  // The same answer again: nothing is applied and no run starts.
  const again = await answers(p, a, []);
  assert.equal(again.applied.go, null);
  assert.equal(lineOf(again, "Q-001"), "Q-001 ST-001: applied (earlier)");
  assert.equal(openQuestionsOf(r.integration).match(/Which rounding/g).length, 1);
});

test("a story goes on only when every blocking question is answered; talk and a wrong letter stay open; typed text survives a rewrite", async () => {
  const p = project();
  const r = await launch(p, [asks(rounding, currency)]);
  type(p, "Q-001", "ok");
  type(p, "Q-002", "talk – what about tax?");
  let a = await answers(p, r);
  assert.equal(a.applied.go, null);
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-001: answered – ST-001 waits for Q-002");
  assert.equal(lineOf(a, "Q-002"), "Q-002 ST-001: talk – still open");

  type(p, "Q-002", "C");
  a = await answers(p, r);
  assert.equal(lineOf(a, "Q-002"), "Q-002 ST-001: error: 'C' is no option (A, B)");
  assert.equal(a.state.stories["ST-001"].phase, "blocked");
  assert.match(readDoc(p), /\*\*Answer:\*\* ok\n/);
  assert.match(readDoc(p), /\*\*Answer:\*\* C\n/);

  type(p, "Q-002", "Both, shown side by side");
  a = await answers(p, r, [(request) => {
    assert.match(request.prompt, /Answer: Round up\n/);
    assert.match(request.prompt, /Answer: Both, shown side by side\n/);
    return builds()(request);
  }]);
  assert.equal(a.state.stories["ST-001"].phase, "done");
  const table = openQuestionsOf(r.integration);
  assert.match(table, /\| Which rounding\? \| 2026-12-15 \| Round up \|/);
  assert.match(table, /\| Which currency\? \| 2026-12-15 \| Both, shown side by side \|/);
});

test("blocked without a question: the document says so and answers resumes nothing", async () => {
  const p = project();
  const r = await launch(p, [() => ok("not json", { text: "sorry" }), () => ok("still not", { text: "sorry" })]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "invalid-output");
  assert.equal(storeOf(p).questions.length, 0);
  assert.match(readDoc(p), /## Blocked without a question\n\n- `ST-001` – blocked \(invalid-output\): .* `kataster staffellauf retry ST-001` starts it again; `kataster staffellauf answers` does not\./);
  const a = await answers(p, r);
  assert.equal(a.applied.go, null);
  assert.deepEqual(a.applied.lines, []);
});

test("a spec block names /review-stories, records the answer and is never continued", async () => {
  const p = project();
  const r = await launch(p, [() => ok(implemented({ result: "spec-wrong", summary: "The story contradicts itself.", criteria: [], questions: [rounding] }))]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "spec");
  assert.match(readDoc(p), /This story is blocked as `spec`: `kataster staffellauf answers` does not resume it – rework it with `\/review-stories`\./);
  type(p, "Q-001", "ok");
  const a = await answers(p, r);
  assert.equal(a.state.stories["ST-001"].phase, "blocked", "not continued");
  assert.equal(a.adapter.calls.length, 0);
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-001: applied – ST-001 stays blocked (spec)");
  assert.match(openQuestionsOf(r.integration), /\| Which rounding\? \| 2026-12-15 \| Round up \|/);
  assert.equal(subjects(p.dir, r.branch)[0], "ST-001: answered questions");
  assert.match(readDoc(p), /## Blocked without a question\n\n- `ST-001` – blocked \(spec\): .*Rework it with `\/review-stories`/);
});

test("answers refuses while a story is half way, and a run whose questions are all applied asks nothing more", async () => {
  const p = project();
  const r = await launch(p, [asks(rounding)]);
  r.store.update((st) => {
    Object.assign(st.stories["ST-001"], { phase: "implementing", blocked: null });
    return st;
  });
  const { applyAnswers } = await import("../.claude/orchestrator/answers.ts");
  const out = applyAnswers({ root: p.dir, config: p.config, profile: p.profile, now: () => new Date(), run: r.store.read() });
  assert.equal(out.ok, false);
  assert.match(out.detail, /in the middle of ST-001 – `kataster staffellauf resume 2026-12-15`/);
});

test("a step failure has no question either", async () => {
  const p = project();
  const r = await launch(p, [() => failure("crash", "a"), () => failure("crash", "b")]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "step-failed");
  assert.match(readDoc(p), /blocked \(step-failed\)/);
  assert.ok(existsSync(join(p.dir, ".claude/state/orchestrator/2026-12-15/questions.json")));
});
