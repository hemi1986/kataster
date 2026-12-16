import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mergeStory } from "../.claude/orchestrator/merge.ts";
import { openStore } from "../.claude/orchestrator/store.ts";
import { commit, failure, implemented, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, RUN, builds, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// The merge: conflict, a dirty integration worktree, order of dependent stories
// --------------------------------------------------------------------------
test("a conflict with the integration branch blocks the story with step-failed and leaves its branch as it was", async () => {
  const p = project();
  let integration = "";
  const r = await launch(p, [(request) => {
    integration = openStore(p.dir, RUN).read().integrationWorktree;
    commit(integration, "src/shared.ts", "export const shared = 'integration';\n", "integration moves on");
    return builds({}, { extra: [["src/shared.ts", "export const shared = 'story';\n"]] })(request);
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "step-failed");
  assert.match(story.blocked.detail, /merge conflict with marathon\/2026-12-15 in: src\/shared\.ts/);
  const where = join(p.worktrees, "st-001");
  assert.equal(sh(where, "status", "--porcelain"), "", "the aborted rebase left a clean tree");
  assert.equal(sh(where, "branch", "--show-current"), "st-001-extract-helper");
  assert.ok(!existsSync(join(where, ".git", "rebase-merge")));
  assert.equal(subjects(p.dir, BRANCH)[0], "integration moves on");
});

test("a story branch that is behind the integration branch is rebased, gated again and merged", async () => {
  const p = project();
  const r = await launch(p, [(request) => {
    const integration = openStore(p.dir, RUN).read().integrationWorktree;
    commit(integration, "src/other.ts", "export const other = 1;\n", "integration moves on");
    return builds()(request);
  }]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.deepEqual(subjects(p.dir, BRANCH).slice(0, 2), ["ST-001: done", "Merge ST-001: extract helper"]);
  assert.ok(existsSync(join(r.integration, "src/other.ts")));
  assert.ok(existsSync(join(r.integration, "src/helper.ts")));
});

test("a dirty integration worktree stops the run with integration-red, nothing is repaired", async () => {
  const p = project();
  const r = await launch(p, [(request) => {
    writeFileSync(join(openStore(p.dir, RUN).read().integrationWorktree, "stray.txt"), "left behind\n");
    return builds()(request);
  }]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "integration-red");
  assert.match(r.result.stop.detail, /not clean before the merge: stray\.txt/);
  assert.equal(r.state.stories["ST-001"].phase, "merging", "the story stays where it was");
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"]);
});

test("the second story starts after the first is done, when it depends on it", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "use-helper", { dependsOn: ["ST-001"] }]] });
  const second = (request) => {
    commit(request.cwd, "src/use.ts", "export {};\n", "ST-002: use the helper");
    const file = join(request.cwd, "docs/stories/ST-002-use-helper.md");
    commit(request.cwd, "docs/stories/ST-002-use-helper.md", readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), "ST-002: tick the criteria");
    return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/use.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_c" });
  };
  const r = await launch(p, [builds(), second]);
  assert.deepEqual(Object.keys(r.state.stories), ["ST-001", "ST-002"]);
  assert.equal(r.state.stories["ST-002"].phase, "done");
  assert.equal(r.adapter.calls[1].story, "ST-002");
  assert.ok(existsSync(join(r.integration, "src/helper.ts")), "the second story was cut from the integration branch with the first in it");
});

// --------------------------------------------------------------------------
// Stops
// --------------------------------------------------------------------------
test("a refused login stops the run as harness-unavailable and blocks no story", async () => {
  const p = project();
  const r = await launch(p, [() => failure("auth", "401")]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "harness-unavailable");
  assert.equal(r.state.stories["ST-001"].phase, "implementing");
  assert.equal(r.state.stories["ST-001"].blocked, null);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.equal(r.adapter.closed, 1, "the adapter is closed");
});

test("an interrupt stops the run as interrupted and the story stays in its phase", async () => {
  const p = project();
  const abort = new AbortController();
  const r = await launch(p, [() => { abort.abort(); return failure("aborted", "stopped by the user"); }], { signal: abort.signal });
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "interrupted");
  assert.equal(r.state.stories["ST-001"].phase, "implementing");
});

test("--max-stories 1 stops after the first story", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "use-helper", {}]] });
  const r = await launch(p, [builds()], { overrides: { maxStories: 1 } });
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "max-stories");
  assert.deepEqual(Object.keys(r.state.stories), ["ST-001"]);
});

test("a run on a repository without a story to build ends at once with nothing-left", async () => {
  const p = project({ stories: [] });
  const r = await launch(p, []);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.equal(r.adapter.opened, 1);
  assert.equal(r.adapter.closed, 1);
});

test("mergeStory: a story without a branch fails with a reason, it does not throw", async () => {
  const p = project();
  const r = await launch(p, []);
  const run = r.state;
  const fake = { id: "ST-009", title: "x", branch: null, mergedIn: false, reviews: [] };
  const out = await mergeStory({ run, story: fake, worktree: run.integrationWorktree, criteria: [], env: {}, gateTimeoutMs: 1000, gateLog: join(p.scratch, "g.log"), e2e: false, noTracker: false, commitReviews: true, baseFlaky: [], root: p.dir, signal: new AbortController().signal });
  assert.ok(["failed", "gates"].includes(out.outcome.kind), JSON.stringify(out.outcome));
});
