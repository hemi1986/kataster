// T09d: what a reviewer finds about another story of the feature reaches that story; minors alone are no reason for a second review.
// (The run with the fake harness is in `orchestrator-interactions-review-run.test.mjs`.)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { schemaErrors } from "../.claude/lib/json-schema.ts";
import { siblingFindings } from "../.claude/orchestrator/decide.ts";
import { newStory, transition } from "../.claude/orchestrator/machine.ts";
import { implementPrompt, outputPart, reviewPrompt, siblingsPart } from "../.claude/orchestrator/prompts.ts";
import { recordReview } from "../.claude/orchestrator/reviews.ts";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import { checkOutput, semanticErrors } from "../.claude/orchestrator/step.ts";
import { finding, implemented, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";

const NOW = "2026-12-16T10:00:00.000Z";
const limits = { maxStories: 6, maxFixRounds: 3, maxFailures: 3, gateFoundation: true, budgetUsd: null, budgetTokens: null, stepTimeoutMinutes: 60, gateTimeoutMinutes: 20, rateLimitWaitMinutes: 60 };
const candidate = (o = {}) => ({ id: "ST-041", title: "Place an order", type: "domain", status: "ready", lane: "full", aggregate: null, feature: "checkout", touches: [], openDeps: [], ...o });
const reviewing = (pending = ["code-reviewer"], o = {}) => ({ ...newStory(candidate(o)), phase: "reviewing", branch: "b", worktree: "/w", slot: 0, pendingReviewers: pending });
const x = (story, effect) => ({ story, effect });
const review = (story, agent, out) => recordReview(story, agent, reviewed(out), { round: 1, at: NOW, commit: "abc" });
const reviewedEvent = (story, agent, out) => ({ type: "reviewed", review: review(story, agent, out), interactions: out.interactions ?? [] });
const go = (story, event) => transition(story, event, limits, NOW);

// --------------------------------------------------------------------------
// Step 1 – the field, its schema
// --------------------------------------------------------------------------
test("the review schema requires interactions like the implement schema, and both use the same definition", () => {
  assert.deepEqual(schemaErrors(reviewed({ interactions: [x("ST-044", "needs the new status")] }), REVIEW_SCHEMA), []);
  const without = reviewed();
  delete without.interactions;
  assert.match(schemaErrors(without, REVIEW_SCHEMA).join("|"), /required field 'interactions' is missing/);
  assert.notEqual(schemaErrors(reviewed({ interactions: [x("ST-44", "e")] }), REVIEW_SCHEMA).length, 0, "at least three digits");
  assert.notEqual(schemaErrors(reviewed({ interactions: [x("ST-044", "")] }), REVIEW_SCHEMA).length, 0, "an empty effect");
  assert.deepEqual(REVIEW_SCHEMA.properties.interactions, IMPLEMENT_SCHEMA.properties.interactions);
  assert.equal(REVIEW_SCHEMA.properties.interactions, IMPLEMENT_SCHEMA.properties.interactions, "one constant");
});

// --------------------------------------------------------------------------
// Step 2 – the rule "not the own story" holds for both steps, once in the code
// --------------------------------------------------------------------------
test("semanticErrors: a reviewer's finding about its own story is refused, with the same message as a builder's", () => {
  const message = "interactions[0].story: ST-041 is the story of this step – only a finding about another story of the feature belongs in interactions";
  assert.deepEqual(semanticErrors("code-reviewer", reviewed({ interactions: [x("ST-041", "e")] }), { story: "ST-041" }), [message]);
  assert.deepEqual(semanticErrors("implement", implemented({ interactions: [x("ST-041", "e")] }), { story: "ST-041" }), [message]);
  assert.deepEqual(semanticErrors("acceptance-tester", reviewed({ interactions: [x("ST-044", "e"), x("ST-999", "e")] }), { story: "ST-041" }), [], "another story, existing or not");
  const second = semanticErrors("code-reviewer", reviewed({ interactions: [x("ST-044", "e"), x("ST-041", "e")] }), { story: "ST-041" });
  assert.match(second[0], /^interactions\[1\]\.story: ST-041/);
  assert.equal(checkOutput("acceptance-tester", reviewed({ interactions: [x("ST-041", "e")] }), { story: "ST-041", previousIds: [] }).errors.length, 1, "as runStep calls it");
});

// --------------------------------------------------------------------------
// Step 3 – the event
// --------------------------------------------------------------------------
test("transition 'reviewed' appends the interactions at every verdict – also block, also while a reviewer is still due", () => {
  const found = [x("ST-044", "reads the status")];
  let s = go(reviewing(["code-reviewer", "acceptance-tester"]), reviewedEvent(reviewing(), "code-reviewer", { interactions: found }));
  assert.equal(s.phase, "reviewing", "the other reviewer is still due");
  assert.deepEqual(s.interactions, found);

  const base = reviewing();
  s = go(base, reviewedEvent(base, "code-reviewer", { verdict: "block", questions: [question()], interactions: found }));
  assert.equal(s.phase, "blocked");
  assert.deepEqual(s.interactions, found, "a block keeps them");

  s = go(base, reviewedEvent(base, "code-reviewer", { verdict: "fix", findings: [finding()], interactions: found }));
  assert.equal(s.phase, "implementing");
  assert.deepEqual(s.interactions, found, "a fix keeps them");
});

test("the builder's and the reviewer's report about one story both stand; the same text only once", () => {
  const base = { ...reviewing(), interactions: [x("ST-044", "reads the status")] };
  const s = go(base, reviewedEvent(base, "code-reviewer", { interactions: [x("ST-044", "reads the status"), x("ST-044", "and it is not yet reachable"), x("ST-045", "reads the status")] }));
  assert.deepEqual(s.interactions, [x("ST-044", "reads the status"), x("ST-044", "and it is not yet reachable"), x("ST-045", "reads the status")]);
  assert.deepEqual(siblingFindings({ stories: { "ST-041": s } }, { id: "ST-044", feature: "checkout" }).map((f) => [f.from, f.story, f.effect]), [
    ["ST-041", "ST-044", "reads the status"], ["ST-041", "ST-044", "and it is not yet reachable"], ["ST-041", "ST-045", "reads the status"],
  ]);
});

test("a reviewed event without the field and a state without interactions stay valid", () => {
  const base = reviewing();
  delete base.interactions;
  const s = go(base, { type: "reviewed", review: review(base, "code-reviewer", {}) });
  assert.deepEqual(s.interactions, []);
  assert.deepEqual(s.reviews.length, 1);
});

// --------------------------------------------------------------------------
// Steps 4 and 5 – the text in the prompts
// --------------------------------------------------------------------------
const lineOf = (text) => text.split("\n").filter((l) => l.startsWith("- `interactions`:"));
const ADD = " A finding can stand in both lists: in `findings` for this story, here for the other one. In a re-review name only what is new.";

test("the explanation of `interactions` is one line, the same words for builder and reviewers; the addition only in a review", () => {
  const build = lineOf(outputPart("implement", "claude", IMPLEMENT_SCHEMA));
  assert.equal(build.length, 1);
  assert.ok(build[0].startsWith("- `interactions`: what another story of the feature has to know from this work – each with the `story` (its ID, never the one of this step; one that is not `done` where there is one) and the `effect` in one or two sentences. Three cases always belong here:"));
  assert.ok(build[0].endsWith("Empty when there is none, and for a story without a feature."));
  assert.ok(!build[0].includes("A finding can stand in both lists"));
  for (const agent of ["code-reviewer", "acceptance-tester"]) {
    const rev = lineOf(outputPart(agent, "claude", REVIEW_SCHEMA));
    assert.deepEqual(rev, [build[0] + ADD], agent);
  }
});

test("the three cases and the verdict words are in the field text", () => {
  const rev = lineOf(outputPart("code-reviewer", "claude", REVIEW_SCHEMA))[0];
  assert.match(rev, /a case this story leaves to another one; a rule of the model the code does not keep yet because another story builds it; a state the code makes reachable that the command of another story has to respect/);
  const verdict = outputPart("code-reviewer", "claude", REVIEW_SCHEMA).split("\n").find((l) => l.startsWith("- `verdict`:"));
  assert.equal(verdict, "- `verdict`: `pass`, `fix` or `block`. `fix` needs at least one blocker, major or merge blocker, new or `still-open`; `fixNow` minors alone are a `pass`; `block` needs a question.");
});

test("the prompts carry them: the full implement prompt and the review prompt", () => {
  const facts = { id: "ST-044", title: "pay", base: "main", rules: "R", contextPack: "PACK", touched: [], untested: [], log: "", status: "", fromSiblings: [], diff: { kind: "full", text: "d" } };
  assert.equal(lineOf(implementPrompt({ kind: "build" }, facts, { harness: "claude", schema: IMPLEMENT_SCHEMA, full: true })).length, 1);
  assert.equal(lineOf(reviewPrompt("code-reviewer", facts, { harness: "claude", schema: REVIEW_SCHEMA, previous: [] })).length, 1);
});

// --------------------------------------------------------------------------
// Steps 6 to 9 – the rules files and the closing sentence
// --------------------------------------------------------------------------
const rules = (name) => readFileSync(new URL(`../.claude/orchestrator/prompts/${name}.md`, import.meta.url), "utf8").replace(/\s+/g, " ");

test("build.md: a finding goes into interactions – also what was left to the other story", () => {
  assert.match(rules("build"), /What your work means for \*\*another\*\* story of the feature goes into `interactions` – also what you decided to leave to it; when it needs a domain decision, the pass is `blocked`\./);
});

test("review.md: interactions are named after the merge-blocker rule and change nothing about the verdict", () => {
  const r = rules("review");
  assert.match(r, /What you find that another story of the feature has to know goes into `interactions`, also when it is no finding against this story or only a minor one\. It changes nothing about the verdict\./);
  assert.ok(r.indexOf("fixed anyway.") < r.indexOf("What you find that another story"), "right after the merge-blocker point");
});

test("review.md: minors alone are a pass, a gap to be seen again is a major", () => {
  assert.match(rules("review"), /`verdict`: `pass` – nothing has to be checked again before the merge; `fix` – there is a blocker, a major or a merge blocker, new or still open; `block` – this cannot be solved within the story \(put the question in `questions`\)\. Minors alone are a `pass`, also with `fixNow`: the builder fixes those and the story merges without a second review\. So a gap you want to see again – a scenario without a real test, a failing test, a violated rule – is a `major`, never a `fixNow` minor\./);
});

test("siblingsPart: the closing sentence names builders and reviewers; heading, line form and limit stay", () => {
  assert.equal(
    siblingsPart([{ from: "ST-041", story: "ST-044", effect: "reads the new status" }]),
    "## Found by other stories of the feature\n\n- ST-041 about ST-044: reads the new status\n\nReports of the builders and reviewers of those stories, from this run or an earlier one in this checkout, not decisions: check them against the code. They change neither the story nor a documented rule.\n",
  );
});

// --------------------------------------------------------------------------
// Step 10 – a fix for fixNow minors alone is still accepted, and the acceptance tester still runs again
// --------------------------------------------------------------------------
const minor = (o = {}) => finding({ severity: "minor", fixNow: true, ...o });

test("semanticErrors accepts a fix with fixNow minors alone", () => {
  assert.deepEqual(semanticErrors("acceptance-tester", reviewed({ verdict: "fix", findings: [minor()] }), { story: "ST-041", previousIds: [] }), []);
});

test("a pass with a fixNow minor: one fix round for it, no second review", () => {
  const base = reviewing(["acceptance-tester"]);
  const s = go(base, reviewedEvent(base, "acceptance-tester", { verdict: "pass", findings: [minor({ file: "src/a.ts" })] }));
  assert.equal(s.phase, "implementing");
  assert.equal(s.order.kind, "findings");
  assert.equal(s.minorRound, true);
  assert.deepEqual(s.pendingReviewers, [], "after the fix the story goes to the merge");
});

test("a fix with the same minor: the acceptance tester looks again, as before", () => {
  const base = reviewing(["acceptance-tester"]);
  const s = go(base, reviewedEvent(base, "acceptance-tester", { verdict: "fix", findings: [minor({ file: "src/a.ts" })] }));
  assert.equal(s.phase, "implementing");
  assert.equal(s.order.kind, "findings");
  assert.equal(s.minorRound, false);
  assert.deepEqual(s.pendingReviewers, ["acceptance-tester"]);
});
