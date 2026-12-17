import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { abortMerge, updateBranch } from "../.claude/orchestrator/merge.ts";
import { sh } from "./fixtures/orchestrator/project.mjs";
import { commitAt, worktrees } from "./fixtures/orchestrator/worktrees.mjs";

// --------------------------------------------------------------------------
// T11 – step 1 of the merge queue: the story branch takes in the integration branch
// --------------------------------------------------------------------------
const { integration, start } = worktrees(8);
const ctx = (w, over = {}) => ({ run: { integrationBranch: integration.branch, integrationWorktree: integration.worktree }, story: { ...w.story, ...over }, worktree: w.worktree });
const standing = (w) => git(w.worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;
const rebasing = (w) => git(w.worktree, ["rev-parse", "-q", "--verify", "REBASE_HEAD"]).ok;
const parents = (w) => sh(w.worktree, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").length - 1;

test("a branch that is up to date is left as it is", () => {
  const w = start();
  commitAt(w.worktree, "src/own.ts", "export {};\n", `${w.id}: own`);
  assert.equal(updateBranch(ctx(w)), null);
  assert.equal(parents(w), 1);
});

test("a rebase that stops names fewer files than the merge: the conflict comes from the merge, the rebase is aborted", () => {
  const w = start();
  commitAt(w.worktree, "src/shared.ts", "export const shared = 'story';\n", `${w.id}: shared`);
  commitAt(w.worktree, "src/order.ts", "export const order = 'story';\n", `${w.id}: order`);
  commitAt(integration.worktree, "src/shared.ts", "export const shared = 'integration-a';\n", "integration: shared");
  commitAt(integration.worktree, "src/order.ts", "export const order = 'integration-a';\n", "integration: order");

  // What a rebase would say: it stops at the first commit and names that commit's file only.
  const probe = git(w.worktree, ["rebase", integration.branch]);
  assert.equal(probe.ok, false);
  assert.deepEqual(git(w.worktree, ["diff", "--name-only", "--diff-filter=U"]).stdout.trim().split("\n"), ["src/shared.ts"]);
  assert.equal(git(w.worktree, ["rebase", "--abort"]).ok, true);

  const out = updateBranch(ctx(w));
  assert.deepEqual(out, { kind: "conflict", files: ["src/order.ts", "src/shared.ts"] });
  assert.equal(standing(w), true, "the merge stands, with its markers, for the builder");
  assert.equal(rebasing(w), false, "the rebase is gone");
  assert.match(sh(w.worktree, "diff", "--name-only", "--diff-filter=U"), /src\/order\.ts\nsrc\/shared\.ts/);
  assert.equal(abortMerge(w.worktree).ok, true);
  assert.equal(standing(w), false);
  assert.equal(sh(w.worktree, "status", "--porcelain"), "");
});

test("a change the branch takes back itself breaks only the rebase: the merge is clean and committed, no builder is needed", () => {
  commitAt(integration.worktree, "src/t3.ts", "export const v = 1;\n", "integration: t3");
  const w = start();
  commitAt(w.worktree, "src/t3.ts", "export const v = 'story';\n", `${w.id}: change`);
  commitAt(w.worktree, "src/t3.ts", "export const v = 1;\n", `${w.id}: take it back`);
  commitAt(integration.worktree, "src/t3.ts", "export const v = 'integration';\n", "integration: t3 again");
  assert.equal(git(w.worktree, ["rebase", integration.branch]).ok, false, "the rebase would stop");
  assert.equal(git(w.worktree, ["rebase", "--abort"]).ok, true);

  assert.equal(updateBranch(ctx(w)), null);
  assert.equal(standing(w), false, "committed");
  assert.equal(parents(w), 2, "a merge commit");
  assert.equal(git(w.worktree, ["merge-base", "--is-ancestor", integration.branch, "HEAD"]).ok, true);
  assert.equal(sh(w.worktree, "status", "--porcelain"), "");
  assert.match(sh(w.worktree, "log", "-1", "--format=%s"), /^Merge branch/);
});

test("a branch with a merge commit of its own is updated by a merge, whatever `mergedIn` says – a rebase would present the resolved conflict again", () => {
  commitAt(integration.worktree, "src/t4.ts", "export const v = 1;\n", "integration: t4");
  const w = start();
  commitAt(w.worktree, "src/t4.ts", "export const v = 'story';\n", `${w.id}: change`);
  commitAt(w.worktree, "src/t4.ts", "export const v = 1;\n", `${w.id}: take it back`);
  commitAt(integration.worktree, "src/t4.ts", "export const v = 'integration';\n", "integration: c1");
  assert.equal(updateBranch(ctx(w)), null);
  const merged = sh(w.worktree, "rev-parse", "HEAD");

  commitAt(integration.worktree, "src/elsewhere.ts", "export {};\n", "integration: c2, another file");
  assert.equal(updateBranch(ctx(w, { mergedIn: false })), null);
  assert.equal(git(w.worktree, ["merge-base", "--is-ancestor", merged, "HEAD"]).ok, true, "the first merge commit is still there – nothing was rewritten");
  assert.equal(parents(w), 2);
  assert.equal(git(w.worktree, ["merge-base", "--is-ancestor", integration.branch, "HEAD"]).ok, true);
});

test("`mergedIn`: a conflict stands as it is – no --abort – with the files of that merge", () => {
  const w = start();
  commitAt(w.worktree, "src/shared.ts", "export const shared = 'story';\n", `${w.id}: shared`);
  commitAt(integration.worktree, "src/shared.ts", "export const shared = 'integration-d';\n", "integration: d");
  const out = updateBranch(ctx(w, { mergedIn: true }));
  assert.deepEqual(out, { kind: "conflict", files: ["src/shared.ts"] });
  assert.equal(standing(w), true);
  assert.equal(abortMerge(w.worktree).ok, true);
});

test("a merge that fails for another reason is aborted and is `failed`, not a conflict – with a rebase and with a merge", () => {
  for (const mergedIn of [false, true]) {
    const w = start();
    commitAt(w.worktree, "src/own.ts", "export {};\n", `${w.id}: own`);
    commitAt(integration.worktree, `src/new-${w.id}.ts`, "export const fromIntegration = 1;\n", `integration: new file for ${w.id}`);
    writeFileSync(join(w.worktree, `src/new-${w.id}.ts`), "an untracked file in the way\n");
    const out = updateBranch(ctx(w, { mergedIn }));
    assert.equal(out?.kind, "failed", JSON.stringify(out));
    assert.match(out.detail, /git (merge|rebase) staffellauf\//);
    assert.equal(standing(w), false);
    assert.equal(rebasing(w), false);
    assert.equal(sh(w.worktree, "log", "-1", "--format=%s"), `${w.id}: own`, "the branch is as it was");
  }
});

test("abortMerge: nothing to abort is no error", () => {
  const w = start();
  assert.deepEqual(abortMerge(w.worktree), { ok: true });
});
