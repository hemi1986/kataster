/**
 * The whole run over the real Claude adapter and a stand-in program, second part (see `orchestrator-claude-run.test.mjs`):
 * a bad answer and a session that is not found.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { implemented } from "./fixtures/orchestrator/fake-harness.mjs";
import { built, CRITERIA, flag, line, viaClaude } from "./fixtures/orchestrator/claude-run.mjs";
import { project } from "./fixtures/orchestrator/project.mjs";

test("an answer that does not fit the schema gets one retry in the same session with --resume", async () => {
  const p = project();
  const r = await viaClaude(p, [
    built({}, { result: line({ result: "ready" }) }),
    { result: line(implemented({ criteria: CRITERIA })) },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(r.calls.length, 2);
  const [first, retry] = r.calls;
  assert.equal(flag(retry.argv, "--resume"), flag(first.argv, "--session-id"));
  assert.equal(flag(retry.argv, "--agent"), "story-builder");
  assert.match(retry.stdin, /Your last message does not meet the requirements/);
  assert.equal(story.steps.filter((s) => s.step === "implement").length, 1, "one step with two attempts");
});

test("a session that is not found is replaced at once by a new one with the full prompt, and it is no attempt", async () => {
  const p = project({ check: true });
  const unknown = { subtype: "error_during_execution", is_error: true, structured_output: undefined, result: "", startup_failure_reason: "resume_target_not_found", errors: ["No conversation found with session ID: gone"], session_id: null, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, total_cost_usd: 0 };
  const r = await viaClaude(p, [
    built(),
    { result: unknown },
    { commits: [{ path: "ok.txt", content: "yes\n", message: "ST-001: add the file the check wants" }], result: line(implemented({ criteria: CRITERIA })) },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 1);
  assert.equal(r.calls.length, 3);
  const [build, lost, again] = r.calls;
  assert.equal(flag(lost.argv, "--resume"), flag(build.argv, "--session-id"), "the second round tries to go on");
  assert.match(lost.stdin, /ok\.txt is missing/);
  assert.doesNotMatch(lost.stdin, /## Context pack/);
  assert.equal(flag(again.argv, "--resume"), undefined, "no --resume for a session that is not there");
  assert.ok(flag(again.argv, "--session-id") && flag(again.argv, "--session-id") !== flag(build.argv, "--session-id"));
  assert.match(again.stdin, /## Context pack/, "the full prompt");
  assert.match(again.stdin, /ok\.txt is missing/, "and what the gate found");
  assert.equal(story.steps.filter((s) => s.step === "implement").length, 2, "two rounds, the lost session is no extra attempt");
  assert.equal(story.builderSession, flag(again.argv, "--session-id"));
  assert.ok(existsSync(join(r.integration, "ok.txt")));
});
