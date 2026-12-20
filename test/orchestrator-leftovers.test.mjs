/**
 * What an earlier run leaves behind and the next one is told before it verifies the base (issue #75): the commands the
 * harness refused, and a worktree that still holds a story's branch.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { failure, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { RUN, builds, launch, project, run, sh } from "./fixtures/orchestrator/project.mjs";

const BRANCH_OF_STORY = "st-001-extract-helper";

test("--check names the commands the harness refused in the newest run, five distinct ones at most, and its summary", async () => {
  const p = project();
  const denials = ["Bash: git -C . status", "Bash: cd ..   && pwd", "Bash: a", "Bash: b", "Bash: c", "Bash: d"];
  const done = await launch(p, [(request) => ({ ...builds()(request), denials })]);
  assert.equal(done.state.stories["ST-001"].phase, "done", JSON.stringify(done.state.stories["ST-001"].blocked));

  const r = run(p, ["--check"]);
  assert.equal(r.status, 0, `a warning, never an error: ${r.stdout}${r.stderr}`);
  const line = r.stderr.split("\n").find((l) => l.includes("the harness refused"));
  assert.ok(line?.startsWith("warning: "), r.stderr);
  assert.match(line, new RegExp(`refused 6 commands in run ${RUN}: \`Bash: git -C \\. status\`, \`Bash: cd \\.\\. && pwd\``));
  assert.match(line, /`Bash: c`; and 1 more – see /);
  assert.doesNotMatch(line, /`Bash: d`/);
  assert.ok(line.endsWith(join(done.store.dir, "summary.md")), line);
});

test("--check says nothing about refused commands when the newest run had none", async () => {
  const p = project();
  await launch(p, [builds()]);
  assert.doesNotMatch(run(p, ["--check"]).stderr, /refused/);
});

test("a new run is refused where a blocked story's worktree holds its branch; retry is not", async () => {
  const p = project();
  const blocked = await launch(p, [() => failure("crash"), () => failure("crash")]);
  assert.equal(blocked.state.stories["ST-001"].phase, "blocked");
  const worktree = blocked.state.stories["ST-001"].worktree;

  for (const args of [["--check"], ["--dry-run"], []]) {
    const r = run(p, args);
    assert.equal(r.status, 1, `${args}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(`error: ST-001: its branch '${BRANCH_OF_STORY}' is checked out in `), r.stderr);
    assert.ok(r.stderr.includes(worktree), r.stderr);
    assert.match(r.stderr, new RegExp(`a worktree of run ${RUN}: go on with \`kataster staffellauf retry ST-001\``));
  }
  assert.equal(sh(p.dir, "branch", "--list", "staffellauf/*").split("\n").length, 1, "no second run was started");

  const retried = run(p, ["retry", "ST-001"]);
  assert.doesNotMatch(retried.stderr, /is checked out in/);
  assert.match(retried.stdout, /goes on/, retried.stderr);
});

test("a run with open questions is named with answers; a worktree of nobody and the main checkout with git", async () => {
  const p = project();
  const asked = await launch(p, [() => ok(implemented({ result: "blocked", criteria: [], questions: [question()] }))]);
  assert.ok(asked.store.readQuestions()?.questions.length, "the run has a question");
  assert.match(run(p, ["--check"]).stderr, new RegExp(`has open questions: answer them, then \`kataster staffellauf answers ${RUN}\``));

  const own = project();
  sh(own.dir, "worktree", "add", "-q", "-b", BRANCH_OF_STORY, join(own.scratch, "by-hand"));
  const hand = run(own, ["--check"]);
  assert.equal(hand.status, 1);
  assert.match(hand.stderr, /git worktree remove .*by-hand/);
  assert.equal(run(own, ["--check", "--stories", "ST-999"]).status, 0, "only selected stories count");

  const here = project();
  sh(here.dir, "switch", "-q", "-c", BRANCH_OF_STORY);
  assert.match(run(here, ["--check"]).stderr, /switch this checkout to another branch/);
});
