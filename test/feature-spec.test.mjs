import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildingStory, checkFeature, lateStories, MAX_FEATURE_WORDS, parseFeature } from "../.claude/lib/feature-spec.ts";
import { isProtected } from "../.claude/orchestrator/gates.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = resolve(here, "..", ".claude", "node_modules", "yaml");

// ---------------------------------------------------------------------------------------------------------------------
// Pure: the grammar
// ---------------------------------------------------------------------------------------------------------------------
const SPEC = `---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund a paid order in full or in part.

## Out of scope

- Refunds to another payment method

## Interactions

- ST-041, ST-044 · HS-12 – A partial refund leaves the order open.
- ST-042, ST-043 · temporary - Until ST-043 is done, a refund is recorded but not announced.
  The customer is told later.
- ST-017, ST-044 · POL-RestockOnRefund – A refund of a shipped order must not restock it twice.
`;

const parse = (text, slug = "order-refunds") => parseFeature(slug, text);
const without = (text, part) => text.replace(part, "");

test("parseFeature reads the spec of the plan", () => {
  const { spec, errors } = parse(SPEC);
  assert.deepEqual(errors, []);
  assert.equal(spec.title, "Refund an order");
  assert.match(spec.goal, /clerk can refund/);
  assert.equal(spec.outOfScope, "- Refunds to another payment method");
  assert.deepEqual(spec.interactions.map((i) => [i.stories, i.rule, i.line]), [
    [["ST-041", "ST-044"], "HS-12", 16],
    [["ST-042", "ST-043"], null, 17],
    [["ST-017", "ST-044"], "POL-RestockOnRefund", 19],
  ]);
  assert.match(spec.interactions[1].text, /recorded but not announced\. The customer is told later\.$/);
});

test("'- none' is a valid Out of scope and a valid Interactions section", () => {
  const { spec, errors } = parse(SPEC.replace(/- Refunds to another[^\n]*/, "- none").replace(/- ST-041[\s\S]*$/, "- none\n"));
  assert.deepEqual(errors, []);
  assert.deepEqual(spec.interactions, []);
});

const BROKEN = [
  ["no frontmatter", () => SPEC.replace(/^---[\s\S]*?---\n/, ""), /frontmatter is missing/, true],
  ["unclosed frontmatter", () => SPEC.replace("title: Refund an order\n---", "title: Refund an order"), /not closed/, true],
  ["a feature that is not the file name", () => SPEC.replace("feature: order-refunds", "feature: refunds"), /must equal the file name 'order-refunds'/, false],
  ["an empty title", () => SPEC.replace("title: Refund an order", "title:"), /'title' is missing or empty/, false],
  ["a third frontmatter key", () => SPEC.replace("title:", "status: draft\ntitle:"), /key 'status' is not allowed/, false],
  ["a missing heading", () => without(SPEC, "## Out of scope\n\n- Refunds to another payment method\n\n"), /heading '## Out of scope' is missing/, true],
  ["headings in the wrong order", () => SPEC.replace("## Goal", "## Interactions\n\n- none\n\n## Goal").replace(/## Interactions\n\n- ST-041[\s\S]*$/, ""), /out of order|is missing/, true],
  ["another ## heading", () => `${SPEC}\n## Notes\n\nSomething.\n`, /heading '## Notes' is not allowed/, true],
  ["an empty Goal", () => SPEC.replace(/## Goal\n\nA clerk[^\n]*\n/, "## Goal\n"), /'## Goal' is empty/, false],
  ["an interaction with one story", () => SPEC.replace("ST-041, ST-044 · HS-12", "ST-041 · HS-12"), /two or more different stories/, false],
  ["an interaction with a story twice", () => SPEC.replace("ST-041, ST-044 · HS-12", "ST-041, ST-041 · HS-12"), /two or more different stories/, false],
  ["a rule that is no ID", () => SPEC.replace("· HS-12", "· HotSpot12"), /neither a rule ID/, false],
  ["a rule with a prefix of its own", () => SPEC.replace("· HS-12", "· ACT-Clerk"), /neither a rule ID/, false],
  ["an interaction without text", () => SPEC.replace("· HS-12 – A partial refund leaves the order open.", "· HS-12"), /not an interaction/, false],
  ["a list item that is no interaction", () => `${SPEC}- just a thought\n`, /not an interaction/, false],
  ["a line that is no list item", () => `${SPEC}Free text\n`, /an interaction is a list item/, false],
  ["'- none' next to an interaction", () => `${SPEC}- none\n`, /cannot stand next to/, false],
  ["a Scenario line", () => SPEC.replace("## Out of scope", "Scenario: A refund\n\n## Out of scope"), /scenarios belong to a story/, false],
  ["a Given line in a list", () => SPEC.replace("- Refunds to another payment method", "- Given a paid order"), /scenarios belong to a story/, false],
  ["a When line, indented", () => SPEC.replace("The customer is told later.", "  When the clerk refunds"), /scenarios belong to a story/, false],
  ["too many words", () => `${SPEC}\n${"word ".repeat(MAX_FEATURE_WORDS)}`, /words – at most 800/, true],
];

for (const [name, make, message, nothing] of BROKEN) {
  test(`parseFeature: ${name}`, () => {
    const { spec, errors } = parse(make());
    assert.ok(errors.some((e) => message.test(e)), `${message} not in ${JSON.stringify(errors)}`);
    // Only a missing or misplaced structure leaves nothing to check.
    if (name === "too many words") assert.notEqual(spec, null);
    else assert.equal(spec === null, nothing, JSON.stringify(errors));
  });
}

test("parseFeature: a Given in a sentence of the text is no scenario line", () => {
  assert.deepEqual(parse(SPEC.replace("A partial refund leaves", "Given a partial refund, it leaves")).errors, []);
});

test("parseFeature: a slug that is no kebab-case file name", () => {
  assert.ok(parse(SPEC.replace("feature: order-refunds", "feature: Order_Refunds"), "Order_Refunds").errors.some((e) => /kebab-case/.test(e)));
});

// ---------------------------------------------------------------------------------------------------------------------
// Pure: the rules
// ---------------------------------------------------------------------------------------------------------------------
const story = (id, extra = {}) => [id, { id, feature: "order-refunds", type: "domain", status: "review", deps: [], text: "", ...extra }];
const world = (list) => new Map(list.map(([id, s]) => [id, s]));
const spec = (...lines) => parse(`---\nfeature: order-refunds\ntitle: T\n---\n\n## Goal\n\nG.\n\n## Out of scope\n\n- none\n\n## Interactions\n\n${lines.join("\n")}\n`).spec;
const RULES = new Map([["HS-12", { open: false }], ["HS-13", { open: true }], ["POL-RestockOnRefund", { open: false }], ["AGG-Order", { open: false }]]);
const closingStory = (id = "ST-045", extra = {}) => story(id, { type: "feature-check", ...extra });
const messages = (list) => list.map((f) => f.message);
const has = (list, re) => messages(list).some((m) => re.test(m));

/** A feature that is fine: ST-041 → ST-044, both named by one interaction, the closing story present. */
const fine = (over = {}) => world([
  story("ST-041"),
  story("ST-044", { deps: ["ST-041"], text: "## Context\nHS-12 holds.", ...over.building }),
  closingStory("ST-045", over.closing),
  ...(over.more ?? []),
]);
const ONE = spec("- ST-041, ST-044 · HS-12 – A partial refund leaves the order open.");

test("checkFeature: a fine feature has no finding", () => {
  const r = checkFeature(ONE, fine(), RULES);
  assert.deepEqual(r, { errors: [], pending: [], closed: false });
});

test("E3: a story that does not exist, and one that is superseded", () => {
  const s = spec("- ST-041, ST-099 · temporary – Not there.");
  assert.ok(has(checkFeature(s, fine(), RULES).errors, /ST-099 does not exist/));
  const gone = fine({ more: [story("ST-099", { status: "superseded" })] });
  assert.ok(has(checkFeature(s, gone, RULES).errors, /ST-099 is superseded – name its replacement/));
});

test("E4: an interaction that names no story of the feature", () => {
  const s = spec("- ST-001, ST-002 · temporary – Both are outside.");
  const w = fine({ more: [story("ST-001", { feature: null, status: "done" }), story("ST-002", { feature: "other", status: "done" })] });
  assert.ok(has(checkFeature(s, w, RULES).errors, /no story of the feature 'order-refunds' is named/));
  assert.ok(!has(checkFeature(ONE, fine(), RULES).errors, /no story of the feature/));
});

test("E5: an outside story that is not done", () => {
  const s = spec("- ST-041, ST-017 · temporary – The other feature.");
  const open = fine({ more: [story("ST-017", { feature: "payments", status: "ready" })] });
  assert.ok(has(checkFeature(s, open, RULES).errors, /ST-017 belongs to the feature 'payments' and is not done/));
  const orphan = fine({ more: [story("ST-017", { feature: null, status: "ready" })] });
  assert.ok(has(checkFeature(s, orphan, RULES).errors, /ST-017 belongs to no feature and is not done/));
  const done = fine({ more: [story("ST-017", { feature: "payments", status: "done" })] });
  assert.ok(!has(checkFeature(s, done, RULES).errors, /ST-017/));
});

test("E6: an interaction that names a closing story", () => {
  const s = spec("- ST-041, ST-045 · temporary – The closing story.");
  assert.ok(has(checkFeature(s, fine(), RULES).errors, /ST-045 is a closing story/));
});

test("E7: a rule that is not in the model; skipped without a model", () => {
  const s = spec("- ST-041, ST-044 · POL-Nothing – Not in the model.");
  assert.ok(has(checkFeature(s, fine(), RULES).errors, /POL-Nothing does not exist in docs\/domain\/events.yaml/));
  assert.ok(!has(checkFeature(s, fine(), null).errors, /POL-Nothing/));
  assert.ok(!has(checkFeature(ONE, fine(), RULES).errors, /does not exist/));
});

test("E8: more than one closing story that is not superseded", () => {
  const two = fine({ more: [closingStory("ST-046")] });
  assert.ok(has(checkFeature(ONE, two, RULES).errors, /more than one closing story.*ST-045, ST-046/));
  const one = fine({ more: [closingStory("ST-046", { status: "superseded" })] });
  assert.ok(!has(checkFeature(ONE, one, RULES).errors, /more than one/));
});

test("E9: the closing story has started and another story is open – reported on the late story", () => {
  for (const status of ["in-progress", "done"]) {
    const late = fine({ closing: { status }, more: [story("ST-050", { status: "draft" })] });
    const errors = checkFeature(ONE, late, RULES).errors;
    // ST-041 and ST-044 are in `review`, so they are late as well; the closing story itself never is.
    assert.deepEqual(errors.map((f) => f.story), ["ST-041", "ST-044", "ST-050"]);
    assert.match(errors.at(-1).message, /the feature is closed – this story belongs to a new feature \(ST-045, its closing story, is /);
  }
  const quiet = fine({ closing: { status: "ready" }, more: [story("ST-050", { status: "draft" })] });
  assert.deepEqual(checkFeature(ONE, quiet, RULES).errors, []);
  const dropped = fine({ closing: { status: "in-progress" }, more: [story("ST-050", { status: "superseded" })] });
  assert.ok(!lateStories("order-refunds", dropped).some((f) => f.story === "ST-050"));
});

test("P1: a feature without a closing story; a superseded one does not count", () => {
  const none = world([story("ST-041"), story("ST-044", { deps: ["ST-041"], text: "HS-12" })]);
  assert.ok(has(checkFeature(ONE, none, RULES).pending, /no closing story/));
  const dropped = world([...none, closingStory("ST-045", { status: "superseded" })]);
  assert.ok(has(checkFeature(ONE, dropped, RULES).pending, /no closing story/));
  assert.ok(!has(checkFeature(ONE, fine(), RULES).pending, /no closing story/));
});

test("P2: two stories of an interaction without an order; one that reaches the other, also through a third, passes", () => {
  const apart = fine({ building: { deps: [] } });
  assert.deepEqual(messages(checkFeature(ONE, apart, RULES).pending), ["line 16: ST-041 and ST-044 interact (HS-12): one must depend on the other"]);
  const chain = world([story("ST-041"), story("ST-043", { deps: ["ST-041"] }), story("ST-044", { deps: ["ST-043"], text: "HS-12" }), closingStory()]);
  assert.deepEqual(checkFeature(ONE, chain, RULES).pending, []);
  const three = spec("- ST-041, ST-043, ST-044 · temporary – Three.");
  const open = world([story("ST-041"), story("ST-043", { deps: ["ST-041"] }), story("ST-044"), closingStory()]);
  assert.equal(checkFeature(three, open, RULES).pending.length, 2);
  assert.ok(has(checkFeature(three, open, RULES).pending, /ST-041 and ST-044 interact \(temporary\)/));
  assert.ok(has(checkFeature(three, open, RULES).pending, /ST-043 and ST-044 interact/));
});

test("P2 and P3 leave out a story that fails E3 or E5, so one mistake gives one message", () => {
  const s = spec("- ST-041, ST-017, ST-099 · HS-12 – Mixed.");
  const w = world([story("ST-041", { text: "HS-12" }), story("ST-017", { feature: "payments", status: "ready" }), closingStory()]);
  const r = checkFeature(s, w, RULES);
  assert.equal(r.errors.length, 2);
  assert.deepEqual(r.pending, []);
});

test("P3: the building story names the rule; not for temporary, not when it is done", () => {
  const silent = fine({ building: { text: "## Context\nNothing." } });
  assert.deepEqual(messages(checkFeature(ONE, silent, RULES).pending), ["line 16: ST-044 builds the interaction (HS-12) but its file does not name HS-12 – put it in its Context and give it a scenario"]);
  const near = fine({ building: { text: "HS-123 and AGG-HS-12x" } });
  assert.equal(checkFeature(ONE, near, RULES).pending.length, 1);
  const temp = spec("- ST-041, ST-044 · temporary – Until ST-044.");
  assert.deepEqual(checkFeature(temp, silent, RULES).pending, []);
  const done = fine({ building: { text: "", status: "done" } });
  assert.deepEqual(checkFeature(ONE, done, RULES).pending, []);
  const single = spec("- ST-044, ST-017 · HS-12 – One of ours, one outside.");
  const w = world([story("ST-044", { text: "no rule" }), story("ST-017", { feature: "payments", status: "done" }), closingStory()]);
  assert.equal(checkFeature(single, w, RULES).pending.length, 1);
});

test("P4: a hotspot that is not resolved", () => {
  const s = spec("- ST-041, ST-044 · HS-13 – Open question.");
  const w = fine({ building: { text: "HS-13" } });
  assert.deepEqual(messages(checkFeature(s, w, RULES).pending), ["line 16: settle HS-13 first – the interaction rests on an open hotspot"]);
  assert.deepEqual(checkFeature(ONE, fine(), RULES).pending, []);
  assert.deepEqual(checkFeature(s, w, null).pending, []);
});

test("a closed feature only has E9: a rule that left the model stays green", () => {
  const gone = spec("- ST-041, ST-044 · HS-99 – Left the model.");
  const done = world([story("ST-041", { status: "done" }), story("ST-044", { status: "done" }), closingStory("ST-045", { status: "done" })]);
  assert.deepEqual(checkFeature(gone, done, RULES), { errors: [], pending: [], closed: true });
  const late = world([...done, story("ST-050", { status: "ready" })]);
  const r = checkFeature(gone, late, RULES);
  assert.equal(r.closed, true);
  assert.deepEqual(r.errors.map((f) => f.story), ["ST-050"]);
});

test("buildingStory: the one that reaches all the others, the pairs without an order", () => {
  const i = (...stories) => ({ stories, rule: null, text: "", line: 1 });
  const w = world([story("ST-001", { feature: "x", status: "done" }), story("ST-041"), story("ST-043", { deps: ["ST-041"] }), story("ST-044", { deps: ["ST-043"] }), story("ST-046"), closingStory()]);
  assert.deepEqual(buildingStory(i("ST-041", "ST-044"), "order-refunds", w), { ok: true, id: "ST-044" });
  assert.deepEqual(buildingStory(i("ST-044", "ST-041", "ST-043"), "order-refunds", w), { ok: true, id: "ST-044" });
  assert.deepEqual(buildingStory(i("ST-001", "ST-043"), "order-refunds", w), { ok: true, id: "ST-043" });
  assert.deepEqual(buildingStory(i("ST-044", "ST-046"), "order-refunds", w), { ok: false, unordered: [["ST-044", "ST-046"]] });
  assert.deepEqual(buildingStory(i("ST-001", "ST-099"), "order-refunds", w), { ok: false, unordered: [] });
});

// ---------------------------------------------------------------------------------------------------------------------
// Through the installed scripts
// ---------------------------------------------------------------------------------------------------------------------
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-feature-spec-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const result = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  return dir;
}

function write(dir, path, content) {
  const target = join(dir, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

function run(dir, script, args = [], input) {
  const r = spawnSync(process.execPath, [join(dir, ".claude", script), ...args], { cwd: dir, encoding: "utf8", input });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const validate = (dir) => run(dir, "skills/user-stories/scripts/validate-stories.ts");
const lint = (dir, target) => run(dir, "skills/user-stories/scripts/lint-story.ts", [target]);
const status = (dir, ...args) => run(dir, "skills/implement/scripts/story-status.ts", args);
const hook = (dir, file) => run(dir, "hooks/validate-docs.ts", [], JSON.stringify({ cwd: dir, tool_input: { file_path: file } }));

const MODEL = `version: 1
domain: demo
actors:
  - id: ACT-Clerk
    name: Clerk
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Orders.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
events:
  - id: EVT-OrderRefunded
    name: Order refunded
    aggregate: AGG-Order
commands:
  - id: CMD-RefundOrder
    name: Refund order
    actor: ACT-Clerk
    aggregate: AGG-Order
    produces: [EVT-OrderRefunded]
hotspots:
  - id: HS-12
    question: Does a partial refund close the order?
    status: resolved
    resolution: Only a full refund closes it.
  - id: HS-13
    question: Who pays the fee?
`;

const SPEC_FILE = "docs/features/order-refunds.md";
const interactions = (...lines) => `---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund a paid order.

## Out of scope

- none

## Interactions

${lines.join("\n") || "- none"}
`;

const task = (id, extra = {}) => {
  const { status: st = "review", deps = [], feature = "order-refunds", body = "" } = extra;
  return `---
id: ${id}
title: Task ${id}
type: task
priority: should
${feature ? `feature: ${feature}\n` : ""}depends_on: [${deps.join(", ")}]
status: ${st}
---

## Task
Do ${id}. ${body}

## Acceptance Criteria
- [x] Done
`;
};

const closing = (id = "ST-045", st = "review") => `---
id: ${id}
title: The refund feature works as a whole
type: feature-check
feature: order-refunds
priority: must
risk: medium
depends_on: []
status: ${st}
---

## Task
Check the whole feature.

## Acceptance Criteria

Scenario: A partly refunded order can be refunded in full later
  Given a partly refunded order
  When the clerk refunds the rest
  Then the order is closed

## Out of Scope
- none

## Open Questions
- none
`;

const file = (id) => `docs/stories/${id}-story.md`;

function project(files, { spec = interactions("- ST-041, ST-044 · HS-12 – A partial refund leaves the order open.") } = {}) {
  const dir = repo();
  write(dir, "docs/domain/events.yaml", MODEL);
  if (spec !== null) write(dir, SPEC_FILE, spec);
  for (const [id, text] of Object.entries(files)) write(dir, file(id), text);
  return dir;
}

const GOOD = { "ST-041": task("ST-041"), "ST-044": task("ST-044", { deps: ["ST-041"], body: "HS-12 is settled." }), "ST-045": closing() };

test("a fine feature lints green, as a file and in the whole backlog", () => {
  const dir = project(GOOD);
  const one = lint(dir, SPEC_FILE);
  assert.equal(one.code, 0, one.out);
  assert.match(one.out, /Spec linter OK – docs\/features\/order-refunds\.md/);
  assert.equal(validate(dir).code, 0, validate(dir).out);
});

test("pending findings are warnings while every story is draft or review, errors from the first story on", () => {
  const files = { ...GOOD, "ST-044": task("ST-044", { body: "HS-12 is settled." }) };
  const dir = project(files);
  const soft = validate(dir);
  assert.equal(soft.code, 0, soft.out);
  assert.match(soft.out, /WARNING  docs\/features\/order-refunds\.md: line 16: ST-041 and ST-044 interact \(HS-12\)/);

  write(dir, file("ST-041"), task("ST-041", { status: "ready-for-human-review" }));
  const hard = validate(dir);
  assert.equal(hard.code, 1);
  assert.match(hard.out, /ERROR    docs\/features\/order-refunds\.md: line 16: ST-041 and ST-044 interact/);
  assert.equal(lint(dir, SPEC_FILE).code, 1);
  assert.equal(lint(dir, "ST-041").code, 0, "the finding belongs to the spec, not to the story");
});

test("a story does not leave review while a pending finding is open, and goes when it is settled", () => {
  const dir = project({ ...GOOD, "ST-044": task("ST-044", { body: "HS-12 is settled." }) });
  const refused = status(dir, "ST-041", "ready-for-human-review");
  assert.equal(refused.code, 1);
  assert.match(refused.out, /feature order-refunds: line 16: ST-041 and ST-044 interact \(HS-12\): one must depend on the other/);
  const bulk = status(dir, "--feature", "order-refunds", "ready-for-human-review");
  assert.equal(bulk.code, 1);
  assert.match(bulk.out, /ST-041 stays 'review'/);

  write(dir, file("ST-044"), task("ST-044", { deps: ["ST-041"], body: "HS-12 is settled." }));
  assert.equal(status(dir, "--feature", "order-refunds", "ready-for-human-review").code, 0);
  const ready = status(dir, "--feature", "order-refunds", "ready");
  assert.equal(ready.code, 0, ready.out);
});

test("each of P1, P3 and P4 refuses the approval and names the reason", () => {
  const noClosing = project({ "ST-041": GOOD["ST-041"], "ST-044": GOOD["ST-044"] });
  assert.match(status(noClosing, "ST-041", "ready-for-human-review").out, /no closing story/);

  const silent = project({ ...GOOD, "ST-044": task("ST-044", { deps: ["ST-041"] }) });
  assert.match(status(silent, "ST-044", "ready-for-human-review").out, /ST-044 builds the interaction \(HS-12\) but its file does not name HS-12/);

  const open = project(GOOD, { spec: interactions("- ST-041, ST-044 · HS-13 – Who pays the fee?") });
  write(open, file("ST-044"), task("ST-044", { deps: ["ST-041"], body: "HS-13" }));
  assert.match(status(open, "ST-041", "ready-for-human-review").out, /settle HS-13 first/);
});

test("an error of the spec refuses the approval too", () => {
  const dir = project(GOOD, { spec: interactions("- ST-041, ST-099 · HS-12 – A story that is not there.") });
  assert.match(status(dir, "ST-041", "ready-for-human-review").out, /ST-099 does not exist/);
});

test("a project with features and no docs/features/ gets warnings at most", () => {
  const { "ST-045": _closing, ...open } = GOOD;
  const dir = project(open, { spec: null });
  const r = validate(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /WARNING  docs\/features\/order-refunds\.md: the feature 'order-refunds' has 2 stories in draft or review and no spec/);
  write(dir, file("ST-041"), task("ST-041", { status: "ready" }));
  assert.equal(validate(dir).code, 0);
  assert.equal(status(dir, "ST-044", "ready-for-human-review").code, 0);
});

test("a closing story without a readable spec is an error on the story; the warning only comes in a run over all stories", () => {
  const dir = project({ "ST-045": closing() }, { spec: null });
  const r = lint(dir, "ST-045");
  assert.equal(r.code, 1);
  assert.match(r.out, /ERROR    docs\/stories\/ST-045-story\.md: its feature spec docs\/features\/order-refunds\.md is missing or cannot be read/);
  write(dir, SPEC_FILE, "not a spec\n");
  assert.equal(lint(dir, "ST-045").code, 1);
  write(dir, SPEC_FILE, interactions());
  assert.equal(lint(dir, "ST-045").code, 0);
  assert.equal(lint(dir, "docs/stories/ST-045-story.md").code, 0);
});

test("the late story is reported on its own file, and a story of the feature does not block a superseded one", () => {
  const dir = project({ ...GOOD, "ST-045": closing("ST-045", "in-progress"), "ST-050": task("ST-050", { status: "draft" }) }, { spec: interactions() });
  const r = lint(dir, "ST-050");
  assert.equal(r.code, 1);
  assert.match(r.out, /ST-050-story\.md: the feature is closed – this story belongs to a new feature/);
  assert.equal(lint(dir, SPEC_FILE).code, 0, "the spec file itself is fine");
  assert.equal(validate(dir).code, 1);
  write(dir, file("ST-050"), task("ST-050", { status: "superseded" }));
  write(dir, file("ST-041"), task("ST-041", { status: "done" }));
  write(dir, file("ST-044"), task("ST-044", { status: "done", deps: ["ST-041"] }));
  assert.equal(lint(dir, "ST-050").code, 0);
});

test("a closed feature stays green when a rule leaves the model; an edit of its file is refused by the hook", () => {
  const dir = project(
    { "ST-041": task("ST-041", { status: "done" }), "ST-044": task("ST-044", { status: "done", deps: ["ST-041"], body: "HS-12" }), "ST-045": closing("ST-045", "done") },
  );
  const git = (...args) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  assert.equal(git("commit", "-q", "-m", "closed").status, 0);

  write(dir, "docs/domain/events.yaml", MODEL.replace(/hotspots:[\s\S]*$/, ""));
  const gone = validate(dir);
  assert.equal(gone.code, 0, gone.out);
  assert.equal(hook(dir, SPEC_FILE).code, 0, "the file is unchanged");

  write(dir, SPEC_FILE, `${readFileSync(join(dir, SPEC_FILE), "utf8")}\n- ST-041, ST-044 · temporary – A late thought.\n`);
  const blocked = hook(dir, SPEC_FILE);
  assert.equal(blocked.code, 2);
  assert.match(blocked.out, /the feature is closed – its spec is final; capture the change as a new feature/);
});

test("the hook checks a spec file that is written, and skips README and files that start with _", () => {
  const dir = project(GOOD);
  assert.equal(hook(dir, SPEC_FILE).code, 0);
  write(dir, SPEC_FILE, interactions("- ST-041, ST-099 · HS-12 – A story that is not there."));
  const r = hook(dir, SPEC_FILE);
  assert.equal(r.code, 2);
  assert.match(r.out, /ST-099 does not exist/);
  write(dir, "docs/features/_draft.md", "nothing");
  assert.equal(hook(dir, "docs/features/_draft.md").code, 0);
  assert.equal(hook(dir, "docs/features/README.md").code, 0);
  write(dir, "docs/features/broken.md", "nothing");
  assert.equal(validate(dir).code, 1, "a file that is no spec is an error in a run over all stories");
});

test("a spec file whose name is no slug is an error in the linter, the backlog run and the hook, not a silent pass", () => {
  const dir = project(GOOD);
  for (const name of ["Order-Refunds", "order_refunds"]) {
    const path = `docs/features/${name}.md`;
    write(dir, path, interactions("- none"));
    for (const r of [lint(dir, path), validate(dir), hook(dir, path)]) {
      assert.notEqual(r.code, 0, r.out);
      assert.ok(r.out.includes(`the file name '${name}.md' must be lowercase kebab-case`), r.out);
    }
    rmSync(join(dir, path));
  }
  assert.equal(lint(dir, "docs/features/README.md").code, 0);
});

test("a fresh install seeds docs/features/README.md and the template ships", () => {
  const dir = repo();
  const readme = readFileSync(join(dir, "docs", "features", "README.md"), "utf8");
  assert.ok(readme.split("\n").length <= 26);
  assert.match(readFileSync(join(dir, ".claude", "skills", "user-stories", "templates", "feature-template.md"), "utf8"), /## Interactions/);
  assert.equal(validate(dir).code, 0, "the README is no spec");
});

test("the feature specs are protected from the builder", () => {
  assert.equal(isProtected("docs/features/order-refunds.md", []), true);
  assert.equal(isProtected("docs/stories/ST-001-x.md", []), false);
  const agent = (path) => readFileSync(resolve(here, "..", path), "utf8");
  assert.match(agent(".opencode/agents/story-worker.md"), /resource: docs\/features\/\*\n\s+effect: deny/);
  // The builder of a run may write one – in a commit of its own, which the orchestrator sets aside for the user.
  assert.doesNotMatch(agent(".opencode/agents/story-builder.md"), /docs\/features/);
  assert.match(agent(".claude/agents/story-worker.md"), /path-guard\.ts" --deny [^']*docs\/features\//);
});
