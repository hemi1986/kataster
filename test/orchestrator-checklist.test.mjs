import assert from "node:assert/strict";
import { test } from "node:test";
import { checklist } from "../.claude/lib/engineering.ts";
import { criteriaProblems } from "../.claude/orchestrator/gates.ts";

// --------------------------------------------------------------------------
// A checklist item may run over several lines
// --------------------------------------------------------------------------
const story = (ac) => ({ body: `## Task\nx\n\n## Acceptance Criteria\n\n${ac}\n` });

test("checklist: indented lines belong to the item, joined by one space; a blank line, a list item or a flush line ends it", () => {
  const items = checklist(story([
    "- [ ] Revise the dependent stories so that",
    "  they name the new rule",
    "    and its limit",
    "- [x] A single line",
    "- [ ] Before a blank line",
    "  goes on here",
    "",
    "  not here, after the blank line",
    "- [ ] Before a nested item",
    "  - [ ] the nested item",
    "    its second line",
    "  - a plain sub-item",
    "  and not this one either?",
    "- [ ] Before a flush line",
    "flush text",
    "  indented after flush",
  ].join("\n")));
  assert.deepEqual(items, [
    { done: false, text: "Revise the dependent stories so that they name the new rule and its limit", first: "Revise the dependent stories so that" },
    { done: true, text: "A single line" },
    { done: false, text: "Before a blank line goes on here", first: "Before a blank line" },
    { done: false, text: "Before a nested item", },
    { done: false, text: "the nested item its second line", first: "the nested item" },
    { done: false, text: "Before a flush line" },
  ]);
});

test("checklist: a numbered item and a bullet end a checklist item", () => {
  const items = checklist(story("- [ ] One\n  1. a numbered line\n- [ ] Two\n  + a plus line\n  * a star line"));
  assert.deepEqual(items, [{ done: false, text: "One" }, { done: false, text: "Two" }]);
});

// --------------------------------------------------------------------------
// The criteria gate names an item by its whole text or by its first line
// --------------------------------------------------------------------------
const facts = (items, evidence) => ({
  type: "chore",
  probe: { checklist: items, coverage: { covered: [], missing: [] }, testFiles: [] },
  evidence,
  changed: new Set(["src/x.ts"]),
  readTest: () => null,
});
const file = (criterion) => ({ criterion, kind: "file", ref: "src/x.ts" });
const long = { done: true, text: "Revise the dependent stories so that they name the rule", first: "Revise the dependent stories so that" };

test("criteria: the whole text of a multi-line item, and its first line when that is unambiguous, are accepted", () => {
  assert.deepEqual(criteriaProblems("ST-1", facts([long], [file("Revise the dependent stories so that they name the rule")])), { problems: [], unproven: [] });
  assert.deepEqual(criteriaProblems("ST-1", facts([long], [file("revise the  dependent stories so that")])), { problems: [], unproven: [] });
  // A line that is neither of the two proves nothing.
  assert.match(criteriaProblems("ST-1", facts([long], [file("they name the rule")])).problems[0], /criterion without evidence/);
  assert.match(criteriaProblems("ST-1", facts([long], [file("Revise the dependent stories")])).problems[0], /criterion without evidence/);
});

test("criteria: a first line that two items share names neither of them; the whole text still does", () => {
  const a = { done: true, text: "Update the notes for the API", first: "Update the notes" };
  const b = { done: true, text: "Update the notes for the CLI", first: "Update the notes" };
  const problems = criteriaProblems("ST-1", facts([a, b], [file("Update the notes")])).problems;
  assert.equal(problems.length, 2);
  assert.deepEqual(criteriaProblems("ST-1", facts([a, b], [file("Update the notes for the API"), file("Update the notes for the CLI")])), { problems: [], unproven: [] });
  // A single-line item with the same text as the first line of a long one makes that first line ambiguous too.
  const single = { done: true, text: "Update the notes" };
  assert.equal(criteriaProblems("ST-1", facts([a, single], [file("Update the notes")])).problems.length, 1, "only the single-line item is satisfied by the shared name");
});
