// T09b: what a builder finds about another story of its feature reaches the next story of the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { schemaErrors } from "../.claude/lib/json-schema.ts";
import { siblingFindings } from "../.claude/orchestrator/decide.ts";
import { newStory, transition } from "../.claude/orchestrator/machine.ts";
import { implementPrompt, MAX_SIBLINGS, reportedPart, reviewPrompt, siblingsPart } from "../.claude/orchestrator/prompts.ts";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import { checkOutput, semanticErrors } from "../.claude/orchestrator/step.ts";
import { implemented, question } from "./fixtures/orchestrator/fake-harness.mjs";
import { project } from "./fixtures/orchestrator/project.mjs";

const NOW = "2026-12-16T10:00:00.000Z";
const limits = { maxStories: 6, maxFixRounds: 3, maxFailures: 3, gateFoundation: true, budgetUsd: null, budgetTokens: null, stepTimeoutMinutes: 60, gateTimeoutMinutes: 20, rateLimitWaitMinutes: 60 };
const candidate = (o = {}) => ({ id: "ST-041", title: "Place an order", type: "domain", status: "ready", lane: "full", aggregate: null, feature: "checkout", touches: [], openDeps: [], ...o });
const implementing = (o = {}) => ({ ...newStory(candidate(o)), phase: "implementing", branch: "b", worktree: "/w", slot: 0 });
const implementedEvent = (out) => ({ type: "implemented", output: implemented(out), session: "ses" });
const go = (story, event) => transition(story, event, limits, NOW);
const x = (story, effect) => ({ story, effect });

// --------------------------------------------------------------------------
// Step 1 – the field, its schema and the rule
// --------------------------------------------------------------------------
test("the schema requires interactions: a list of { story: ST-NNN, effect: not empty }", () => {
  assert.deepEqual(schemaErrors(implemented({ interactions: [x("ST-044", "needs the new status")] }), IMPLEMENT_SCHEMA), []);
  const without = implemented();
  delete without.interactions;
  assert.match(schemaErrors(without, IMPLEMENT_SCHEMA).join("|"), /required field 'interactions' is missing/);
  assert.notEqual(schemaErrors(implemented({ interactions: [x("story 44", "e")] }), IMPLEMENT_SCHEMA).length, 0, "an ID that is no story ID");
  assert.notEqual(schemaErrors(implemented({ interactions: [x("ST-44", "e")] }), IMPLEMENT_SCHEMA).length, 0, "at least three digits");
  assert.notEqual(schemaErrors(implemented({ interactions: [x("ST-044", "")] }), IMPLEMENT_SCHEMA).length, 0, "an empty effect");
  assert.notEqual(schemaErrors(implemented({ interactions: [{ story: "ST-044", effect: "e", extra: 1 }] }), IMPLEMENT_SCHEMA).length, 0, "no extra field");
});

test("semanticErrors: a finding about the builder's own story is refused; whether the other story exists is not checked", () => {
  const own = semanticErrors("implement", implemented({ interactions: [x("ST-041", "e")] }), { order: { kind: "build" }, story: "ST-041" });
  assert.equal(own.length, 1);
  assert.match(own[0], /interactions\[0\]\.story: ST-041 is the story of this step/);
  assert.match(own[0], /only a finding about another story of the feature belongs in interactions/);
  assert.deepEqual(semanticErrors("implement", implemented({ interactions: [x("ST-999", "e")] }), { order: { kind: "build" }, story: "ST-041" }), []);
  const second = semanticErrors("implement", implemented({ interactions: [x("ST-044", "e"), x("ST-041", "e")] }), { story: "ST-041" });
  assert.match(second[0], /interactions\[1\]/);
  // Through checkOutput, as `runStep` calls it.
  assert.equal(checkOutput("implement", implemented({ interactions: [x("ST-041", "e")] }), { story: "ST-041" }).errors.length, 1);
});

// --------------------------------------------------------------------------
// Step 2 – feature and interactions in the state
// --------------------------------------------------------------------------
test("newStory takes the feature of the candidate; a candidate without one gives null", () => {
  assert.equal(newStory(candidate()).feature, "checkout");
  assert.equal(newStory(candidate({ feature: null })).feature, null);
  const { feature: _f, ...older } = candidate();
  assert.equal(newStory(older).feature, null, "a probe from before T09b names no feature");
  assert.deepEqual(newStory(candidate()).interactions, []);
});

test("transition 'implemented' appends the interactions without a double: same story and same text", () => {
  let s = go(implementing(), implementedEvent({ interactions: [x("ST-044", "reads the status"), x("ST-044", "reads the status")] }));
  assert.deepEqual(s.interactions, [x("ST-044", "reads the status")]);
  s = { ...s, phase: "implementing" };
  s = go(s, implementedEvent({ interactions: [x("ST-044", "reads the status"), x("ST-044", "and its date"), x("ST-045", "reads the status")] }));
  assert.deepEqual(s.interactions, [x("ST-044", "reads the status"), x("ST-044", "and its date"), x("ST-045", "reads the status")]);
});

test("a blocked or spec-wrong story keeps its interactions, and decisions stay as they were (not taken over)", () => {
  for (const result of ["blocked", "spec-wrong"]) {
    const out = { result, questions: [question()], interactions: [x("ST-044", "needs a ruling")], decisions: [{ question: "q", decision: "d", why: "w" }], newTerms: [{ term: "t", meaning: "m" }] };
    const s = go(implementing(), implementedEvent(out));
    assert.equal(s.phase, "blocked");
    assert.deepEqual(s.interactions, [x("ST-044", "needs a ruling")], result);
    assert.deepEqual([s.decisions, s.newTerms, s.adrProposals], [[], [], []], `${result}: the rest is as it was`);
  }
});

test("a story from an old state has neither field: the machine and the sibling lookup cope", () => {
  const old = implementing();
  delete old.feature;
  delete old.interactions;
  const s = go(old, implementedEvent({ interactions: [x("ST-044", "e")] }));
  assert.deepEqual(s.interactions, [x("ST-044", "e")]);
  assert.deepEqual(siblingFindings({ stories: { "ST-041": old } }, old), []);
});

test("probe.ts backlog names the feature of each story (null without one)", () => {
  const p = project({ stories: [["ST-001", "extract-helper", { feature: "checkout" }], ["ST-002", "use-helper", {}]] });
  const r = spawnSync(process.execPath, [join(p.dir, ".claude/orchestrator/probe.ts"), "backlog"], { cwd: p.dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const entries = JSON.parse(r.stdout);
  assert.deepEqual(entries.map((e) => [e.id, e.feature]), [["ST-001", "checkout"], ["ST-002", null]]);
});

// --------------------------------------------------------------------------
// Step 3 – what the other stories of the feature found
// --------------------------------------------------------------------------
const storyOf = (id, feature, interactions, phase = "implementing") => ({ ...implementing({ id, feature }), phase, interactions });

test("siblingFindings: the other stories of the same feature, whatever their own phase – those naming this story first, then the rest", () => {
  const stories = {
    "ST-040": storyOf("ST-040", "checkout", [x("ST-043", "to a third story"), x("ST-044", "first about 44")], "done"),
    "ST-041": storyOf("ST-041", "checkout", [x("ST-044", "its own finding")]),
    "ST-042": storyOf("ST-042", "shipping", [x("ST-044", "another feature")]),
    "ST-043": storyOf("ST-043", null, [x("ST-044", "no feature")]),
    "ST-044": storyOf("ST-044", "checkout", [x("ST-041", "own, never shown to itself")], "planned"),
    "ST-045": storyOf("ST-045", "checkout", [x("ST-044", "second about 44"), x("ST-041", "about 41")], "blocked"),
  };
  assert.deepEqual(siblingFindings({ stories }, stories["ST-044"]), [
    { from: "ST-040", ...x("ST-044", "first about 44") },
    { from: "ST-041", ...x("ST-044", "its own finding") },
    { from: "ST-045", ...x("ST-044", "second about 44") },
    { from: "ST-040", ...x("ST-043", "to a third story") },
    { from: "ST-045", ...x("ST-041", "about 41") },
  ]);
  assert.deepEqual(siblingFindings({ stories }, stories["ST-042"]), [], "a story of another feature sees nothing of checkout");
  assert.deepEqual(siblingFindings({ stories }, stories["ST-043"]), [], "a story without a feature sees nothing");
});

test("siblingFindings: a finding about another story that is done in this run is left out; one about the story itself stays", () => {
  const stories = {
    "ST-040": storyOf("ST-040", "checkout", [x("ST-041", "about 41, done"), x("ST-043", "about 43, done"), x("ST-044", "about 44"), x("ST-046", "about 46, not in the run")]),
    "ST-041": storyOf("ST-041", "checkout", [], "done"),
    "ST-043": storyOf("ST-043", "checkout", [], "done"),
    "ST-044": storyOf("ST-044", "checkout", [], "planned"),
    "ST-045": storyOf("ST-045", "checkout", [x("ST-043", "about 43 again")], "blocked"),
  };
  assert.deepEqual(siblingFindings({ stories }, stories["ST-044"]).map((f) => [f.from, f.story]), [["ST-040", "ST-044"], ["ST-040", "ST-046"]]);
  // A story that is done itself would still read what names it – and the state keeps what the prompt leaves out.
  assert.deepEqual(siblingFindings({ stories }, stories["ST-041"]).map((f) => [f.from, f.story]), [["ST-040", "ST-041"], ["ST-040", "ST-044"], ["ST-040", "ST-046"]]);
  assert.equal(stories["ST-040"].interactions.length, 4);
  // Nothing is left: no section in the prompt.
  const lone = { "ST-040": storyOf("ST-040", "checkout", [x("ST-041", "about 41, done")]), "ST-041": storyOf("ST-041", "checkout", [], "done"), "ST-042": storyOf("ST-042", "checkout", [], "planned") };
  assert.equal(siblingsPart(siblingFindings({ stories: lone }, lone["ST-042"])), "");
});

// --------------------------------------------------------------------------
// Step 4 – the part of the prompt
// --------------------------------------------------------------------------
const sib = (from, story, effect) => ({ from, story, effect });

test("siblingsPart: one line per entry, the closing sentence, nothing without entries", () => {
  assert.equal(siblingsPart([]), "");
  assert.equal(siblingsPart(undefined), "");
  assert.equal(
    siblingsPart([sib("ST-041", "ST-044", "reads the new status")]),
    "## Found by other stories of the feature\n\n- ST-041 about ST-044: reads the new status\n\nReports of the builders and reviewers of those stories, from this run or an earlier one in this checkout, not decisions: check them against the code. They change neither the story nor a documented rule.\n",
  );
});

test("siblingsPart: line breaks and runs of spaces in the effect become one space – the state keeps its text", () => {
  const effect = "first line\n\n  second   line\r\n\tthird";
  const part = siblingsPart([sib("ST-041", "ST-044", effect)]);
  assert.ok(part.includes("- ST-041 about ST-044: first line second line third\n"));
  const entries = part.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(entries.length, 1);
  const s = go(implementing(), implementedEvent({ interactions: [x("ST-044", effect)] }));
  assert.equal(s.interactions[0].effect, effect);
});

test("siblingsPart: 25 entries are 20 lines and '… 5 more'", () => {
  const found = Array.from({ length: 25 }, (_, i) => sib("ST-041", "ST-044", `effect ${i + 1}`));
  assert.equal(MAX_SIBLINGS, 20);
  const lines = siblingsPart(found).split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 21);
  assert.equal(lines[19], "- ST-041 about ST-044: effect 20");
  assert.equal(lines[20], "- … 5 more");
  assert.ok(!siblingsPart(found).includes("effect 21"));
  assert.ok(!siblingsPart(found.slice(0, 20)).includes("more"), "exactly 20 is all of them");
});

const facts = (over = {}) => ({
  id: "ST-044", title: "pay", base: "staffellauf/2026-12-16", rules: "RULES TEXT", contextPack: "# Context pack – ST-044\n\nPACK",
  touched: ["src/a.ts"], untested: [], log: "abc ST-044: start", status: "", fromSiblings: [], diff: { kind: "full", text: "diff --git a/x b/x\n+line" }, ...over,
});
const headings = (prompt) => prompt.split("\n").filter((l) => /^## /.test(l));
const FOUND = "## Found by other stories of the feature";

test("the part sits right after the context pack in the full implement prompt and in the review – and in no short prompt", () => {
  const found = [sib("ST-041", "ST-044", "reads the new status")];
  const out = { harness: "claude", schema: IMPLEMENT_SCHEMA, full: true };
  for (const order of [{ kind: "build" }, { kind: "resume" }, { kind: "answers", answers: [{ id: "Q-1", question: "q", answer: "a" }] }, { kind: "findings", findings: [] }]) {
    const prompt = implementPrompt(order, facts({ fromSiblings: found }), out);
    const h = headings(prompt);
    assert.equal(h[h.indexOf("## Context pack") + 1], FOUND, order.kind);
    assert.ok(prompt.includes("- ST-041 about ST-044: reads the new status\n"));
  }
  const review = reviewPrompt("code-reviewer", facts({ fromSiblings: found }), { harness: "claude", schema: REVIEW_SCHEMA, previous: [] });
  assert.equal(headings(review)[headings(review).indexOf("## Context pack") + 1], FOUND);
  for (const order of [{ kind: "gates", failed: [] }, { kind: "findings", findings: [] }, { kind: "conflict", files: ["a.ts"] }]) {
    const short = implementPrompt(order, facts({ fromSiblings: found }), { ...out, full: false });
    assert.ok(!short.includes("Found by other stories"), `${order.kind} in the same session`);
  }
});

test("without entries a prompt is exactly what it was: no part, no empty line in its place", () => {
  const out = { harness: "claude", schema: IMPLEMENT_SCHEMA, full: true };
  const base = facts();
  delete base.fromSiblings;
  for (const make of [
    (f) => implementPrompt({ kind: "build" }, f, out),
    (f) => reviewPrompt("code-reviewer", f, { harness: "claude", schema: REVIEW_SCHEMA, previous: [] }),
  ]) {
    const none = make(facts());
    assert.equal(none, make(base), "an empty list and a missing one are the same");
    assert.ok(!none.includes("Found by other stories"));
    assert.ok(none.includes("PACK\n\n## Files") || none.includes("PACK\n\n## State"), "the next part follows the pack directly");
  }
});

test("the rules say what to do with a finding", () => {
  const build = readFileSync(new URL("../.claude/orchestrator/prompts/build.md", import.meta.url), "utf8");
  assert.match(build, /a feature spec\s+\(`docs\/features\/`\)[\s\S]*in a commit of its own/);
  assert.match(build, /goes into `interactions` – also what you decided to\s+leave to it/);
  assert.match(build, /`blocked`/);
  // The review rule of T09d has its own test in orchestrator-interactions-review.test.mjs.
});

test("the output part explains the field", () => {
  const prompt = implementPrompt({ kind: "build" }, facts(), { harness: "claude", schema: IMPLEMENT_SCHEMA, full: true });
  assert.match(prompt, /- `interactions`: what another story of the feature has to know from this work/);
  assert.match(prompt, /Empty when there is none, and for a story without a feature\./);
});

test("reportedPart: what a story already reported is named to its reviewer – nothing without a report", () => {
  assert.equal(reportedPart([]), "");
  assert.equal(reportedPart(undefined), "");
  const reported = [x("ST-044", "reads the\nnew status")];
  assert.equal(reportedPart(reported), "## Already reported about other stories\n\n- about ST-044: reads the new status\n\nThese are kept. Put into `interactions` only what is missing here or wrong here.\n");
  assert.match(reportedPart(Array.from({ length: MAX_SIBLINGS + 2 }, (_, i) => x("ST-044", `e${i}`))), /- … 2 more\n/);
  const review = reviewPrompt("code-reviewer", facts({ fromSiblings: [sib("ST-041", "ST-044", "other")], reported }), { harness: "claude", schema: REVIEW_SCHEMA, previous: [] });
  const h = headings(review);
  assert.equal(h[h.indexOf(FOUND) + 1], "## Already reported about other stories");
  const build = implementPrompt({ kind: "build" }, facts({ reported }), { harness: "claude", schema: IMPLEMENT_SCHEMA, full: true });
  assert.ok(!build.includes("Already reported"), "the builder's session knows what it reported");
  assert.match(build, /In a later pass \(a fix, an answer, a conflict\)/);
});

test("siblingFindings: those of earlier runs stand after the run's own about the story, without what the run holds itself", () => {
  const stories = {
    "ST-040": storyOf("ST-040", "checkout", [x("ST-044", "of this run"), x("ST-046", "about a third")]),
    "ST-044": storyOf("ST-044", "checkout", [], "planned"),
  };
  const earlier = [sib("ST-040", "ST-044", "of this run"), sib("ST-039", "ST-044", "of an earlier run")];
  assert.deepEqual(siblingFindings({ stories }, stories["ST-044"], earlier).map((f) => [f.from, f.effect]), [["ST-040", "of this run"], ["ST-039", "of an earlier run"], ["ST-040", "about a third"]]);
});
