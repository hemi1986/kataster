import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runLimits } from "../.claude/orchestrator/decide.ts";
import { rehearse } from "../.claude/orchestrator/rehearsal.ts";
import { probeRehearsal } from "../.claude/orchestrator/worktree.ts";
import { commit, implemented, ok } from "./fixtures/orchestrator/fake-harness.mjs";
import { launch, project, write } from "./fixtures/orchestrator/project.mjs";
import { add, commitAll, story } from "./fixtures/orchestrator/rehearsal.mjs";

// --------------------------------------------------------------------------
// Rehearsal and run
// --------------------------------------------------------------------------
/** A builder for any story of these tests: one file, the boxes ticked. */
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

for (const [name, overrides, expected] of [
  ["without a limit", {}, { stop: "nothing-left", stories: ["ST-003", "ST-001", "ST-002", "ST-005"] }],
  ["with --max-stories 2", { maxStories: 2 }, { stop: "max-stories", stories: ["ST-003", "ST-001"] }],
]) {
  test(`the real run builds exactly the stories of the rehearsal, in its order, and ends with its reason – ${name}`, async () => {
    // ST-001 waits for ST-003, ST-005 for ST-001, and ST-004 for a draft that is never built.
    const p = project({ stories: [] });
    add(p, "ST-001", "needs-three", { dependsOn: ["ST-003"] });
    add(p, "ST-002", "free-story");
    add(p, "ST-003", "first-story");
    add(p, "ST-005", "chain-end", { dependsOn: ["ST-001"] });
    write(p.dir, "docs/stories/ST-009-not-yet.md", story("ST-009", "not-yet").replace("status: ready", "status: draft"));
    add(p, "ST-004", "waits-for-draft", { dependsOn: ["ST-009"] });
    commitAll(p);

    const probed = probeRehearsal(p.dir);
    assert.ok(probed.ok, probed.detail);
    const expectedOrder = rehearse({ probe: probed.probe, only: null, limits: runLimits(p.config.limits, overrides) });
    assert.deepEqual(expectedOrder.order.map((e) => e.id), expected.stories, "the order the probe and the rehearsal agree on");
    assert.ok(expectedOrder.left.some((l) => l.id === "ST-004"));

    const r = await launch(p, expectedOrder.order.map(() => builder), { overrides });
    assert.deepEqual(Object.keys(r.state.stories), expectedOrder.order.map((e) => e.id));
    assert.deepEqual(r.adapter.calls.map((c) => c.story), expectedOrder.order.map((e) => e.id));
    assert.ok(Object.values(r.state.stories).every((s) => s.phase === "done"));
    assert.equal(r.result.stop.reason, expectedOrder.stop.reason);
    assert.equal(r.result.stop.detail, expectedOrder.stop.detail);
    assert.equal(r.result.stop.reason, expected.stop);
    assert.equal(r.adapter.left, 0, "no builder call was left over");
  });
}
