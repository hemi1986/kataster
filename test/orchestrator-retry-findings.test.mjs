import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { commit, failure, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { worktreeHarness } from "./fixtures/orchestrator/killed-driver.mjs";
import { CRITERIA } from "./fixtures/orchestrator/conflict.mjs";
import { builds, launch, project } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: `kataster staffellauf retry ST-NNN` – what the builder still owes is asked for again
// --------------------------------------------------------------------------
const one = (opts = {}, story = {}) => project({ stories: [["ST-001", "extract-helper", story]], ...opts });
const reviewedStory = () => one({}, { risk: "medium" });
/** A builder that changes nothing and says so. */
const ready = (over = {}) => () => ok(implemented({ criteria: CRITERIA, ...over }));
const nothing = ready();
const fixed = [{ id: "CR-1", action: "fixed", note: "" }];

/** Runs to the block, retries with `script` (or the harness that does what is missing) and expects the story done. */
async function retried(p, blocked, kind, options = {}) {
  const r = await launch(p, blocked);
  assert.equal(r.state.stories["ST-001"].blocked?.kind, kind, JSON.stringify(r.state.stories["ST-001"]));
  options.before?.();
  const next = await again(p, r, { story: "ST-001", adapter: worktreeHarness(), ...options });
  assert.ok(next.prepared.ok, next.prepared.detail);
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.state.stories["ST-001"]));
  assert.equal(next.result.status, "finished");
  assert.equal(next.state.consecutiveBlocked, 0);
  return next;
}

describe("retry after a review or the round limit", { concurrency: true }, () => {
  test("a builder that failed on findings gets the findings again – they are not merged unfixed", async () => {
    const p = reviewedStory();
    const fixes = (request) => {
      commit(request.cwd, "src/helper.ts", "export const helper = () => 2;\n", "ST-001: fix CR-1");
      return ready({ resolved: fixed })();
    };
    const next = await retried(p, [builds(), () => ok(reviewed({ verdict: "fix", findings: [finding()] })), () => failure("crash", "a"), () => failure("crash", "b")], "step-failed", { adapter: undefined, script: [fixes] });
    assert.match(next.adapter.calls[0].prompt, /## Findings to fix[\s\S]*CR-1/);
    assert.equal(next.adapter.calls[0].session, null);
  });

  test("fix-rounds: the red checks go to the builder again, the question of the block is closed", async () => {
    const p = one({ check: true });
    const fixes = (request) => {
      commit(request.cwd, "ok.txt", "ok\n", "ST-001: make the check pass");
      return ready()();
    };
    const next = await retried(p, [builds(), nothing, nothing, nothing], "fix-rounds", { adapter: undefined, script: [fixes] });
    assert.match(next.adapter.calls[0].prompt, /ok\.txt is missing/);
    const [asked] = next.store.readQuestions().questions;
    assert.deepEqual([asked.source, asked.answer, asked.appliedAt !== null], ["orchestrator", "kataster staffellauf retry", true]);
  });

  test("still-open: the finding goes to the builder again and the reviewer looks at it again", async () => {
    const p = reviewedStory();
    const blocker = finding({ severity: "blocker", mergeBlocker: "security" });
    const next = await retried(p, [
      builds(), () => ok(reviewed({ verdict: "fix", findings: [blocker] })), ready({ resolved: fixed }),
      () => ok(reviewed({ verdict: "fix", previous: [{ id: "CR-1", state: "still-open" }] })),
    ], "still-open");
    assert.equal(next.state.stories["ST-001"].reviews.length, 3);
  });

  test("review-block: the story goes back to the builder and through the review", async () => {
    await retried(reviewedStory(), [builds(), () => ok(reviewed({ verdict: "block", summary: "Not like this.", questions: [question({ kind: "technical" })] }))], "review-block", {
      adapter: undefined, script: [nothing, () => ok(reviewed({ summary: "Fine." }))],
    });
  });
});
