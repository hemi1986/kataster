import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commit, implemented, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { CRITERIA, TWO_FILES, finishesMerge, integrationMoves, resolves } from "./fixtures/orchestrator/conflict.mjs";
import { builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: what the gates say after a conflict round
// --------------------------------------------------------------------------
const buildsThenMoves = (p) => (request) => {
  const result = builds({}, { extra: TWO_FILES })(request);
  integrationMoves(p);
  return result;
};

test("a builder that resolves everything and forgets the commit is sent back by the gate, then finishes it", async () => {
  const p = project();
  const r = await launch(p, [buildsThenMoves(p), resolves({ finish: false }), finishesMerge()]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", JSON.stringify(story.blocked));
  assert.equal(story.fixRounds, 2);
  assert.match(r.adapter.calls[2].prompt, /the merge is not finished/);
  assert.match(r.adapter.calls[2].prompt, /git commit --no-edit/);
  assert.equal(readFileSync(join(r.integration, "src/shared.ts"), "utf8"), "export const shared = 'both';\n");
});

test("a conflict marker that was committed makes the gate red after the conflict round", async () => {
  const p = project();
  const marked = resolves({ also: [["docs/notes.md", "<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n"]] });
  const r = await launch(p, [buildsThenMoves(p), marked, (request) => {
    commit(request.cwd, "docs/notes.md", "resolved\n", "ST-001: resolve the markers");
    return ok(implemented({ criteria: CRITERIA }), { session: "ses_b" });
  }]);
  const gates = r.state.stories["ST-001"].steps.filter((s) => s.step === "gates").map((s) => s.result);
  assert.ok(gates.some((g) => /red: committed/.test(g)), gates.join(" | "));
  assert.match(r.adapter.calls[2].prompt, /1 file still holds conflict markers/);
});

test("a story of the fast lane has no reviewer after the conflict round either", async () => {
  const p = project();
  const r = await launch(p, [buildsThenMoves(p), resolves()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.deepEqual(r.adapter.calls.map((c) => c.step), ["implement", "implement"]);
});
