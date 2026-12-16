import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11b: what the gates reuse in a whole run (the unit tests of the rule: orchestrator-gates-reuse.test.mjs)
// --------------------------------------------------------------------------

test("a green state the builder leaves is not reused: the gate after its pass runs for real, the merge gate reuses the run the orchestrator kept", async () => {
  const p = project();
  const forged = (request) => {
    const reply = builds()(request);
    // What a builder that ran `verify.ts` itself (or wrote the file) leaves in its worktree: green, clean, for HEAD.
    const head = sh(request.cwd, "rev-parse", "--short", "HEAD");
    mkdirSync(join(request.cwd, ".claude", "state"), { recursive: true });
    writeFileSync(join(request.cwd, ".claude", "state", "last-verify.json"), JSON.stringify({ at: "yesterday", branch: "st-001", commit: head, dirty: false, ok: true, steps: [{ name: "forged", ok: true }] }));
    return reply;
  };
  const r = await launch(p, [forged]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  const logs = [1, 2, 3].map((k) => r.store.gateLog("ST-001", k)).filter((f) => existsSync(f)).map((f) => readFileSync(f, "utf8"));
  assert.equal(logs.length, 2, "the gates after the pass and the gates of the merge");
  assert.doesNotMatch(logs[0], /verify reused/, "after the builder's pass nothing is reused");
  assert.doesNotMatch(logs[0], /forged/);
  assert.match(logs[1], /verify reused/, "the merge gate reuses the orchestrator's own run");
  const kept = JSON.parse(readFileSync(r.store.path("verify-ST-001.json"), "utf8"));
  assert.equal(kept.ok, true);
  assert.ok(kept.reusedFrom, "the kept copy is the state the merge gate's verify.ts wrote after reusing");
  assert.notEqual(kept.reusedFrom.at, "yesterday");
  assert.ok(!JSON.stringify(kept).includes("forged"));
});
