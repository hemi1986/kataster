import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { openStore } from "../.claude/orchestrator/store.ts";
import { answers, lineOf, openQuestionsOf, readDoc, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { blockedRun, buildsSecond, URL } from "./fixtures/orchestrator/answers-merged.mjs";
import { BRANCH, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: the integration branch is merged – a new run of the continued stories
// --------------------------------------------------------------------------
test("while the pull request is open, the same run goes on and its pull request is edited", async () => {
  const { p, gh, r } = await blockedRun();
  gh.set({ open: [{ url: URL, number: 12 }], viewState: "OPEN" });
  type(p, "Q-001", "ok");
  const a = await answers(p, r, [buildsSecond()]);
  assert.equal(a.state.run, r.state.run);
  assert.equal(a.state.stories["ST-002"].phase, "done", a.state.stories["ST-002"].blocked?.detail);
  assert.equal(a.result.pr, URL);
  assert.deepEqual(gh.calls().slice(2).map((c) => c.args.slice(0, 2).join(" ")), ["pr view", "pr list", "pr edit"]);
});

test("a merged integration branch: a new run of the continued stories, fresh from the new base; the old run stays", async () => {
  const { p, bare, r } = await blockedRun();
  // The pull request is merged: origin's main moves to the integration branch.
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  const oldState = readFileSync(r.store.file, "utf8");
  type(p, "Q-001", "Round to the cent");

  const a = await answers(p, r, [buildsSecond((request) => {
    assert.match(request.prompt, /## Answers\n\n### Q-001 – Which rounding\?\n\nAnswer: Round to the cent/);
    assert.ok(existsSync(join(request.cwd, "src/helper.ts")), "cut from the merged base");
    assert.ok(!existsSync(join(request.cwd, "src/stock.ts")), "nothing of the earlier pass");
  })]);
  assert.equal(a.state.run, "2026-12-15-2");
  assert.equal(a.state.integrationBranch, "staffellauf/2026-12-15-2");
  assert.deepEqual(a.state.only, ["ST-002"]);
  assert.deepEqual(Object.keys(a.state.stories), ["ST-002"]);
  assert.equal(a.state.stories["ST-002"].phase, "done", a.state.stories["ST-002"].blocked?.detail);
  assert.equal(lineOf(a, "Q-001"), "Q-001 ST-002: applied – ST-002 continues in run 2026-12-15-2");
  assert.ok(existsSync(join(a.store.dir, "base-verify.log")), "the new base is checked like the base of every run");
  assert.equal(subjects(p.dir, "staffellauf/2026-12-15-2")[0], "ST-002: done");
  assert.match(openQuestionsOf(a.state.integrationWorktree), /\| ST-002 \| Which rounding\? \| 2026-12-15 \| Round to the cent \|/);

  assert.equal(readFileSync(r.store.file, "utf8"), oldState, "the old run is unchanged");
  const [q] = storeOf(p).questions;
  assert.ok(q.appliedAt);
  assert.equal(q.continuedIn, "2026-12-15-2");
  for (const store of [r.store, openStore(p.dir, "2026-12-15-2")]) {
    assert.match(readFileSync(join(store.dir, "log.jsonl"), "utf8"), /"event":"answered"/);
  }
  assert.match(readDoc(p), /continued in run 2026-12-15-2/);
  assert.ok(git(p.dir, ["rev-parse", "--verify", "kataster/2026-12-15-2/st-002-check-stock"]).ok, "the old branch keeps its work under a new name");
});
