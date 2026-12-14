import assert from "node:assert/strict";
import { test } from "node:test";
import { countFixNow, countStillOpen, notedMinors } from "../.claude/lib/review-findings.ts";

const REVIEW = `# Code review – ST-012: Place an order
Base: main · Commits: 4 · Date: 2026-12-14

| # | Severity | Area | File:line | Finding | Source | Suggested direction |
|---|---|---|---|---|---|---|
| 1 | blocker | merge-blocker: server-error | src/order.ts:12 | a null body answers 500 | rule | reject with the invalid path – fix now |
| 2 | major | Tests | src/order.test.ts:40 | the Then is not asserted | tdd | assert the status |
| 3 | minor · fix now | Texts | src/order.ts:30 | the error names the wrong field | catalog | use \`quantity\` |
| 4 | minor | Naming | src/order.ts:8 | the helper is called \`tmp\` | smell | rename it; no need to fix now |
| 5 | **minor** (fix-now) | Tests | src/order.test.ts:9 | a test title has a typo | tdd | correct it |
| 6 | Minor | Design | src/order.ts:50 | a pass-through function | codebase-design | inline it |
| 7 | question | Scope | – | may an order be empty? A minor point, fix now or later | story | ask |

ready to merge after the blocker – the minor findings can wait.
`;

test("fix now: only a minor whose severity cell carries the mark counts", () => {
  // Row 1 says "fix now" in another cell and is no minor, row 4 says it in its direction, row 7 is a question.
  assert.equal(countFixNow(REVIEW), 2);
  assert.equal(countFixNow("no table at all – minor · fix now"), 0);
  assert.equal(countFixNow(""), 0);
});

test("noted minors: the minors without the mark, one line each, without number and severity", () => {
  assert.deepEqual(notedMinors(REVIEW), [
    "Naming · src/order.ts:8 · the helper is called `tmp` · smell · rename it; no need to fix now",
    "Design · src/order.ts:50 · a pass-through function · codebase-design · inline it",
  ]);
  assert.deepEqual(notedMinors(REVIEW, 1).length, 1);
  const long = `| 1 | minor | ${"x".repeat(400)} |`;
  assert.equal(notedMinors(long)[0].length, 220);
});

test("still open: rows a re-review marks – without the minors and questions nobody was to fix", () => {
  const rereview = `| # | Severity | Area | File:line | Finding |
|---|---|---|---|---|
| 1 | blocker · still open | merge-blocker: server-error | src/order.ts:12 | a null body answers 500 |
| 2 | major | Tests | src/order.test.ts:40 | new: the second Then is not asserted |
| 3 | minor · fix now · still open | Texts | src/order.ts:30 | the error names the wrong field |
| 4 | minor | Naming | src/order.ts:8 | still open: the helper is called tmp |
| 5 | question | Scope | – | still open: may an order be empty? |

## Scenarios
| Scenario | Test (file) | Given/When/Then really checked? | Result |
|---|---|---|---|
| Order is placed | order.test.ts | Then not asserted | fail – still-open |

Two findings are still open.
`;
  assert.equal(countStillOpen(rereview), 3);
  assert.equal(countStillOpen(REVIEW), 0);
});
