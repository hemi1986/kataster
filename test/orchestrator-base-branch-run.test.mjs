import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { isMerged } from "../.claude/orchestrator/resume.ts";
import { runStateErrors } from "../.claude/orchestrator/store.ts";
import { runBase } from "../.claude/orchestrator/worktree.ts";
import { commit } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// `--base <branch>`: a run cut from a feature branch whose pull request goes back to that branch
// --------------------------------------------------------------------------
const FEATURE = "feature/big-thing";

/** A feature branch with a commit of its own, pushed to origin; the main checkout stays on `main`. */
function withFeature(p) {
  sh(p.dir, "branch", FEATURE, "main");
  const worktree = join(p.scratch, "feature");
  sh(p.dir, "worktree", "add", "-q", worktree, FEATURE);
  commit(worktree, "src/big.ts", "export const big = 1;\n", "start the big thing");
  sh(worktree, "push", "-q", "origin", FEATURE);
  sh(p.dir, "worktree", "remove", worktree);
  return sh(p.dir, "rev-parse", FEATURE);
}

test("a run with a base branch is cut from it, keeps it in its state and opens its pull request against it", async () => {
  const p = project();
  const bare = withOrigin(p);
  const tip = withFeature(p);
  const gh = fakeGh(p, {});
  const mainBefore = sh(bare, "rev-parse", "refs/heads/main");

  const r = await launch(p, [builds()], { baseBranch: FEATURE });
  assert.equal(r.result.status, "finished");
  assert.equal(r.state.base, `origin/${FEATURE}`);
  assert.equal(r.state.baseBranch, FEATURE, "the run keeps its base branch");
  assert.equal(r.state.baseCommit, tip);
  assert.equal(sh(p.dir, "merge-base", "--is-ancestor", tip, BRANCH), "", "the integration branch holds the feature branch");

  const create = gh.calls().find((c) => c.args[1] === "create");
  assert.equal(create.args[create.args.indexOf("--base") + 1], FEATURE, "the pull request goes to the base branch");
  assert.equal(sh(bare, "rev-parse", "refs/heads/main"), mainBefore, "the default branch is not touched");
  assert.equal(sh(bare, "rev-parse", `refs/heads/${FEATURE}`), tip, "the base branch is not pushed");
});

test("without a base branch the run is cut from the default branch and says so in its state", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  assert.equal(r.state.baseBranch, "main");
  assert.equal(runBase(r.state, p.profile), "main");
  assert.equal(runBase({}, { repo: { defaultBranch: "trunk" } }), "trunk", "a state from before --base: the default branch");
  assert.equal(runBase({ baseBranch: FEATURE }, { repo: { defaultBranch: "trunk" } }), FEATURE);
});

test("isMerged reads the run's base branch: merged into the feature branch is merged, into main it is not looked at", async () => {
  const p = project();
  withOrigin(p);
  withFeature(p);
  fakeGh(p, {});
  const r = await launch(p, [builds()], { baseBranch: FEATURE });
  const state = r.store.read();
  const warnings = [];
  const before = isMerged(p.dir, { ...state, pr: null }, p.profile, warnings);
  assert.deepEqual(before, { ok: true, merged: false });
  // The pull request is merged into the feature branch, not into main.
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:refs/heads/${FEATURE}`);
  const after = isMerged(p.dir, { ...state, pr: null }, p.profile, warnings);
  assert.deepEqual(after, { ok: true, merged: true });
  assert.deepEqual(isMerged(p.dir, { ...state, baseBranch: "main", pr: null }, p.profile, warnings), { ok: true, merged: false }, "main does not hold it");
});

test("a state with a base branch that is no name is refused, one without it is whole", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  const { baseBranch, ...older } = r.store.read();
  assert.equal(baseBranch, "main");
  assert.deepEqual(runStateErrors(older), [], "a state from before --base");
  assert.deepEqual(runStateErrors({ ...older, baseBranch: "" }), ["baseBranch must be the name of a branch"]);
});
