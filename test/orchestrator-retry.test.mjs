import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { failure, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { worktreeHarness } from "./fixtures/orchestrator/killed-driver.mjs";
import { launch, project } from "./fixtures/orchestrator/project.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: `kataster staffellauf retry ST-NNN` – the blocks of a step or a setup, and what is refused
// --------------------------------------------------------------------------
const one = (opts = {}, story = {}) => project({ stories: [["ST-001", "extract-helper", story]], ...opts });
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

describe("retry", { concurrency: true }, () => {
  test("setup: the leftover of the failed setup goes and the story is set up again", async () => {
    const p = one();
    const script = join(p.scratch, "setup.sh");
    writeFileSync(script, `#!/bin/sh\ncase "$PWD" in */st-001) [ -e "${p.scratch}/fixed" ] || exit 1 ;; esac\n`);
    chmodSync(script, 0o755);
    p.config.worktree.setup = [script];
    await retried(p, [], "setup", { before: () => writeFileSync(join(p.scratch, "fixed"), "") });
  });

  test("step-failed: the step is tried again in a new session", async () => {
    await retried(one(), [() => failure("crash", "a"), () => failure("crash", "b")], "step-failed");
  });

  test("invalid-output: the same", async () => {
    await retried(one(), [() => ok(undefined), () => ok(undefined)], "invalid-output");
  });

  test("question and spec blocks are refused with what to do instead; nothing is changed", async () => {
    for (const [output, kind, instead] of [
      [implemented({ result: "blocked", questions: [question()] }), "question", /answer it and run `kataster staffellauf answers 2026-12-15`/],
      [implemented({ result: "spec-wrong", questions: [question()] }), "spec", /rework it with \/review-stories and start a new run/],
    ]) {
      const p = one();
      const r = await launch(p, [() => ok(output)]);
      assert.equal(r.state.stories["ST-001"].blocked.kind, kind);
      const next = await again(p, r, { story: "ST-001" });
      assert.equal(next.prepared.ok, false);
      assert.match(next.prepared.detail, instead);
      assert.equal(next.state.stories["ST-001"].phase, "blocked");
    }
  });

  test("another story of the run is half way: `resume` first", async () => {
    const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "second-thing", {}]] });
    const r = await launch(p, [() => failure("crash", "a"), () => failure("crash", "b"), () => failure("auth")]);
    assert.equal(r.state.stories["ST-002"].phase, "implementing", JSON.stringify(r.result));
    const next = await again(p, r, { story: "ST-001" });
    assert.equal(next.prepared.ok, false);
    assert.match(next.prepared.detail, /in the middle of ST-002 – `kataster staffellauf resume 2026-12-15` first/);
  });
});
