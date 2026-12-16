import assert from "node:assert/strict";
import { test } from "node:test";
import { commit, finding, implemented, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { CRITERIA, TWO_FILES, integrationMoves, resolves } from "./fixtures/orchestrator/conflict.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: reviewers after a conflict round
// --------------------------------------------------------------------------
const steps = (r) => r.adapter.calls.map((c) => c.step);
const passes = (then) => () => {
  then?.();
  return ok(reviewed(), { session: "ses_r" });
};

test("light lane: the code reviewer runs again after the conflict round, the acceptance tester is not part of this lane", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, [builds({}, { extra: TWO_FILES }), passes(() => integrationMoves(p)), resolves(), passes()]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.equal(story.lane, "light");
  assert.deepEqual(steps(r), ["implement", "code-reviewer", "implement", "code-reviewer"]);
  assert.match(r.adapter.calls[2].prompt, /Resolve the merge conflict of story ST-001/);
  assert.equal(r.adapter.calls[3].session, null, "a review always starts a new session");
});

test("full lane (raised by riskFound): after the conflict round the code reviewer runs again, and only it", async () => {
  const p = project();
  const r = await launch(p, [
    builds({ riskFound: "the helper decides who may see an order" }, { extra: TWO_FILES }),
    passes(),
    passes(() => integrationMoves(p)),
    resolves(),
    passes(),
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.equal(story.lane, "full");
  assert.deepEqual(steps(r), ["implement", "code-reviewer", "acceptance-tester", "implement", "code-reviewer"]);
});

test("what the builder said to the code reviewer's findings is not lost when the acceptance tester ran after it", async () => {
  const p = project();
  const r = await launch(p, [
    builds({ riskFound: "authorization" }, { extra: TWO_FILES }),
    () => ok(reviewed({ verdict: "fix", findings: [finding({ finding: "The name says nothing." })] }), { session: "ses_r" }),
    () => ok(reviewed({ verdict: "fix", findings: [finding({ area: "acceptance", finding: "The notes are missing." })] }), { session: "ses_a" }),
    // the fix pass: both findings are taken, the acceptance tester alone looks again – and in this call the integration moves
    (request) => {
      commit(request.cwd, "src/helper.ts", "export const helper = () => 2;\n", "ST-001: fix the findings");
      return ok(implemented({ criteria: CRITERIA, resolved: [{ id: "CR-1", action: "fixed", note: "renamed to the domain term" }, { id: "AT-1", action: "fixed", note: "notes written" }] }), { session: "ses_b" });
    },
    () => {
      integrationMoves(p);
      return ok(reviewed({ previous: [{ id: "AT-1", state: "fixed" }] }), { session: "ses_a2" });
    },
    resolves(),
    () => ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] }), { session: "ses_r2" }),
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.deepEqual(steps(r), ["implement", "code-reviewer", "acceptance-tester", "implement", "acceptance-tester", "implement", "code-reviewer"]);
  const prompt = r.adapter.calls[6].prompt;
  assert.match(prompt, /\*\*CR-1\*\*/, "the re-review names the earlier finding");
  assert.match(prompt, /The builder says: fixed – renamed to the domain term/);
  assert.doesNotMatch(prompt, /nothing \(not reported\)/);
});
