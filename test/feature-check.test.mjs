import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dependenciesOf, hasScenarios, renderBacklog } from "../.claude/lib/discovery.ts";
import { planBatch } from "../.claude/lib/engineering.ts";
import { storyLane } from "../.claude/lib/lane.ts";
import { renderIssue } from "../.claude/lib/backlog.ts";
import { criteriaProblems } from "../.claude/orchestrator/gates.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = resolve(here, "..", ".claude", "node_modules", "yaml");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-feature-check-"));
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

function node(dir, script, args = []) {
  const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", script), ...args], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const lint = (dir, id) => node(dir, "user-stories/scripts/lint-story.ts", [id]);
const status = (dir, id, to) => node(dir, "implement/scripts/story-status.ts", [id, to]);
const scenarioCheck = (dir, id) => node(dir, "implement/scripts/check-scenarios.ts", id ? [id] : []);

const scenario = (n) => `Scenario: Case ${n}\n  Given a refunded order\n  When the clerk refunds the rest\n  Then the order is closed\n`;

/** A chore of the feature `order-refunds`: the cheapest story that can belong to a feature. */
function chore(id, extra = {}) {
  const { status: st = "ready", feature = "order-refunds", deps = [], labels = [] } = extra;
  return `---
id: ${id}
title: Chore ${id} of the feature
type: chore
priority: should
${feature ? `feature: ${feature}\n` : ""}depends_on: [${deps.join(", ")}]
${labels.length ? `labels: [${labels.join(", ")}]\n` : ""}status: ${st}
---

## Task
Do the thing.

## Acceptance Criteria
- [x] The thing is done
`;
}

function closing(extra = {}) {
  const { id = "ST-009", status: st = "review", feature = "order-refunds", deps = [], body, front = "", task = true } = extra;
  return `---
id: ${id}
title: The refund feature works as a whole
type: feature-check
${feature ? `feature: ${feature}\n` : ""}priority: must
risk: ${extra.risk ?? "medium"}
depends_on: [${deps.join(", ")}]
${front}status: ${st}
---

${task ? "## Task\nCheck what only the finished feature can show.\n\n" : ""}## Acceptance Criteria

${body ?? `${scenario(1)}\n${scenario(2)}`}
## Out of Scope
- none

## Open Questions
- none
`;
}

const path = (id) => `docs/stories/${id}-story.md`;

/** The smallest valid spec: a closing story needs one (rule 3.5). */
const SPEC = `---
feature: order-refunds
title: Refund an order
---

## Goal

A clerk can refund a paid order.

## Out of scope

- none

## Interactions

- none
`;

function setup(files, { spec = true } = {}) {
  const dir = repo();
  if (spec) write(dir, "docs/features/order-refunds.md", SPEC);
  for (const [id, text] of Object.entries(files)) write(dir, path(id), text);
  return dir;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lint
// ---------------------------------------------------------------------------------------------------------------------
test("a valid closing story lints green", () => {
  const dir = setup({ "ST-009": closing() });
  const r = lint(dir, "ST-009");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Spec linter OK/);
});

test("a closing story without a scenario is an error", () => {
  const r = lint(setup({ "ST-009": closing({ body: "Nothing here.\n" }) }), "ST-009");
  assert.equal(r.code, 1);
  assert.match(r.out, /at least 1 Gherkin scenario required/);
});

test("every scenario of a closing story needs Given, When and Then", () => {
  const r = lint(setup({ "ST-009": closing({ body: "Scenario: No then\n  Given a thing\n  When it runs\n" }) }), "ST-009");
  assert.equal(r.code, 1);
  assert.match(r.out, /scenario 1: Then required/);
});

test("a checklist item in a closing story is an error", () => {
  const r = lint(setup({ "ST-009": closing({ body: `${scenario(1)}\n- [ ] A note will do\n` }) }), "ST-009");
  assert.equal(r.code, 1);
  assert.match(r.out, /scenarios, not a checklist/);
});

test("a closing story needs its feature, a task section and no aggregate, command or events", () => {
  const noFeature = lint(setup({ "ST-009": closing({ feature: "" }) }), "ST-009");
  assert.equal(noFeature.code, 1);
  assert.match(noFeature.out, /needs the feature it closes/);

  const noTask = lint(setup({ "ST-009": closing({ task: false }) }), "ST-009");
  assert.equal(noTask.code, 1);
  assert.match(noTask.out, /feature-check needs a '## Task' section/);

  const dir = setup({ "ST-009": closing({ front: "aggregate: AGG-Order\ncommand: CMD-PlaceOrder\nevents: [EVT-OrderPlaced]\n" }) });
  write(
    dir,
    "docs/domain/events.yaml",
    "version: 1\ndomain: demo\nactors:\n  - id: ACT-Customer\n    name: Customer\nbounded_contexts:\n  - id: BC-Order\n    name: Order\n    purpose: Orders.\n" +
      "aggregates:\n  - id: AGG-Order\n    name: Order\n    context: BC-Order\nevents:\n  - id: EVT-OrderPlaced\n    name: Order placed\n    aggregate: AGG-Order\n" +
      "commands:\n  - id: CMD-PlaceOrder\n    name: Place order\n    actor: ACT-Customer\n    aggregate: AGG-Order\n    produces: [EVT-OrderPlaced]\n",
  );
  const named = lint(dir, "ST-009");
  assert.equal(named.code, 1);
  assert.match(named.out, /names no aggregate/);
  assert.match(named.out, /names no command/);
  assert.match(named.out, /names no events/);
});

test("more than four scenarios: a warning in draft, an error in review", () => {
  const five = Array.from({ length: 5 }, (_, i) => scenario(i + 1)).join("\n");
  const draft = lint(setup({ "ST-009": closing({ status: "draft", body: five }) }), "ST-009");
  assert.equal(draft.code, 0, draft.out);
  assert.match(draft.out, /WARNING .*5 scenarios, at most 4/);
  const review = lint(setup({ "ST-009": closing({ status: "review", body: five }) }), "ST-009");
  assert.equal(review.code, 1);
  assert.match(review.out, /ERROR .*5 scenarios, at most 4/);
  const human = lint(setup({ "ST-009": closing({ status: "ready-for-human-review", body: five }) }), "ST-009");
  assert.equal(human.code, 1);
});

test("an unknown type names the closing story among the valid ones", () => {
  const r = lint(setup({ "ST-009": closing().replace("type: feature-check", "type: epic") }), "ST-009");
  assert.equal(r.code, 1);
  assert.match(r.out, /unknown type 'epic' \(domain, chore, task, tech-task, spike, feature-check\)/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------------------------------------------------
const story = (id, meta, body = "") => ({ path: `/x/${id}.md`, meta: { id, status: "ready", type: "chore", ...meta }, body });
const mapOf = (...list) => new Map(list.map((s) => [s.meta.id, s]));

test("dependenciesOf: any other type keeps its depends_on as written", () => {
  const a = story("ST-001", { feature: "f", depends_on: ["ST-003"] });
  const all = mapOf(a, story("ST-002", { feature: "f" }), story("ST-003", {}));
  assert.deepEqual(dependenciesOf(a, all), ["ST-003"]);
});

test("dependenciesOf: a closing story depends on the open stories of its feature, in ID order, once, without itself", () => {
  const close = story("ST-005", { type: "feature-check", feature: "f", depends_on: ["ST-009", "ST-002"] });
  const all = mapOf(
    story("ST-004", { feature: "f" }),
    story("ST-002", { feature: "f" }),
    story("ST-003", { feature: "f", status: "superseded" }),
    story("ST-006", { feature: "other" }),
    story("ST-007", {}),
    story("ST-008", { type: "feature-check", feature: "f" }),
    story("ST-009", { feature: "other" }),
    close,
  );
  assert.deepEqual(dependenciesOf(close, all), ["ST-002", "ST-004", "ST-009"], "a written dependency outside the feature stays; a superseded story and a second closing story do not count");
});

test("dependenciesOf: the legacy label feature:<slug> counts like the field", () => {
  const close = story("ST-005", { type: "feature-check", feature: "f" });
  const all = mapOf(story("ST-001", { labels: ["feature:f"] }), story("ST-002", { labels: ["feature:g"] }), close);
  assert.deepEqual(dependenciesOf(close, all), ["ST-001"]);
});

test("a closing story cannot start while another story of the feature is open, and names it", () => {
  const dir = setup({ "ST-001": chore("ST-001", { status: "done" }), "ST-002": chore("ST-002"), "ST-003": chore("ST-003", { status: "draft" }), "ST-009": closing({ status: "ready" }) });
  const r = status(dir, "ST-009", "in-progress");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /depends on stories that are not done yet: ST-002, ST-003/);
});

test("a superseded story does not block the closing story", () => {
  const dir = setup({ "ST-001": chore("ST-001", { status: "done" }), "ST-002": chore("ST-002", { status: "superseded" }), "ST-009": closing({ status: "ready" }) });
  const r = status(dir, "ST-009", "in-progress");
  assert.equal(r.code, 0, r.out);
});

test("a story added to the feature later blocks the closing story without an edit to it", () => {
  const dir = setup({ "ST-001": chore("ST-001", { status: "done" }), "ST-009": closing({ status: "ready" }) });
  const before = readFileSync(join(dir, path("ST-009")), "utf8");
  write(dir, path("ST-010"), chore("ST-010", { status: "review" }));
  assert.equal(readFileSync(join(dir, path("ST-009")), "utf8"), before);
  const r = status(dir, "ST-009", "in-progress");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not done yet: ST-010/);
});

test("a story of the feature that depends on the closing story is a cycle", () => {
  const dir = setup({ "ST-001": chore("ST-001", { deps: ["ST-009"] }), "ST-009": closing() });
  const r = node(dir, "user-stories/scripts/validate-stories.ts");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /circular dependency: ST-(001 → ST-009 → ST-001|009 → ST-001 → ST-009)/);
});

test("the backlog table shows `all of <slug>` and keeps the dependencies of another feature", () => {
  const close = story("ST-005", { type: "feature-check", feature: "f", depends_on: ["ST-001", "ST-007"], priority: "must", title: "Closing story", status: "ready" });
  const all = [
    story("ST-001", { feature: "f", priority: "must", title: "First of it" }),
    story("ST-007", { feature: "g", priority: "must", title: "Of another feature" }),
    close,
  ];
  const table = renderBacklog(all, null);
  const row = table.split("\n").find((l) => l.includes("Closing story"));
  assert.match(row, /\| all of `f`, ST-007 \|$/);
});

test("a backlog push payload holds only the written depends_on", () => {
  const close = story("ST-005", { type: "feature-check", feature: "f", depends_on: [], priority: "must", title: "Closing story", status: "ready" });
  const all = mapOf(story("ST-001", { feature: "f" }), close);
  assert.deepEqual(dependenciesOf(close, all), ["ST-001"]);
  const cfg = { provider: "github", github: { repo: "", labelPrefix: "kataster" }, jira: { labelPrefix: "kataster", statusMap: {}, priorityMap: {} } };
  const payload = renderIssue(close, cfg);
  assert.match(payload.body, /depends_on: \[\]/);
  assert.doesNotMatch(payload.body, /ST-001/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Lane and batch
// ---------------------------------------------------------------------------------------------------------------------
test("storyLane gives full for every risk, and planBatch never puts a closing story into a batch", () => {
  for (const risk of ["low", "medium", "high", undefined]) assert.equal(storyLane({ type: "feature-check", risk }, null).lane, "full");
  const lead = story("ST-001", { risk: "low" });
  const close = story("ST-002", { type: "feature-check", feature: "f", risk: "low", depends_on: ["ST-001"] });
  const all = mapOf(lead, close);
  assert.deepEqual(planBatch(all, lead, null, 4).map((s) => s.meta.id), ["ST-001"]);
  assert.deepEqual(planBatch(all, close, null, 4).map((s) => s.meta.id), ["ST-002"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Scenarios need tests
// ---------------------------------------------------------------------------------------------------------------------
test("hasScenarios is true for a domain story and a closing story only", () => {
  assert.equal(hasScenarios({ type: "domain" }), true);
  assert.equal(hasScenarios({ type: "story" }), true);
  assert.equal(hasScenarios({ type: "feature-check" }), true);
  for (const type of ["chore", "task", "tech-task", "spike"]) assert.equal(hasScenarios({ type }), false);
});

const testFile = (titles) =>
  `import { test, it } from "node:test";\n${titles.map(([call, title]) => `${call}("${title}", () => {});\n`).join("")}`;

/** The titles `testTitles()` finds in a project, with the flag for a skipped one. */
function titlesOf(dir) {
  const script = `import * as e from ${JSON.stringify(join(dir, ".claude", "lib", "engineering.ts"))};\nconsole.log(JSON.stringify(e.testTitles()));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("testTitles marks it.skip, test.todo, test.fixme, xit and xtest as skipped, and a normal test as not", () => {
  const dir = repo();
  write(
    dir,
    "src/a.test.mjs",
    testFile([
      ["it.skip", "ST-001: skipped with it.skip"],
      ["test.todo", "ST-001: skipped with test.todo"],
      ["test.fixme", "ST-001: skipped with test.fixme"],
      ["xit", "ST-001: skipped with xit"],
      ["xtest", "ST-001: skipped with xtest"],
      ["it", "ST-001: runs"],
      ["test", "ST-001: also runs"],
    ]),
  );
  const found = Object.fromEntries(titlesOf(dir).map((t) => [t.title.replace("ST-001: ", ""), t.skipped]));
  assert.deepEqual(found, {
    "skipped with it.skip": true,
    "skipped with test.todo": true,
    "skipped with test.fixme": true,
    "skipped with xit": true,
    "skipped with xtest": true,
    runs: false,
    "also runs": false,
  });
});

test("done is refused while a scenario of a closing story has no test or only a skipped one", () => {
  const dir = setup({ "ST-001": chore("ST-001", { status: "done" }), "ST-009": closing({ status: "in-progress" }) });
  write(dir, "src/a.test.mjs", testFile([["it", "ST-009: Case 1"]]));
  const missing = status(dir, "ST-009", "done");
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /scenarios without a test titled 'ST-009: <scenario title>': "Case 2"/);
  assert.doesNotMatch(missing.out, /only a skipped test/);

  write(dir, "src/a.test.mjs", testFile([["it", "ST-009: Case 1"], ["it.skip", "ST-009: Case 2"]]));
  const skipped = status(dir, "ST-009", "done");
  assert.equal(skipped.code, 1, skipped.out);
  assert.match(skipped.out, /"Case 2" \(only a skipped test\)/);

  const check = scenarioCheck(dir, "ST-009");
  assert.match(check.out, /missing test \(only a skipped test\) "ST-009: Case 2"/);

  write(dir, "src/a.test.mjs", testFile([["it", "ST-009: Case 1"], ["it", "ST-009: Case 2"]]));
  const green = status(dir, "ST-009", "done");
  assert.equal(green.code, 0, green.out);
});

test("check-scenarios lists a done closing story whose scenario has only a skipped test", () => {
  const dir = setup({ "ST-009": closing({ status: "done" }) });
  write(dir, "src/a.test.mjs", testFile([["it", "ST-009: Case 1"], ["test.todo", "ST-009: Case 2"]]));
  const r = scenarioCheck(dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /ST-009: scenario without test \(only a skipped test\): "ST-009: Case 2"/);
});

test("a skipped test still counts for a domain story", () => {
  const dir = setup({ "ST-009": closing({ status: "in-progress" }) });
  write(
    dir,
    "docs/stories/ST-010-domain.md",
    `---\nid: ST-010\ntitle: A domain story\ntype: domain\npriority: should\nstatus: in-progress\n---\n\n## Story\nAs a clerk, I want to x, so that y.\n\n## Acceptance Criteria\n\n${scenario(1)}\n${scenario(2)}`,
  );
  write(dir, "src/a.test.mjs", testFile([["it.skip", "ST-010: Case 1"], ["it", "ST-010: Case 2"]]));
  const r = scenarioCheck(dir, "ST-010");
  assert.match(r.out, /ST-010: 2\/2 scenarios covered/);
});

test("gate criteria: a closing story with an untested scenario is red", () => {
  const facts = (type) => ({
    type,
    probe: { checklist: [], coverage: { covered: [], missing: ["Case 2"], skipped: [] }, testFiles: [] },
    evidence: [],
    changed: new Set(),
    readTest: () => null,
  });
  const red = criteriaProblems("ST-009", facts("feature-check"));
  assert.deepEqual(red.problems, ['scenario without a test – a test must be titled exactly "ST-009: Case 2"']);
  assert.deepEqual(criteriaProblems("ST-009", facts("chore")).problems, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Existing projects
// ---------------------------------------------------------------------------------------------------------------------
test("a project without a closing story reads its stories as before", () => {
  const dir = setup({ "ST-001": chore("ST-001", { status: "done" }), "ST-002": chore("ST-002", { deps: ["ST-001"] }) }, { spec: false });
  assert.equal(node(dir, "user-stories/scripts/validate-stories.ts").code, 0);
  assert.equal(status(dir, "ST-002", "in-progress").code, 0);
});
