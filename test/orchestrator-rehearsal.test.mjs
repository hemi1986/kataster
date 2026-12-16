import assert from "node:assert/strict";
import { test } from "node:test";
import { nextEntry, runLimits, stopReason } from "../.claude/orchestrator/decide.ts";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { rehearse, renderRehearsal } from "../.claude/orchestrator/rehearsal.ts";

// The rehearsal is pure: the probe is a plain object, so these tests need no project and no git.
const LIMITS = DEFAULT_ORCHESTRATOR_CONFIG.limits;
const entry = (id, over = {}) => ({
  id, title: `story ${id}`, type: "chore", status: "ready", lane: "fast", aggregate: null, feature: null, touches: [], openDeps: [], branch: id.toLowerCase(), human: [], ...over,
});
/** `status` lists every story of the checkout; the ready ones are the entries, anything else is named in `others`. */
const probe = (entries, others = {}, hotspots = {}) => ({
  entries,
  status: { ...Object.fromEntries(entries.map((e) => [e.id, "ready"])), ...others },
  hotspots: Object.fromEntries(entries.map((e) => [e.id, hotspots[e.id] ?? []])),
  details: Object.fromEntries(entries.map((e) => [e.id, { file: `docs/stories/${e.id}.md`, criteria: [`${e.id} does it`] }])),
});
const ids = (r) => r.order.map((e) => e.id);
const play = (p, { only = null, limits = LIMITS } = {}) => rehearse({ probe: p, only, limits });

// --------------------------------------------------------------------------
// The order
// --------------------------------------------------------------------------
test("a chain A → B → C is played through whole, although B and C wait today", () => {
  const p = probe([entry("ST-001"), entry("ST-002", { openDeps: ["ST-001"] }), entry("ST-003", { openDeps: ["ST-002"] })]);
  const r = play(p);
  assert.deepEqual(ids(r), ["ST-001", "ST-002", "ST-003"]);
  assert.deepEqual(r.stop, { reason: "nothing-left", detail: "no story is left that can start" });
  assert.deepEqual(r.left, []);
});

test("the entries come back as the probe printed them, with their own open dependencies", () => {
  const p = probe([entry("ST-001"), entry("ST-002", { openDeps: ["ST-001"] })]);
  assert.deepEqual(play(p).order[1].openDeps, ["ST-001"]);
});

test("a story that waits for a later one in the backlog comes after it", () => {
  const p = probe([entry("ST-001", { openDeps: ["ST-002"] }), entry("ST-002"), entry("ST-003")]);
  assert.deepEqual(ids(play(p)), ["ST-002", "ST-001", "ST-003"]);
});

test("a story that waits for two others needs both", () => {
  const p = probe([entry("ST-001", { openDeps: ["ST-002", "ST-003"] }), entry("ST-002"), entry("ST-003", { openDeps: ["ST-002"] })]);
  assert.deepEqual(ids(play(p)), ["ST-002", "ST-003", "ST-001"]);
});

test("--stories: only the named stories are played, and a dependency outside the selection is not built", () => {
  const p = probe([entry("ST-001"), entry("ST-002", { openDeps: ["ST-001"] }), entry("ST-003")]);
  const r = play(p, { only: ["ST-002", "ST-003"] });
  assert.deepEqual(ids(r), ["ST-003"]);
  assert.deepEqual(r.left, [{ id: "ST-002", why: "waits for ST-001 (not in --stories)" }]);
});

test("no ready story: nothing-left with an empty order", () => {
  const r = play(probe([], { "ST-001": "draft" }));
  assert.deepEqual(r.order, []);
  assert.equal(r.stop.reason, "nothing-left");
});

// --------------------------------------------------------------------------
// The real decisions
// --------------------------------------------------------------------------
test("max-stories ends the order where the real run would stop, with the real detail", () => {
  const p = probe([entry("ST-001"), entry("ST-002"), entry("ST-003")]);
  const r = play(p, { limits: runLimits(LIMITS, { maxStories: 2 }) });
  assert.deepEqual(ids(r), ["ST-001", "ST-002"]);
  assert.equal(r.stop.reason, "max-stories");
  assert.equal(r.stop.detail, "the run has started 2 stories (limit 2)");
  assert.deepEqual(r.left, [{ id: "ST-003", why: "after the stop" }]);
});

test("the foundation gate ends the order after the foundation task", () => {
  const p = probe([entry("ST-001", { type: "tech-task" }), entry("ST-002"), entry("ST-003", { type: "tech-task" })]);
  const r = play(p, { limits: { ...LIMITS, gateFoundation: true } });
  assert.deepEqual(ids(r), ["ST-001"]);
  assert.equal(r.stop.reason, "foundation-gate");
  assert.match(r.stop.detail, /ST-001 merged and ST-002 is no foundation task/);
  assert.deepEqual(r.left.map((l) => l.id), ["ST-002", "ST-003"]);
  assert.deepEqual(ids(play(p, { limits: { ...LIMITS, gateFoundation: false } })), ["ST-001", "ST-002", "ST-003"]);
});

test("the limits are the run's: a configured limit and an override of the command line", () => {
  assert.deepEqual(runLimits(LIMITS), LIMITS);
  assert.equal(runLimits(LIMITS, { maxStories: 3 }).maxStories, 3);
  assert.equal(runLimits(LIMITS, { budgetUsd: 5 }).budgetUsd, 5);
  assert.notEqual(runLimits(LIMITS, { maxStories: 3 }), LIMITS, "the configuration is not changed");
  assert.equal(LIMITS.maxStories, DEFAULT_ORCHESTRATOR_CONFIG.limits.maxStories);
});

test("a budget does not shorten the order – it cannot be predicted", () => {
  const p = probe([entry("ST-001"), entry("ST-002")]);
  const r = play(p, { limits: runLimits(LIMITS, { budgetUsd: 0.01 }) });
  assert.deepEqual(ids(r), ["ST-001", "ST-002"]);
});

test("nextEntry: the first story that is not taken, has no open dependency and is named in --stories", () => {
  const entries = [entry("ST-001", { openDeps: ["ST-009"] }), entry("ST-002"), entry("ST-003"), entry("ST-004")];
  assert.equal(nextEntry(entries, new Set(), null).id, "ST-002");
  assert.equal(nextEntry(entries, new Set(["ST-002"]), null).id, "ST-003");
  assert.equal(nextEntry(entries, new Set(), ["ST-004"]).id, "ST-004");
  assert.equal(nextEntry(entries, new Set(), ["ST-001"]), null);
  assert.equal(nextEntry([], new Set(), null), null);
});

test("stopReason takes the three parts of a run it reads, not a whole state", () => {
  const r = stopReason({ limits: LIMITS, stories: {}, consecutiveBlocked: 0 }, { integrationRed: null, harnessUnavailable: null, interrupted: false, usage: null, next: null });
  assert.equal(r.reason, "nothing-left");
});

// --------------------------------------------------------------------------
// What is left, and why
// --------------------------------------------------------------------------
test("left: an ID that does not exist, one that is not ready", () => {
  const p = probe([entry("ST-001")], { "ST-004": "draft", "ST-005": "in-progress" });
  const r = play(p, { only: ["ST-001", "ST-004", "ST-005", "ST-099"] });
  assert.deepEqual(r.left, [
    { id: "ST-004", why: "is draft, not ready" },
    { id: "ST-005", why: "is in-progress, not ready" },
    { id: "ST-099", why: "does not exist" },
  ]);
});

test("left: a ready story waits for a dependency that is not ready, does not exist, or is ready but not in --stories", () => {
  const p = probe(
    [entry("ST-001", { openDeps: ["ST-004"] }), entry("ST-002", { openDeps: ["ST-098"] }), entry("ST-003", { openDeps: ["ST-005"] }), entry("ST-005")],
    { "ST-004": "review" },
  );
  assert.deepEqual(play(p).left, [
    { id: "ST-001", why: "waits for ST-004 (review)" },
    { id: "ST-002", why: "waits for ST-098 (does not exist)" },
  ]);
  const named = play(p, { only: ["ST-003"] });
  assert.deepEqual(named.left, [{ id: "ST-003", why: "waits for ST-005 (not in --stories)" }]);
});

test("left: several open dependencies are joined with a comma, in the order the story names them", () => {
  const p = probe([entry("ST-001", { openDeps: ["ST-004", "ST-098", "ST-002"] }), entry("ST-002", { openDeps: ["ST-001"] })], { "ST-004": "draft" });
  assert.deepEqual(play(p).left, [
    { id: "ST-001", why: "waits for ST-004 (draft), ST-098 (does not exist), ST-002" },
    { id: "ST-002", why: "waits for ST-001" },
  ]);
});

test("left: a dependency the rehearsal has built is no reason to wait – the rest is `after the stop`", () => {
  const p = probe([entry("ST-001"), entry("ST-002", { openDeps: ["ST-001"] })]);
  const r = play(p, { limits: runLimits(LIMITS, { maxStories: 1 }) });
  assert.deepEqual(ids(r), ["ST-001"]);
  assert.deepEqual(r.left, [{ id: "ST-002", why: "after the stop" }]);
});

test("a cycle in depends_on ends the rehearsal: everything in it is left", () => {
  const p = probe([entry("ST-001", { openDeps: ["ST-002"] }), entry("ST-002", { openDeps: ["ST-003"] }), entry("ST-003", { openDeps: ["ST-001"] })]);
  const r = play(p);
  assert.deepEqual(r.order, []);
  assert.equal(r.stop.reason, "nothing-left");
  assert.deepEqual(r.left, [
    { id: "ST-001", why: "waits for ST-002" },
    { id: "ST-002", why: "waits for ST-003" },
    { id: "ST-003", why: "waits for ST-001" },
  ]);
});

test("a cycle beside a free story: the free one is built, the cycle is left", () => {
  const p = probe([entry("ST-001", { openDeps: ["ST-002"] }), entry("ST-002", { openDeps: ["ST-001"] }), entry("ST-003")]);
  const r = play(p);
  assert.deepEqual(ids(r), ["ST-003"]);
  assert.deepEqual(r.left.map((l) => l.id), ["ST-001", "ST-002"]);
});

// --------------------------------------------------------------------------
// Open questions
// --------------------------------------------------------------------------
test("hotspots: only those of the stories in the order, in the order of the stories", () => {
  const p = probe(
    [entry("ST-001"), entry("ST-002"), entry("ST-003", { openDeps: ["ST-009"] })],
    { "ST-009": "draft" },
    { "ST-001": [{ id: "HS-12", question: "Who may cancel a paid order?" }], "ST-002": [{ id: "HS-3", question: "Which rounding?" }], "ST-003": [{ id: "HS-7", question: "Never shown" }] },
  );
  assert.deepEqual(play(p).hotspots, [
    { story: "ST-001", id: "HS-12", question: "Who may cancel a paid order?" },
    { story: "ST-002", id: "HS-3", question: "Which rounding?" },
  ]);
  assert.deepEqual(play(p, { limits: runLimits(LIMITS, { maxStories: 1 }) }).hotspots.map((h) => h.story), ["ST-001"]);
});

// --------------------------------------------------------------------------
// The text
// --------------------------------------------------------------------------
const text = (p, o = {}) => {
  const { only = null, limits = LIMITS } = o;
  return renderRehearsal(rehearse({ probe: p, only, limits }), { probe: p, only, limits });
};

test("the text: order lines like the old dry run, without `waits for`, then the stop line", () => {
  const p = probe([entry("ST-001", { touches: ["src/a/**", "src/b.ts"] }), entry("ST-002", { type: "domain", lane: "full", openDeps: ["ST-001"] })]);
  assert.deepEqual(text(p), [
    "Order the stories would be built in, if each of them ends done:",
    "  1. ST-001  story ST-001  [chore, lane fast]  touches: src/a/**, src/b.ts",
    "  2. ST-002  story ST-002  [domain, lane full]  touches: (not stated)",
    "The run would end there: nothing-left – no story is left that can start",
  ]);
});

test("the text: the three optional sections appear with their entries and not otherwise", () => {
  const p = probe(
    [entry("ST-001"), entry("ST-002"), entry("ST-007", { openDeps: ["ST-005"] }), entry("ST-005")],
    {},
    { "ST-001": [{ id: "HS-12", question: "Who may cancel a paid order?" }] },
  );
  const lines = text(p, { only: ["ST-001", "ST-002", "ST-007"], limits: runLimits(LIMITS, { maxStories: 1 }) });
  assert.deepEqual(lines, [
    "Order the stories would be built in, if each of them ends done:",
    "  1. ST-001  story ST-001  [chore, lane fast]  touches: (not stated)",
    "The run would end there: max-stories – the run has started 1 story (limit 1)",
    "Not built by this run:",
    "  ST-002  after the stop",
    "  ST-007  waits for ST-005 (not in --stories)",
    "Open questions in the model – a builder may not decide them and could stop there:",
    "  ST-001  HS-12: Who may cancel a paid order?",
  ]);
  const plain = text(probe([entry("ST-001")]));
  assert.ok(!plain.some((l) => /Not built|Open questions/.test(l)));
});

test("the text: an empty order says `(no ready story)` without a ready story in the selection, `(none)` with one", () => {
  const none = text(probe([], { "ST-001": "draft" }));
  assert.equal(none[1], "  (no ready story)");
  const cycle = text(probe([entry("ST-001", { openDeps: ["ST-002"] }), entry("ST-002", { openDeps: ["ST-001"] })]));
  assert.equal(cycle[1], "  (none)");
  assert.ok(cycle.includes("  ST-001  waits for ST-002"));
  // The selection decides: a ready story that --stories does not name does not count.
  const named = text(probe([entry("ST-001")], { "ST-004": "draft" }), { only: ["ST-004"] });
  assert.equal(named[1], "  (no ready story)");
  assert.ok(named.includes("  ST-004  is draft, not ready"));
  const outside = text(probe([entry("ST-001", { openDeps: ["ST-009"] })], { "ST-009": "draft" }), { only: ["ST-001"] });
  assert.equal(outside[1], "  (none)");
  assert.ok(outside.includes("  ST-001  waits for ST-009 (draft)"));
});

test("the text: a budget is named as unpredictable", () => {
  const lines = text(probe([entry("ST-001")]), { limits: runLimits(LIMITS, { budgetUsd: 5 }) });
  assert.ok(lines.some((l) => /budget.*\$5.*cannot be predicted/.test(l)), lines.join("\n"));
  assert.ok(!text(probe([entry("ST-001")])).some((l) => /budget/.test(l)));
});
