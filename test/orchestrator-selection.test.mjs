import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startRun } from "../.claude/orchestrator/driver.ts";
import { commit } from "./fixtures/orchestrator/fake-harness.mjs";
import { NOW, project, run, sh } from "./fixtures/orchestrator/project.mjs";
import { withOrigin } from "./fixtures/orchestrator/remote.mjs";

// --------------------------------------------------------------------------
// `--stories` and `--feature` of `kataster staffellauf` (the rule itself: selection.test.mjs)
// --------------------------------------------------------------------------
const STORIES = [
  ["ST-001", "extract-helper", {}],
  ["ST-002", "check-stock", { dependsOn: ["ST-001"], feature: "stock" }],
  ["ST-003", "show-stock", { dependsOn: ["ST-002"], feature: "stock" }],
];
const start = (p, over) => startRun({ root: p.dir, config: p.config, profile: p.profile, now: NOW, only: null, ...over });
const feature = { stories: null, feature: "stock" };

test("a run whose selection waits for a story outside it is refused and leaves no worktree and no branch", () => {
  const p = project({ stories: STORIES });
  const r = run(p, ["--feature", "stock", "--no-push"]);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /the selection cannot be built from main:\n {2}- ST-002 depends on ST-001 \(ready, but not selected\)/);
  assert.equal(sh(p.dir, "branch", "--list", "staffellauf/*"), "");
  assert.equal(sh(p.dir, "worktree", "list").split("\n").length, 1);

  assert.equal(start(p, { select: feature }).ok, false);
  assert.ok(!existsSync(p.worktrees), "the run's name is free again");
  const named = start(p, { select: { stories: ["ST-001", "ST-002"], feature: null } });
  assert.ok(named.ok, named.detail);
  assert.deepEqual(named.state.only, ["ST-001", "ST-002"]);
});

test("the selection is judged on the base of the run, not on the checkout", () => {
  const p = project({ stories: STORIES });
  withOrigin(p);
  // On the feature branch ST-001 is done already; the checkout stays on main, where it is `ready`.
  const tree = join(p.scratch, "feature");
  sh(p.dir, "worktree", "add", "-q", "-b", "feature/stock", tree, "main");
  const path = "docs/stories/ST-001-extract-helper.md";
  commit(tree, path, readFileSync(join(tree, path), "utf8").replace("status: ready", "status: done").replaceAll("- [ ]", "- [x]"), "ST-001: done");
  sh(tree, "push", "-q", "origin", "feature/stock");
  sh(p.dir, "worktree", "remove", tree);

  const r = start(p, { select: feature, baseBranch: "feature/stock", overrides: { maxStories: 1 } });
  assert.ok(r.ok, r.detail);
  assert.deepEqual(r.state.only, ["ST-002", "ST-003"]);
  assert.ok(r.warnings.some((w) => /2 stories are selected, but the run starts at most 1/.test(w)), r.warnings.join("\n"));
});

test("--check and --dry-run warn about the selection; --feature rehearses its stories only", () => {
  const p = project({ stories: [...STORIES, ["ST-004", "sort-notes", { feature: "notes" }]] });
  for (const flag of ["--check", "--dry-run"]) {
    const r = run(p, [flag, "--feature", "stock"]);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /warning: a run would refuse to start, judged from this checkout: ST-002 depends on ST-001/);
  }
  const notes = run(p, ["--trockenlauf", "--merkmal", "notes"]);
  assert.equal(notes.status, 0, notes.stderr);
  assert.match(notes.stdout, /1\. ST-004/);
  assert.doesNotMatch(notes.stdout, /ST-00[123]/);
  assert.doesNotMatch(notes.stderr, /refuse to start/);
});

test("wrong use is exit 2", () => {
  const p = project();
  for (const args of [["--feature", ""], ["--feature", "stock", "--stories", "ST-001"]]) assert.equal(run(p, args).status, 2, args.join(" "));
});
