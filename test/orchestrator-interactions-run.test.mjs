// T09b: a run with several stories and the fake harness – what one builder reports reaches the next story and its reviewer.
// (Split from `orchestrator-interactions.test.mjs` and `orchestrator-interactions-state.test.mjs` so that no file takes long.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../.claude/orchestrator/store.ts";
import { commit, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { RUN, launch, project } from "./fixtures/orchestrator/project.mjs";

const x = (story, effect) => ({ story, effect });
const FOUND = "## Found by other stories of the feature";

// --------------------------------------------------------------------------
// A run with two stories and the fake harness
// --------------------------------------------------------------------------
const feature = "checkout";
const builder = (id, slug, over = {}) => (request) => {
  commit(request.cwd, `src/${slug}.ts`, "export {};\n", `${id}: ${slug}`);
  const file = join(request.cwd, `docs/stories/${id}-${slug}.md`);
  commit(request.cwd, `docs/stories/${id}-${slug}.md`, readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), `${id}: tick the criteria`);
  return ok(implemented({
    criteria: [{ criterion: "The helper is extracted", kind: "file", ref: `src/${slug}.ts` }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }],
    ...over,
  }), { session: `ses_${id}` });
};

test("story B of the feature sees what A reported in the same run; a story of no or another feature does not – and it survives in the state", async () => {
  const p = project({
    stories: [
      ["ST-001", "place-order", { feature }],
      ["ST-002", "pay-order", { feature }],
      ["ST-003", "ship-order", { feature: "shipping" }],
      ["ST-004", "tidy-up", {}],
    ],
  });
  const seen = {};
  const watch = (id, slug, over) => (request) => {
    seen[id] = request.prompt;
    return builder(id, slug, over)(request);
  };
  const r = await launch(p, [
    watch("ST-001", "place-order", { interactions: [x("ST-002", "pay-order must reject an order that is not placed\nyet")] }),
    watch("ST-002", "pay-order", {}),
    watch("ST-003", "ship-order", {}),
    watch("ST-004", "tidy-up", {}),
  ]);
  assert.equal(r.state.stories["ST-004"].phase, "done");
  assert.ok(!seen["ST-001"].includes(FOUND), "the first story has nothing to read");
  assert.ok(seen["ST-002"].includes(FOUND));
  assert.ok(seen["ST-002"].includes("- ST-001 about ST-002: pay-order must reject an order that is not placed yet\n"), "one line, as reported");
  assert.ok(!seen["ST-003"].includes(FOUND), "another feature");
  assert.ok(!seen["ST-004"].includes(FOUND), "no feature");
  assert.deepEqual(r.state.stories["ST-001"].interactions, [x("ST-002", "pay-order must reject an order that is not placed\nyet")], "the state keeps the text as written");
  assert.deepEqual([r.state.stories["ST-001"].feature, r.state.stories["ST-003"].feature, r.state.stories["ST-004"].feature], [feature, "shipping", null]);
  // After `resume` the entries are read from the file the same way.
  assert.deepEqual(openStore(p.dir, RUN).read().stories["ST-001"].interactions, r.state.stories["ST-001"].interactions);
});

test("a blocked story's interactions are shown to the next story of its feature", async () => {
  const p = project({ stories: [["ST-001", "place-order", { feature }], ["ST-002", "pay-order", { feature }]] });
  let prompt = "";
  const r = await launch(p, [
    () => ok(implemented({ result: "blocked", summary: "needs a ruling", questions: [question()], interactions: [x("ST-002", "payment needs the same rounding")] }), { session: "ses_a" }),
    (request) => {
      prompt = request.prompt;
      return builder("ST-002", "pay-order")(request);
    },
  ]);
  assert.equal(r.state.stories["ST-001"].phase, "blocked");
  assert.deepEqual(r.state.stories["ST-001"].interactions, [x("ST-002", "payment needs the same rounding")], "the blocked story keeps them");
  assert.ok(prompt.includes("- ST-001 about ST-002: payment needs the same rounding\n"));
  assert.equal(r.state.stories["ST-002"].phase, "done");
});

test("a reviewer of a later story reads them as well", async () => {
  const p = project({ stories: [["ST-001", "place-order", { feature }], ["ST-002", "pay-order", { feature, risk: "medium" }]] });
  let review = "";
  const r = await launch(p, [
    builder("ST-001", "place-order", { interactions: [x("ST-002", "payment waits for the order")] }),
    builder("ST-002", "pay-order"),
    (request) => {
      review = request.prompt;
      return ok(reviewed());
    },
  ]);
  assert.equal(r.state.stories["ST-002"].phase, "done");
  assert.ok(review.includes(FOUND) && review.includes("- ST-001 about ST-002: payment waits for the order\n"));
});
