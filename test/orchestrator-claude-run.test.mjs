/**
 * The whole run over the real Claude adapter and a stand-in program (`fixtures/orchestrator/claude`). Only the flows that
 * show the adapter's part: the others of T08 and T09 run over the fake harness and say nothing more about it, so the
 * suite stays quick. This file: the fast lane to `done`, and a light story with a fix round and a re-review.
 * `orchestrator-claude-run-session.test.mjs`: a bad answer, and a session that is not found. What no test covers: a
 * rate limit with a wait, a budget stop, an abort in a run (the unit tests of the adapter have them) and everything that
 * needs a real model.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { finding, implemented, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { built, CRITERIA, flag, line, reply, sessionOf, viaClaude } from "./fixtures/orchestrator/claude-run.mjs";
import { BRANCH, project, subjects } from "./fixtures/orchestrator/project.mjs";

test("a story of the fast lane goes from ready to done over the Claude adapter", async () => {
  const p = project();
  const r = await viaClaude(p, [built()], { only: ["ST-001"] });
  assert.equal(r.result.status, "finished");
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.deepEqual(story.steps.map((s) => s.step).filter((s) => s !== "gates"), ["implement", "merge"]);
  assert.deepEqual(subjects(p.dir, BRANCH), ["ST-001: done", "Merge ST-001: extract helper", "ST-001: tick the criteria", "ST-001: extract the helper", "ST-001: start", "base"]);
  assert.ok(existsSync(join(r.integration, "src/helper.ts")));

  assert.equal(r.calls.length, 1);
  const [call] = r.calls;
  assert.equal(flag(call.argv, "--agent"), "story-builder");
  assert.equal(call.cwd, join(p.worktrees, "st-001"));
  assert.deepEqual(JSON.parse(flag(call.argv, "--json-schema")).type, "object");
  assert.equal(call.env.KATASTER_STORY, "ST-001");
  assert.equal(call.env.KATASTER_RUN, "2026-12-15");
  assert.match(call.stdin, /ST-001/);
  assert.doesNotMatch(call.stdin, /The JSON must match this schema exactly/, "the harness carries the schema; the prompt names the fields only");
  const implement = story.steps.find((s) => s.step === "implement");
  assert.equal(implement.harness, "claude");
  assert.equal(implement.session, sessionOf(call), "the session of the builder is the one the adapter named");
  assert.deepEqual(implement.usage, { input: 100, output: 20, cacheRead: 300, cacheWrite: 10, costUsd: 0.25 });
  assert.equal(r.state.stories["ST-001"].builderSession, sessionOf(call));
});

test("a light story with a merge blocker: the fix round goes on in the builder's session, the re-review is a new session, a continued session costs only its own call", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const blocker = finding({ severity: "blocker", mergeBlocker: "security", file: "src/helper.ts", line: 1, finding: "The helper trusts its input." });
  const r = await viaClaude(p, [
    built(),
    reply(reviewed({ summary: "Fine, apart from one thing.", findings: [blocker] })),
    {
      commits: [{ path: "src/helper.ts", content: "export const helper = (x: number) => (Number.isFinite(x) ? x : 0);\n", message: "ST-001: validate the input" }],
      // The builder's session has cost 0.5 by now: the total is cumulative, the cost of this call is 0.25.
      result: line(implemented({ resolved: [{ id: "CR-1", action: "fixed", note: "rejects what is not a number" }], criteria: CRITERIA }), { total: 0.5 }),
    },
    reply(reviewed({ summary: "Fixed.", previous: [{ id: "CR-1", state: "fixed" }] })),
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 1);
  assert.deepEqual(r.calls.map((c) => flag(c.argv, "--agent")), ["story-builder", "code-reviewer", "story-builder", "code-reviewer"]);

  const [build, review, fix, rereview] = r.calls;
  assert.ok(flag(build.argv, "--session-id") && flag(review.argv, "--session-id"), "a build and a review start a session each");
  assert.equal(flag(fix.argv, "--resume"), flag(build.argv, "--session-id"), "the fix round goes on in the builder's session");
  assert.match(fix.stdin, /Fix story ST-001/);
  assert.doesNotMatch(fix.stdin, /## Context pack/, "the short prompt of a continued session");
  assert.equal(flag(rereview.argv, "--resume"), undefined, "a re-review does not continue the reviewer's session");
  const second = flag(rereview.argv, "--session-id");
  assert.ok(second && second !== flag(review.argv, "--session-id"));
  assert.match(rereview.stdin, /Re-review story ST-001/);
  assert.match(rereview.stdin, /The builder says: fixed – rejects what is not a number/);

  const cost = story.steps.reduce((sum, s) => sum + (s.usage?.costUsd ?? 0), 0);
  assert.equal(cost, 1, "four calls of 0.25: the cumulative total of the resumed session is not counted again");
  assert.equal(story.steps.filter((s) => s.step === "implement").map((s) => s.usage.costUsd).join(), "0.25,0.25");
});
