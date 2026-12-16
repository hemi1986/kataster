import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = resolve(here, "..", ".claude", "node_modules", "yaml");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-spec-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const result = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  // The scripts need the `yaml` runtime dependency; the installer normally runs `npm install --prefix .claude`.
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

const lint = (dir, args = []) => node(dir, "user-stories/scripts/lint-story.ts", args);
const status = (dir, id, to) => node(dir, "implement/scripts/story-status.ts", [id, to]);
const validateEvents = (dir) => node(dir, "event-storming/scripts/validate-events.ts");
const renderEvents = (dir) => node(dir, "event-storming/scripts/render-event-storming.ts");

const events = `version: 1
domain: demo
actors:
  - id: ACT-Customer
    name: Customer
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Taking orders.
  - id: BC-Billing
    name: Billing
    purpose: Invoices.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
  - id: AGG-Invoice
    name: Invoice
    context: BC-Billing
events:
  - id: EVT-OrderPlaced
    name: Order placed
    aggregate: AGG-Order
  - id: EVT-InvoiceIssued
    name: Invoice issued
    aggregate: AGG-Invoice
commands:
  - id: CMD-PlaceOrder
    name: Place order
    actor: ACT-Customer
    aggregate: AGG-Order
    produces: [EVT-OrderPlaced]
  - id: CMD-IssueInvoice
    name: Issue invoice
    aggregate: AGG-Invoice
    produces: [EVT-InvoiceIssued]
`;

function eventsWithAggregateStatus(status, evidence = false) {
  return events.replace(
    "  - id: AGG-Order\n    name: Order\n    context: BC-Order\n",
    "  - id: AGG-Order\n    name: Order\n    context: BC-Order\n" +
      `    status: ${status}\n` +
      (evidence ? "    evidence:\n      - orders table (db/schema.sql:12)\n" : ""),
  );
}

const scenarios = (n) =>
  Array.from({ length: n }, (_, i) => `Scenario: Case ${i + 1}\n  Given a cart\n  When the order is placed\n  Then it is recorded\n`).join("\n");

function story(body, extra = "") {
  return `---
id: ST-001
title: Place an order
type: domain
context: BC-Order
aggregate: AGG-Order
command: CMD-PlaceOrder
priority: should
events: [EVT-OrderPlaced]
depends_on: []
status: review
${extra}---

## Story
As a customer, I want to place an order, so that I get the goods.

## Context
A valid cart.

## Acceptance Criteria

${body}
`;
}

function setup(storyText) {
  const dir = repo();
  write(dir, "docs/domain/events.yaml", events);
  write(dir, "docs/stories/ST-001-place-order.md", storyText);
  return dir;
}

test("a domain story with one command and two scenarios passes the spec linter", () => {
  const dir = setup(story(scenarios(2)));
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Spec linter OK/);
});

test("domain stories must name exactly one aggregate and command", () => {
  const dir = setup(story(scenarios(2)).replace("aggregate: AGG-Order\ncommand: CMD-PlaceOrder\n", ""));
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /needs exactly one aggregate/);
  assert.match(result.out, /needs exactly one command/);
});

test("the command must belong to the stated aggregate and its events must match", () => {
  const dir = setup(
    story(scenarios(2))
      .replace("aggregate: AGG-Order", "aggregate: AGG-Invoice")
      .replace("events: [EVT-OrderPlaced]", "events: [EVT-InvoiceIssued]"),
  );
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /belongs to aggregate 'AGG-Order', not 'AGG-Invoice'/);
});

test("linked events must be exactly what the command produces", () => {
  const dir = setup(story(scenarios(2)).replace("events: [EVT-OrderPlaced]", "events: [EVT-InvoiceIssued]"));
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /events must be exactly what command 'CMD-PlaceOrder' produces/);
});

test("at most four scenarios per domain story", () => {
  const dir = setup(story(scenarios(5)));
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /at most 4/);
});

test("every Gherkin scenario needs Given, When and Then", () => {
  const dir = setup(story("Scenario: Missing given\n  When the order is placed\n  Then it is recorded\n\nScenario: Missing then\n  Given a cart\n  When the order is placed\n"));
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /scenario 1: Given required/);
  assert.match(result.out, /scenario 2: Then required/);
});

test("chore and task stories take the fast lane without aggregate or command", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/stories/ST-002-bump.md", `---
id: ST-002
title: Bump a dependency
type: chore
priority: should
labels: [feature:tooling]
status: review
---

## Task
Upgrade the test runner.

## Acceptance Criteria
- [ ] The lockfile is updated
- [ ] The test suite is green
`);
  const result = lint(dir, ["ST-002"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Spec linter OK/);
});

test("the linter gate blocks ready-for-human-review, and ready needs the human step", () => {
  const dir = setup(story(scenarios(5)));
  const blocked = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(blocked.code, 1, blocked.out);
  assert.match(blocked.out, /at most 4/);

  write(dir, "docs/stories/ST-001-place-order.md", story(scenarios(2)));
  const green = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(green.code, 0, green.out);
  assert.match(green.out, /review → ready-for-human-review/);

  const shortcut = status(dir, "ST-001", "ready");
  assert.equal(shortcut.code, 0, shortcut.out);
  assert.match(readFileSync(join(dir, "docs/stories/ST-001-place-order.md"), "utf8"), /^status: ready$/m);
});

test("ready cannot be reached from review in one step", () => {
  const dir = setup(story(scenarios(2)));
  const result = status(dir, "ST-001", "ready");
  assert.equal(result.code, 1);
  assert.match(result.out, /needs 'ready-for-human-review' first/);
});

test("kataster lint-story delegates to the installed linter", () => {
  const dir = setup(story(scenarios(2)));
  const ok = spawnSync(process.execPath, [cli, "lint-story", "ST-001"], { cwd: dir, encoding: "utf8" });
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
  assert.match(ok.stdout, /Spec linter OK/);

  write(dir, "docs/stories/ST-001-place-order.md", story(scenarios(5)));
  const bad = spawnSync(process.execPath, [cli, "lint-story", "ST-001"], { cwd: dir, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(`${bad.stdout}${bad.stderr}`, /at most 4/);
});

test("a missing aggregate status means target and keeps existing projects green", () => {
  const dir = setup(story(scenarios(2)));
  assert.equal(validateEvents(dir).code, 0);
  const rendered = renderEvents(dir);
  assert.equal(rendered.code, 0, rendered.out);
  assert.match(readFileSync(join(dir, "docs/domain/event-storming.md"), "utf8"), /\| target \|/);
});

test("as-is aggregates are accepted when they carry evidence", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/domain/events.yaml", eventsWithAggregateStatus("as-is", true));
  const validated = validateEvents(dir);
  assert.equal(validated.code, 0, validated.out);
  const result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /Spec linter OK/);
});

test("as-is aggregates without evidence fail validation", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/domain/events.yaml", eventsWithAggregateStatus("as-is"));
  const validated = validateEvents(dir);
  assert.equal(validated.code, 1);
  assert.match(validated.out, /status 'as-is' needs evidence/);
  assert.match(validated.out, /AGG-Order/);
});

test("an unknown aggregate status is a schema error", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/domain/events.yaml", eventsWithAggregateStatus("half-done", true));
  const validated = validateEvents(dir);
  assert.equal(validated.code, 1);
  assert.match(validated.out, /not allowed/);
});

test("an unresolved aggregate cannot leave review", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/domain/events.yaml", eventsWithAggregateStatus("unresolved"));
  const review = lint(dir, ["ST-001"]);
  assert.equal(review.code, 0, review.out);
  assert.match(review.out, /is unresolved/);

  const blocked = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(blocked.code, 1, blocked.out);
  assert.match(blocked.out, /is unresolved/);
  assert.match(readFileSync(join(dir, "docs/stories/ST-001-place-order.md"), "utf8"), /^status: review$/m);
});

test("an unresolved aggregate without a hotspot warns; with one it stays quiet", () => {
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/domain/events.yaml", eventsWithAggregateStatus("unresolved"));
  const without = validateEvents(dir);
  assert.equal(without.code, 0, without.out);
  assert.match(without.out, /without an open hotspot/);

  write(
    dir,
    "docs/domain/events.yaml",
    `${eventsWithAggregateStatus("unresolved")}hotspots:
  - id: HS-1
    question: Is the order its own consistency boundary?
    refs: [AGG-Order]
    status: open
`,
  );
  const withHotspot = validateEvents(dir);
  assert.equal(withHotspot.code, 0, withHotspot.out);
  assert.doesNotMatch(withHotspot.out, /without an open hotspot/);
});

test("legacy type: story stays valid on upgrade, with warnings instead of errors", () => {
  const legacy = `---
id: ST-003
title: Legacy order story
type: story
context: BC-Order
priority: should
events: [EVT-OrderPlaced]
depends_on: []
status: review
---

## Story
As a customer, I want to place an order, so that I get the goods.

## Acceptance Criteria

${scenarios(5)}
`;
  const dir = setup(story(scenarios(2)));
  write(dir, "docs/stories/ST-003-legacy.md", legacy);
  const result = lint(dir, ["ST-003"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /legacy name of 'domain'/);
  assert.match(result.out, /at most 4/);
});

test("a high-risk story without sources warns in the linter and blocks the transition", () => {
  const dir = setup(story(scenarios(2), "risk: high\n"));
  const linted = lint(dir, ["ST-001"]);
  assert.equal(linted.code, 0, linted.out);
  assert.match(linted.out, /risk 'high' requires at least one 'sources:' entry before ready-for-human-review/);

  const blocked = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(blocked.code, 1, blocked.out);
  assert.match(blocked.out, /risk 'high' requires at least one 'sources:' entry/);
  assert.match(readFileSync(join(dir, "docs/stories/ST-001-place-order.md"), "utf8"), /^status: review$/m);
});

test("a high-risk story with a web source passes the research gate", () => {
  const dir = setup(story(scenarios(2), "risk: high\nsources: [https://example.com/spec]\n"));
  const linted = lint(dir, ["ST-001"]);
  assert.equal(linted.code, 0, linted.out);
  assert.doesNotMatch(linted.out, /requires at least one 'sources:'/);

  const passed = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(passed.code, 0, passed.out);
  assert.match(passed.out, /review → ready-for-human-review/);
});

test("an existing ready high-risk story without sources stays green and is not gated retroactively", () => {
  const dir = setup(story(scenarios(2), "risk: high\n").replace("status: review", "status: ready"));
  const linted = lint(dir, ["ST-001"]);
  assert.equal(linted.code, 0, linted.out);
  assert.doesNotMatch(linted.out, /requires at least one 'sources:'/);
});

test("the research gate matches a configured label by prefix", () => {
  const dir = setup(story(scenarios(2), "labels: [security:oauth]\n"));
  const linted = lint(dir, ["ST-001"]);
  assert.equal(linted.code, 0, linted.out);
  assert.match(linted.out, /label 'security:oauth' requires at least one 'sources:' entry/);

  const blocked = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(blocked.code, 1, blocked.out);
  assert.match(blocked.out, /label 'security:oauth' requires at least one 'sources:' entry/);
});

test("a missing local research file warns and does not satisfy the gate", () => {
  const dir = setup(story(scenarios(2), "risk: high\nsources: [docs/research/missing.md]\n"));
  const linted = lint(dir, ["ST-001"]);
  assert.equal(linted.code, 0, linted.out);
  assert.match(linted.out, /research source 'docs\/research\/missing\.md' does not exist/);

  const blocked = status(dir, "ST-001", "ready-for-human-review");
  assert.equal(blocked.code, 1, blocked.out);
  assert.match(blocked.out, /no resolvable source/);
  assert.match(blocked.out, /docs\/research\/missing\.md/);
});

const germanStory = (sentence) =>
  story(scenarios(2)).replace("As a customer, I want to place an order, so that I get the goods.", sentence);
const profile = (dir, data) => {
  const current = JSON.parse(readFileSync(join(dir, ".claude", "project.json"), "utf8"));
  write(dir, ".claude/project.json", JSON.stringify({ ...current, ...data }, null, 2));
};

test("German artifacts accept the German story sentence, and English stays valid", () => {
  for (const sentence of [
    "Als Kunde möchte ich eine Bestellung aufgeben, damit ich die Ware bekomme.",
    "Als Kundin will ich bestellen, sodass die Ware kommt.",
    "Als Kunde möchte ich den Warenkorb absenden, um die Ware zu erhalten.",
    "As a customer, I want to place an order, so that I get the goods.",
  ]) {
    const dir = setup(germanStory(sentence));
    profile(dir, { languages: { artifacts: "de" } });
    const result = lint(dir, ["ST-001"]);
    assert.equal(result.code, 0, `${sentence}\n${result.out}`);
  }
});

test("the sentence error names the form of the artifact language", () => {
  const dir = setup(germanStory("Kunde bestellt Ware."));
  profile(dir, { languages: { artifacts: "de" } });
  const result = lint(dir, ["ST-001"]);
  assert.notEqual(result.code, 0);
  assert.match(result.out, /Als <Rolle> möchte ich <Ziel>, damit <Nutzen>/);

  const english = setup(germanStory("Als Kunde möchte ich bestellen, damit ich Ware bekomme."));
  assert.notEqual(lint(english, ["ST-001"]).code, 0, "German sentence must fail with English artifacts");
});

test("a custom sentence pattern from the profile is accepted, an invalid one is an error", () => {
  const dir = setup(germanStory("En tant que client, je veux commander, afin de recevoir la marchandise."));
  profile(dir, { languages: { artifacts: "fr" }, stories: { sentencePattern: "\\bEn tant que\\b.+?\\bje veux\\b.+?\\bafin de\\b" } });
  const ok = lint(dir, ["ST-001"]);
  assert.equal(ok.code, 0, ok.out);

  profile(dir, { languages: { artifacts: "fr" }, stories: { sentencePattern: ["(unclosed"] } });
  const broken = lint(dir, ["ST-001"]);
  assert.notEqual(broken.code, 0);
  assert.match(broken.out, /stories\.sentencePattern is not a valid regular expression/);
});

test("the linter asks for a risk while a story is written, and warns when a gate label contradicts risk: low", () => {
  const dir = setup(story(scenarios(2)));
  let result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /WARNING .*no 'risk' – it decides the review lane: low, medium or high\. Without it the story counts as medium \(full lane\)/);

  write(dir, "docs/stories/ST-001-place-order.md", story(scenarios(2), "risk: low\n"));
  result = lint(dir, ["ST-001"]);
  assert.doesNotMatch(result.out, /risk/);

  write(dir, "docs/stories/ST-001-place-order.md", story(scenarios(2), "risk: low\nlabels: [security]\nsources: [https://example.test/spec]\n"));
  result = lint(dir, ["ST-001"]);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /WARNING .*'risk: low' with label 'security' – a gated story is never low: it takes the full lane/);

  // A story that is approved or built keeps quiet: its lane is settled.
  write(dir, "docs/stories/ST-001-place-order.md", story(scenarios(2)).replace("status: review", "status: done"));
  assert.doesNotMatch(lint(dir, ["ST-001"]).out, /no 'risk'/);
});

// --------------------------------------------------------------------------
// A whole feature in one call
// --------------------------------------------------------------------------
const chore = (id, statusOf, { feature = "catalog", risk = "low", labels = "" } = {}) =>
  `---\nid: ${id}\ntitle: Catalog entry ${id}\ntype: chore\npriority: should\nstatus: ${statusOf}\nrisk: ${risk}\n${feature ? `feature: ${feature}\n` : ""}${labels}---\n\n## Task\nAdd the entry.\n\n## Acceptance Criteria\n\n- [ ] The entry is in the catalog\n`;
const bulk = (dir, ...args) => node(dir, "implement/scripts/story-status.ts", args);
const statusOf = (dir, id) => /^status: (.+)$/m.exec(readFileSync(join(dir, `docs/stories/${id}-entry.md`), "utf8"))[1];

function featureRepo() {
  const dir = repo();
  write(dir, "docs/domain/events.yaml", events);
  write(dir, "docs/stories/ST-001-entry.md", chore("ST-001", "ready-for-human-review"));
  write(dir, "docs/stories/ST-002-entry.md", chore("ST-002", "ready-for-human-review", { risk: "medium" }));
  write(dir, "docs/stories/ST-003-entry.md", chore("ST-003", "review"));
  write(dir, "docs/stories/ST-004-entry.md", chore("ST-004", "ready-for-human-review", { feature: "billing" }));
  write(dir, "docs/stories/ST-005-entry.md", chore("ST-005", "ready-for-human-review", { feature: "" }));
  return dir;
}

test("story-status --feature: one call approves every story of the feature that waits for it, and only those", () => {
  const dir = featureRepo();

  // --check is the table the user approves: nothing changes.
  const preview = bulk(dir, "--feature", "catalog", "ready", "--check");
  assert.equal(preview.code, 0, preview.out);
  assert.match(preview.out, /feature:catalog – 2 of 3 stories would go from 'ready-for-human-review' to 'ready':/);
  assert.match(preview.out, /ST-001 – Catalog entry ST-001 \[chore, risk low, fast lane\]/);
  assert.match(preview.out, /ST-002 – Catalog entry ST-002 \[chore, risk medium, light lane\]/);
  assert.match(preview.out, /Not touched: 1 review\./);
  assert.equal(statusOf(dir, "ST-001"), "ready-for-human-review");

  const r = bulk(dir, "--feature", "catalog", "ready");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /feature:catalog – 2 of 2 stories: ready-for-human-review → ready/);
  assert.deepEqual(["ST-001", "ST-002", "ST-003", "ST-004", "ST-005"].map((id) => statusOf(dir, id)), [
    "ready", "ready", "review", "ready-for-human-review", "ready-for-human-review",
  ]);
  // The backlog was rendered, once, with both stories ready.
  const backlog = readFileSync(join(dir, "docs/stories/BACKLOG.md"), "utf8");
  assert.match(backlog, /ST-001/);
  assert.match(backlog, /ST-002/);

  // Again: nothing left to move is not an error. The label form of the slug works too.
  const again = bulk(dir, "--feature", "feature:catalog", "ready");
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /no story is 'ready-for-human-review' \(2 ready, 1 review\): nothing to move/);
});

test("story-status --feature: each story passes its own gate – a refused one stays, the others move", () => {
  const dir = featureRepo();
  // A gated story without a source: the research gate refuses it, as for a single story.
  write(dir, "docs/stories/ST-002-entry.md", chore("ST-002", "ready-for-human-review", { risk: "high" }));
  const preview = bulk(dir, "--feature", "catalog", "ready", "--check");
  assert.match(preview.out, /ST-002 – .*\n {4}✗ /);
  const r = bulk(dir, "--feature", "catalog", "ready");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /feature:catalog – 1 of 2 stories: ready-for-human-review → ready/);
  assert.match(r.out, /✗ ST-002 stays 'ready-for-human-review':/);
  assert.equal(statusOf(dir, "ST-001"), "ready");
  assert.equal(statusOf(dir, "ST-002"), "ready-for-human-review");

  // The linter gate in bulk: review → ready-for-human-review.
  const lintGate = bulk(dir, "--feature", "catalog", "ready-for-human-review");
  assert.equal(lintGate.code, 0, lintGate.out);
  assert.equal(statusOf(dir, "ST-003"), "ready-for-human-review");
});

test("story-status --feature: only the two steps before engineering, and a slug that exists", () => {
  const dir = featureRepo();
  for (const to of ["done", "in-progress", "review"]) {
    const r = bulk(dir, "--feature", "catalog", to);
    assert.equal(r.code, 1, to);
    assert.match(r.out, /--feature moves a feature one step on: ready-for-human-review or ready/);
  }
  assert.match(bulk(dir, "--feature", "nope", "ready").out, /No story has 'feature: nope'/);
  assert.match(bulk(dir, "--feature").out, /--feature needs the feature's slug/);
  assert.match(bulk(dir, "ST-001", "ready", "--check").out, /--check belongs to --feature/);
  assert.match(bulk(dir, "ST-001", "ready", "--force").out, /Unknown option: --force/);
  assert.equal(statusOf(dir, "ST-001"), "ready-for-human-review");
});

test("check-scenarios: a checklist story takes plain test titles, and the error for the ID in front says so", () => {
  const dir = repo();
  write(dir, "docs/stories/ST-001-tidy.md", "---\nid: ST-001\ntitle: Tidy up\ntype: chore\npriority: should\nstatus: in-progress\n---\n\n## Task\nTidy.\n\n## Acceptance Criteria\n\n- [ ] Tidied\n");
  const check = () => node(dir, "implement/scripts/check-scenarios.ts");
  write(dir, "test/tidy.test.mjs", 'test("ST-001: it is tidy", () => {});\n');
  const named = check();
  assert.equal(named.code, 1, named.out);
  assert.match(named.out, /"ST-001: it is tidy" matches no scenario of any story – the story has a checklist and no scenarios: give the test a plain title/);
  write(dir, "test/tidy.test.mjs", 'test("it is tidy", () => {});\n');
  assert.equal(check().code, 0);
  // A story that does not exist is another mistake: no hint.
  write(dir, "test/tidy.test.mjs", 'test("ST-009: it is tidy", () => {});\n');
  const unknown = check();
  assert.equal(unknown.code, 1);
  assert.doesNotMatch(unknown.out, /checklist/);
});
