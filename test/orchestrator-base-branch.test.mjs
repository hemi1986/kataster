import assert from "node:assert/strict";
import { test } from "node:test";
import { pushRefusal } from "../.claude/orchestrator/finish.ts";
import { BRANCH, project, run, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// `--base <branch>`: the push refusal and the command line; the runs themselves are in orchestrator-base-branch-run.test.mjs
// --------------------------------------------------------------------------
const FEATURE = "feature/big-thing";

test("the push is refused for the run's base branch as well as for the default branch", () => {
  assert.equal(pushRefusal(FEATURE, {}, FEATURE), `refusing to push '${FEATURE}': it is the base branch of the run`);
  assert.equal(pushRefusal("main", {}, FEATURE), "refusing to push 'main': it is the default branch");
  assert.equal(pushRefusal(BRANCH, {}, FEATURE), null);
});

test("kataster staffellauf --base: checked as a branch name, named by --dry-run and in the plan", () => {
  const p = project();
  for (const [value, message] of [["origin/main", /--base takes the branch, not the remote ref: --base main/], ["bad..name", /'bad\.\.name' is none/]]) {
    const r = run(p, ["--dry-run", "--base", value]);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, message);
  }

  const plain = run(p, ["--dry-run"]);
  assert.equal(plain.status, 0, `${plain.stdout}${plain.stderr}`);
  assert.match(plain.stdout, /^Base branch: main \(the default branch; --base picks another\) – the run is cut from it/m);

  sh(p.dir, "branch", FEATURE);
  const dry = run(p, ["--dry-run", "--base", FEATURE]);
  assert.equal(dry.status, 0, `${dry.stdout}${dry.stderr}`);
  assert.match(dry.stdout, /^Base branch: feature\/big-thing – the run is cut from it \(origin\/feature\/big-thing after a fetch\)/m);

  const plan = run(p, ["--dry-run", "--markdown", "--basis", FEATURE]);
  assert.equal(plan.status, 0, `${plan.stdout}${plan.stderr}`);
  assert.match(plan.stdout, /^Base branch: `feature\/big-thing` – the run is cut from it and its pull request targets it\.$/m);
});

test("kataster staffellauf --check --base: a branch that is neither local nor on origin is a warning, not an error", () => {
  const p = project();
  const r = run(p, ["--check", "--base", "feature/nowhere"]);
  assert.match(r.stderr, /warning: the base branch 'feature\/nowhere' \(--base\) is neither a local branch nor origin\/feature\/nowhere yet/);
  sh(p.dir, "branch", FEATURE);
  const known = run(p, ["--check", "--base", FEATURE]);
  assert.doesNotMatch(known.stderr, /the base branch/);
});
