import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { commit, failure, finding, implemented, ok, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: a run that stops in the middle of a re-review – the stopped step is no review, the round stays the same
// --------------------------------------------------------------------------
const one = () => project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]], limits: { maxFixRounds: 1 } });

const wantsAFix = () => ok(reviewed({ verdict: "fix", findings: [finding({ severity: "blocker", mergeBlocker: "security" })] }), { session: "ses_r" });
const fixes = (request) => {
  commit(request.cwd, "src/helper.ts", "export const helper = () => 2;\n", "ST-001: fix CR-1");
  return ok(implemented({
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
      { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
    ],
    resolved: [{ id: "CR-1", action: "fixed", note: "the helper returns two now" }],
  }), { session: "ses_b" });
};
const passes = () => ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] }), { session: "ses_r" });

/** Resumes a run that stopped during the re-review: only the reviewer is asked, and it is round 2. */
async function finishesInRound2(p, r) {
  assert.equal(r.result.status, "stopped", JSON.stringify(r.result));
  assert.equal(r.state.stories["ST-001"].phase, "reviewing");
  const next = await again(p, r, { script: [passes] });
  const story = next.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story));
  assert.equal(story.fixRounds, 1);
  assert.deepEqual(next.adapter.calls.map((c) => c.agent), ["code-reviewer"], "the builder is not called again");
  assert.match(next.adapter.calls[0].prompt, /the helper returns two now/, "the stopped re-review is no review: what the builder said still stands");
  assert.deepEqual(story.reviews.map((x) => x.round), [1, 2]);
}

describe("resume in a re-review", { concurrency: true }, () => {
  test("`auth`", async () => {
    const p = one();
    const r = await launch(p, [builds(), wantsAFix, fixes, () => failure("auth", "log in first")]);
    assert.equal(r.result.stop.reason, "harness-unavailable");
    await finishesInRound2(p, r);
  });

  test("a second Ctrl+C", async () => {
    const p = one();
    const abort = new AbortController();
    const r = await launch(p, [builds(), wantsAFix, fixes, () => {
      abort.abort();
      return failure("crash", "killed");
    }], { signal: abort.signal });
    assert.equal(r.result.stop.reason, "interrupted");
    await finishesInRound2(p, r);
  });
});
