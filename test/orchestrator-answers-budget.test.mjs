import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAnswers } from "../.claude/orchestrator/answers.ts";
import { drive } from "../.claude/orchestrator/driver.ts";
import { answers, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { blockedRun, buildsSecond } from "./fixtures/orchestrator/answers-merged.mjs";
import { createFakeHarness, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, run, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: the cost budget of a run holds for `answers` too
// --------------------------------------------------------------------------
const asks = () => ok(implemented({ result: "blocked", summary: "A decision is open.", criteria: [], questions: [question()] }), { session: "ses_b", usage: { costUsd: 2 } });
const at = () => new Date(2026, 11, 15, 11);

test("a used-up budget refuses before anything is applied; a higher --budget-usd lets the story go on", async () => {
  const p = project({ limits: { budgetUsd: 1 } });
  const r = await launch(p, [asks]);
  type(p, "Q-001", "ok");
  const head = subjects(p.dir, r.branch);
  for (const budgetUsd of [undefined, 2]) {
    const out = applyAnswers({ root: p.dir, config: p.config, profile: p.profile, now: at, run: r.state, budgetUsd });
    assert.equal(out.ok, false);
    assert.match(out.detail, new RegExp(`\\$2\\.00 of \\$${budgetUsd ?? 1}\\.00.*kataster staffellauf answers 2026-12-15 --budget-usd <n>`));
  }
  assert.equal(r.store.read().stories["ST-001"].phase, "blocked");
  assert.equal(storeOf(p).questions[0].appliedAt, null);
  assert.deepEqual(subjects(p.dir, r.branch), head);

  const applied = applyAnswers({ root: p.dir, config: p.config, profile: p.profile, now: at, run: r.state, budgetUsd: 10 });
  assert.ok(applied.ok, applied.detail);
  assert.equal(applied.go.state.limits.budgetUsd, 10);
  assert.equal(r.store.read().limits.budgetUsd, 10, "kept in the state of the run");
  await drive(applied.go.state, { adapter: createFakeHarness([builds()]), store: applied.go.store, config: p.config, root: p.dir, now: at, signal: new AbortController().signal, say: () => {} });
  assert.equal(r.store.read().stories["ST-001"].phase, "done", r.store.read().stories["ST-001"].blocked?.detail);
});

test("a new run keeps the budget of the old one", async () => {
  const { p, r } = await blockedRun();
  r.store.update((st) => {
    st.limits.budgetUsd = 7;
    return st;
  });
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  type(p, "Q-001", "ok");
  const a = await answers(p, { ...r, state: r.store.read() }, [buildsSecond()]);
  assert.equal(a.state.run, "2026-12-15-2");
  assert.equal(a.state.limits.budgetUsd, 7);
});

test("kataster staffellauf answers --budget-usd: checked like the flag of run", () => {
  const p = project();
  const wrong = run(p, ["answers", "--budget-usd", "0"]);
  assert.equal(wrong.status, 2, wrong.stderr);
  assert.match(wrong.stderr, /--budget-usd must be a number above 0/);
  assert.equal(run(p, ["answers", "--budget-usd", "5"]).status, 0);
  assert.match(run(p, ["--help"]).stdout, /kataster staffellauf answers \[<run>\] \[--budget-usd <n>\]/);
});
