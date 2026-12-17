import assert from "node:assert/strict";
import { test } from "node:test";
import { applyAnswers } from "../.claude/orchestrator/answers.ts";
import { answers, lineOf, storeOf, type } from "./fixtures/orchestrator/answers.mjs";
import { blockedRun, buildsSecond, URL } from "./fixtures/orchestrator/answers-merged.mjs";
import { question, reviewed, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T12: what tells whether the integration branch is merged, and what a merged branch cannot take any more
// --------------------------------------------------------------------------
test("a squash merge is told by the pull request; a gh that fails is an error and nothing is applied", async () => {
  const { p, gh, r } = await blockedRun();
  type(p, "Q-001", "ok");
  gh.set({ failView: true });
  const failed = applyAnswers({ root: p.dir, config: p.config, profile: p.profile, now: () => new Date(2026, 11, 15, 11), run: r.state });
  assert.equal(failed.ok, false);
  assert.match(failed.detail, /gh pr view/);
  assert.equal(storeOf(p).questions[0].appliedAt, null);

  gh.set({ viewState: "MERGED", createUrl: URL });
  const a = await answers(p, r, [buildsSecond()]);
  assert.equal(a.state.run, "2026-12-15-2");
});

test("a merged branch with nothing to continue records nothing and starts no run", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const bare = withOrigin(p);
  fakeGh(p, { createUrl: URL });
  const r = await launch(p, [builds(), () => ok(reviewed({ questions: [question()] }))]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  sh(p.dir, "push", "-q", "origin", `${BRANCH}:main`);
  type(p, "Q-001", "ok");
  const a = await answers(p, r);
  assert.equal(a.applied.go, null);
  assert.match(lineOf(a, "Q-001"), /not recorded: staffellauf\/2026-12-15 is merged/);
  assert.equal(storeOf(p).questions[0].appliedAt, null);
});
