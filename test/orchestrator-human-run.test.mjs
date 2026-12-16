import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runLimits } from "../.claude/orchestrator/decide.ts";
import { rehearse } from "../.claude/orchestrator/rehearsal.ts";
import { probeRehearsal } from "../.claude/orchestrator/worktree.ts";
import { commit, implemented, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { launch, project } from "./fixtures/orchestrator/project.mjs";
import { add, commitAll } from "./fixtures/orchestrator/rehearsal.mjs";

// A real run over a fake harness that ends every story `done`: it builds the stories of the rehearsal and never one with
// the marker (I3). One file is as long as its tests, so this is not part of `orchestrator-human.test.mjs`.
const builder = (request) => {
  const id = request.story;
  commit(request.cwd, `src/${id.toLowerCase()}.ts`, "export {};\n", `${id}: build`);
  const name = readdirSync(join(request.cwd, "docs/stories")).find((f) => f.startsWith(`${id}-`));
  const path = `docs/stories/${name}`;
  commit(request.cwd, path, readFileSync(join(request.cwd, path), "utf8").replaceAll("- [ ]", "- [x]"), `${id}: tick the criteria`);
  return ok(implemented({
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: `src/${id.toLowerCase()}.ts` },
      { criterion: "The notes are updated", kind: "note", ref: "nothing to update" },
    ],
  }), { session: `ses_${id}` });
};

test("the real run builds exactly the stories of the rehearsal and never one with the marker; its dependant is left", async () => {
  const p = project({ stories: [] });
  add(p, "ST-001", "check-on-devices", { criteria: ["The helper is extracted", "The notes are updated", "(human) Check it on two devices"] });
  add(p, "ST-002", "needs-the-check", { dependsOn: ["ST-001"] });
  add(p, "ST-003", "free-step");
  add(p, "ST-004", "also-free");
  commitAll(p);

  const probed = probeRehearsal(p.dir);
  assert.ok(probed.ok, probed.detail);
  const expected = rehearse({ probe: probed.probe, only: null, limits: runLimits(p.config.limits, {}) });
  assert.deepEqual(expected.order.map((e) => e.id), ["ST-003", "ST-004"]);
  assert.deepEqual(expected.left, [
    { id: "ST-001", why: "needs a person: Check it on two devices" },
    { id: "ST-002", why: "waits for ST-001 (needs a person)" },
  ]);

  const r = await launch(p, expected.order.map(() => builder));
  assert.deepEqual(Object.keys(r.state.stories), ["ST-003", "ST-004"]);
  assert.deepEqual(r.adapter.calls.map((c) => c.story), ["ST-003", "ST-004"]);
  assert.ok(Object.values(r.state.stories).every((s) => s.phase === "done"));
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.equal(r.adapter.left, 0);
});
