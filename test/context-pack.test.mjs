import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { glossaryPaths, invalidGlossaryPaths } from "../.claude/lib/config.ts";
import {
  adrListLines,
  dataModelBlocks,
  firstSentence,
  glossaryEntries,
  headingBlocks,
  resolvedHotspotLine,
  setHeadingLevel,
  splitHotspots,
  usedGlossaryEntries,
} from "../.claude/lib/pack.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-pack-"));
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

function setProfile(dir, patch) {
  const path = join(dir, ".claude", "project.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...patch }), "utf8");
}

const words = (text) => text.trim().split(/\s+/).filter(Boolean).length;

const pack = (dir, id = "ST-001") => {
  const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "story-context.ts"), id], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  return r.stdout;
};

const section = (out, heading) => {
  const start = out.indexOf(`## ${heading}`);
  assert.notEqual(start, -1, `no section '${heading}' in the pack`);
  const next = out.indexOf("\n## ", start + 1);
  return out.slice(start, next === -1 ? undefined : next);
};

const LONG_RESOLUTION =
  "The order is placed as a whole, never line by line, because a partly placed order cannot be paid. " +
  "The earlier idea of placing lines one at a time was dropped after the customer interviews of March, " +
  "which showed that nobody pays for half an order; the long history is in the research file.";

const EVENTS = `version: 1
domain: demo
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Taking orders.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
    status: target
  - id: AGG-OrderLine
    name: Order line
    context: BC-Order
    status: target
events:
  - id: EVT-OrderPlaced
    name: Order placed
    aggregate: AGG-Order
commands:
  - id: CMD-PlaceOrder
    name: Place order
    aggregate: AGG-Order
    produces: [EVT-OrderPlaced]
hotspots:
  - id: HS-1
    question: "Can an order be paid after it was cancelled?"
    refs: [AGG-Order]
    status: open
  - id: HS-2
    question: "Are order lines placed one by one?"
    refs: [EVT-OrderPlaced]
    status: resolved
    resolution: "${LONG_RESOLUTION}"
  - id: HS-3
    question: "Who may place an order?"
    refs: [CMD-PlaceOrder]
    status: resolved
    resolution: "Every signed-in customer."
  - id: HS-4
    question: "Unrelated question?"
    refs: [AGG-OrderLine]
    status: resolved
    resolution: "Not part of this story."
`;

const STORY = `---
id: ST-001
title: Place an order
type: domain
context: BC-Order
aggregate: AGG-Order
command: CMD-PlaceOrder
priority: should
events: [EVT-OrderPlaced]
status: review
---

## Story
As a customer, I want to place an order, so that I get the goods. See ADR 0002.

## Acceptance Criteria

Scenario: Order placed
  Given a cart
  When the order is placed
  Then it is recorded
`;

const adr = (n, slug, title, status) => [`docs/adr/${n}-${slug}.md`, `---\nstatus: ${status}\ndate: 2026-01-01\n---\n\n# ${title}\n\n## Decision\nWe decided ${n}.\n`];

function fixture() {
  const dir = repo();
  write(dir, "docs/domain/events.yaml", EVENTS);
  write(dir, "docs/stories/ST-001-place-order.md", STORY);
  for (const [path, text] of [
    adr("0001", "events", "Use events", "accepted"),
    adr("0002", "old-queue", "Use a queue", "superseded by ADR-0003"),
    adr("0003", "new-queue", "Use a log", "accepted"),
    adr("0004", "retired", "Use a cron", "rejected"),
    adr("0005", "draft", "Use a cache", "proposed"),
  ]) write(dir, path, text);
  write(
    dir,
    "docs/architecture/data-model.md",
    `# Logical data model

## Aggregates

### AGG-Order – Order
| Attribute | Type |
|---|---|
| total | Money |

\`\`\`mermaid
%% ## not a heading
stateDiagram-v2
  [*] --> Placed
\`\`\`

### AGG-OrderLine – Order line
| Attribute | Type |
|---|---|
| quantity | Count |

## Overview

Overall view.
`,
  );
  return dir;
}

test("firstSentence cuts at '. ', '; ' or the line end, and at 200 characters", () => {
  assert.equal(firstSentence("A short one. And more."), "A short one");
  assert.equal(firstSentence("Part one; part two."), "Part one");
  assert.equal(firstSentence("First line\nsecond line"), "First line");
  assert.equal(firstSentence("Only one sentence."), "Only one sentence");
  assert.equal(firstSentence("Uses e.g. a queue, then more. Next."), "Uses e.g. a queue, then more");
  assert.equal(firstSentence("Version 0.5 stays. Next."), "Version 0.5 stays");
  const long = firstSentence(`${"word ".repeat(80)}end.`);
  assert.equal(long.length, 200);
  assert.ok(long.endsWith("…"));
  assert.equal(firstSentence(""), "");
});

test("decided hotspots are one line each, open ones stay whole", () => {
  const { open, resolved } = splitHotspots([
    { id: "HS-1", question: "Q?", status: "open" },
    { id: "HS-2", question: "Q2?" },
    { id: "HS-3", question: "Q3?", status: "resolved", resolution: "Yes. Because." },
    { id: "HS-4", question: "Why not?", status: "resolved" },
  ]);
  assert.deepEqual(open.map((h) => h.id), ["HS-1", "HS-2"]);
  assert.deepEqual(resolved, ["- HS-3 – Yes", "- HS-4 – Why not? (no resolution recorded)"]);
  assert.equal(resolvedHotspotLine({ id: "HS-9", question: "x", resolution: "  " }), "- HS-9 – x (no resolution recorded)");
});

test("the ADR list keeps what binds, marks what is not accepted and names the ADRs shown in full", () => {
  const adrs = [
    { file: "0001-a.md", title: "A", status: "accepted" },
    { file: "0002-b.md", title: "B", status: "superseded by ADR-0003" },
    { file: "0003-c.md", title: "C", status: "proposed" },
    { file: "0004-d.md", title: "D", status: "rejected" },
    { file: "0005-e.md", title: "E", status: "" },
  ];
  assert.deepEqual(adrListLines(adrs, new Set(["0001-a.md"])), [
    "Files: `docs/adr/NNNN-*.md`. Not listed: 2 superseded, rejected or deprecated.",
    "",
    "- 0001 A – full text below",
    "- 0003 C (proposed)",
    "- 0005 E (no status)",
  ]);
  const named = adrListLines(adrs, new Set(["0002-b.md"])).join("\n");
  assert.match(named, /- 0002 B \(superseded by ADR-0003\) – full text below/);
  assert.match(named, /Not listed: 1 /);
  assert.doesNotMatch(adrListLines([adrs[0]], new Set()).join("\n"), /Not listed/);
});

test("headingBlocks runs to the next heading of the same level and ignores headings in code fences", () => {
  const text = "# T\n\n## A\ntext\n### A1\nsub\n## B\n```\n## fake\n```\nmore\n## C\n";
  assert.deepEqual(
    headingBlocks(text, (t) => t === "A" || t === "B").map((b) => b.text),
    ["## A\ntext\n### A1\nsub", "## B\n```\n## fake\n```\nmore"],
  );
  assert.deepEqual(headingBlocks(text, (t) => t === "A1").map((b) => b.level), [3]);
  assert.deepEqual(headingBlocks("# Only level one\n", () => true), []);
  assert.equal(setHeadingLevel("## A\n### A1\n```\n## x\n```", 3), "### A\n#### A1\n```\n## x\n```");
});

test("dataModelBlocks reads both layouts and does not take AGG-OrderLine for AGG-Order", () => {
  const level3 = "## Aggregates\n\n### AGG-Order – Order\nrows\n\n### AGG-OrderLine – Line\nother\n\n## Overview\nx\n";
  assert.deepEqual(dataModelBlocks(level3, ["AGG-Order"]), ["### AGG-Order – Order\nrows"]);
  const level2 = "## Overview\nx\n\n## Order (`AGG-Order`, context BC-Order)\n**Invariants**\n### Lifecycle\nflow\n\n## Other (`AGG-Other`)\ny\n";
  assert.deepEqual(dataModelBlocks(level2, ["AGG-Order"]), ["### Order (`AGG-Order`, context BC-Order)\n**Invariants**\n#### Lifecycle\nflow"]);
  assert.deepEqual(dataModelBlocks(level3, []), []);
  assert.deepEqual(dataModelBlocks(level3, ["AGG-Missing"]), []);
});

test("glossary entries are the terms the story uses", () => {
  const entries = glossaryEntries("# G\n\n**Order**:\nA purchase.\n_Avoid_: basket\n\n### Group\n\n**Cart**:\nItems.\n");
  assert.deepEqual(entries.map((e) => e.term), ["Order", "Cart"]);
  assert.deepEqual(usedGlossaryEntries(entries, "We place an order."), ["**Order**:\nA purchase.\n_Avoid_: basket"]);
  assert.deepEqual(usedGlossaryEntries(entries, "nothing"), []);
  assert.equal(glossaryEntries("**First**:\nAt the start.\n")[0]?.term, "First");
});

test("glossary in project.json: default, valid paths and entries that doctor reports", () => {
  assert.deepEqual(glossaryPaths({}), ["CONTEXT.md"]);
  assert.deepEqual(glossaryPaths({ glossary: [] }), ["CONTEXT.md"]);
  assert.deepEqual(glossaryPaths({ glossary: ["CONTEXT.md", "docs/glossary.md", "docs/glossary.md"] }), ["CONTEXT.md", "docs/glossary.md"]);
  assert.deepEqual(glossaryPaths({ glossary: "docs/glossary.md" }), ["docs/glossary.md"]);
  assert.deepEqual(glossaryPaths({ glossary: ["../outside.md", "/etc/passwd", "~/g.md", "C:\\g.md"] }), ["CONTEXT.md"]);
  assert.deepEqual(invalidGlossaryPaths({ glossary: ["ok.md", "../outside.md", 3] }), ["../outside.md", "3"]);
  assert.deepEqual(invalidGlossaryPaths({}), []);
});

test("story-context: an open hotspot stays whole, a decided one is a line with the first sentence of its resolution", () => {
  const dir = fixture();
  const out = pack(dir);
  const model = section(out, "Event storming model");
  const yaml = model.slice(model.indexOf("```yaml"), model.indexOf("```", model.indexOf("```yaml") + 7));
  assert.match(yaml, /id: HS-1/);
  assert.match(yaml, /Can an order be paid after it was cancelled/);
  assert.doesNotMatch(yaml, /id: HS-[234]/);
  assert.match(model, /### Resolved hotspots \(decisions\)/);
  assert.match(model, /^- HS-2 – The order is placed as a whole, never line by line, because a partly placed order cannot be paid$/m);
  assert.match(model, /^- HS-3 – Every signed-in customer$/m);
  assert.doesNotMatch(model, /customer interviews/);
  assert.match(model, /Full text: `docs\/domain\/events\.yaml`/);
  // HS-4 refers to AGG-OrderLine, which the story does not use
  assert.doesNotMatch(model, /HS-4/);
});

test("story-context: the hotspot part of a pack gets smaller, counted in words", () => {
  const dir = fixture();
  const model = section(pack(dir), "Event storming model");
  const decided = [EVENTS.match(/resolution: "(.*)"/g)[0], EVENTS.match(/resolution: "(.*)"/g)[1]].join(" ");
  const lines = model.slice(model.indexOf("### Resolved hotspots"));
  assert.ok(words(lines) < words(decided) + 40, `${words(lines)} words for the decided hotspots`);
  assert.ok(words(lines) < words(`${decided} question refs status id`.repeat(2)));
});

test("story-context: a hotspot without a resolution is quoted by its question", () => {
  const dir = fixture();
  write(dir, "docs/domain/events.yaml", EVENTS.replace(/    resolution: "Every signed-in customer\."\n/, ""));
  assert.match(pack(dir), /^- HS-3 – Who may place an order\? \(no resolution recorded\)$/m);
});

test("story-context: the ADR list drops retired ADRs unless the story names them, and counts them", () => {
  const dir = fixture();
  const out = pack(dir);
  const adrs = section(out, "ADRs");
  assert.match(adrs, /Files: `docs\/adr\/NNNN-\*\.md`\. Not listed: 1 superseded, rejected or deprecated\./);
  assert.match(adrs, /^- 0001 Use events$/m);
  assert.match(adrs, /^- 0003 Use a log$/m);
  assert.match(adrs, /^- 0005 Use a cache \(proposed\)$/m);
  assert.doesNotMatch(adrs, /0004|Use a cron/);
  // ST-001 names ADR 0002 although it is superseded: it is listed and its text follows
  assert.match(adrs, /^- 0002 Use a queue \(superseded by ADR-0003\) – full text below$/m);
  const full = out.slice(out.indexOf("## ADRs")); // the ADR text has `## Decision` headings of its own
  assert.match(full, /### 0002-old-queue\.md[\s\S]*We decided 0002\./);
  assert.doesNotMatch(full, /We decided 0001/);
});

test("story-context: a superseded ADR in its own folder reads like before the move", () => {
  const dir = fixture();
  const before = pack(dir);
  mkdirSync(join(dir, "docs/adr/superseded"));
  renameSync(join(dir, "docs/adr/0002-old-queue.md"), join(dir, "docs/adr/superseded/0002-old-queue.md"));
  assert.equal(pack(dir), before);
});

test("story-context: the data model block of the story's aggregate, in the layout of the template", () => {
  const dir = fixture();
  const data = section(pack(dir), "Data model");
  assert.match(data, /### AGG-Order – Order\n\| Attribute \| Type \|/);
  assert.match(data, /\| total \| Money \|/);
  assert.match(data, /%% ## not a heading\nstateDiagram-v2/);
  assert.doesNotMatch(data, /AGG-OrderLine|quantity|Overall view/);
});

test("story-context: a task story takes the data model blocks of the aggregates its text names", () => {
  const dir = fixture();
  write(
    dir,
    "docs/stories/ST-002-tidy.md",
    "---\nid: ST-002\ntitle: Tidy the order line\ntype: task\npriority: should\nstatus: ready\n---\n\n## Task\nRename a column of AGG-OrderLine.\n\n## Acceptance Checklist\n- [ ] done\n",
  );
  const data = section(pack(dir, "ST-002"), "Data model");
  assert.match(data, /### AGG-OrderLine – Order line/);
  assert.doesNotMatch(data, /AGG-Order – Order\b/);
});

test("story-context: a data model in the older '## Name (`AGG-…`)' layout is found as well", () => {
  const dir = fixture();
  write(dir, "docs/architecture/data-model.md", "# Model\n\n## Order (`AGG-Order`, context `BC-Order`)\n\n**Invariants**\n- one\n\n## Customer (`AGG-Customer`)\n\nx\n");
  const data = section(pack(dir), "Data model");
  assert.match(data, /### Order \(`AGG-Order`, context `BC-Order`\)\n\n\*\*Invariants\*\*/);
  assert.doesNotMatch(data, /Customer/);
});

test("story-context: a second glossary file is read when project.json lists it, not otherwise", () => {
  const dir = fixture();
  write(dir, "CONTEXT.md", "# Demo\n\nImports: docs/glossary.md\n\n## Language\n\n**Customer**:\nSomeone who orders.\n_Avoid_: client\n");
  write(dir, "docs/glossary.md", "# Product glossary\n\n**Goods**:\nWhat an order delivers.\n_Avoid_: items\n\n**Unused**:\nNever mentioned.\n");
  let out = pack(dir);
  assert.match(section(out, "Glossary"), /\*\*Customer\*\*/);
  assert.doesNotMatch(out, /\*\*Goods\*\*/, "the second file is not listed, so it is not read");
  setProfile(dir, { glossary: ["CONTEXT.md", "docs/glossary.md"] });
  out = pack(dir);
  const glossary = section(out, "Glossary");
  assert.match(glossary, /^## Glossary \(`CONTEXT\.md`, `docs\/glossary\.md`, terms used by the story\)/);
  assert.match(glossary, /\*\*Customer\*\*:\nSomeone who orders\./);
  assert.match(glossary, /\*\*Goods\*\*:\nWhat an order delivers\.\n_Avoid_: items/);
  assert.doesNotMatch(glossary, /Unused/);
});

test("check-language reads every glossary file of project.json", () => {
  const dir = fixture();
  write(dir, "CONTEXT.md", "# Demo\n\n**Customer**:\nSomeone who orders.\n");
  write(dir, "docs/glossary.md", "# Product\n\n**Visit**:\nA stay.\n_Avoid_: session\n");
  write(dir, "src/visit.ts", "export const session = 1;\n");
  const run = () =>
    spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "check-language.ts")], { cwd: dir, encoding: "utf8" });
  assert.match(run().stdout, /Glossary language OK/);
  setProfile(dir, { glossary: ["CONTEXT.md", "docs/glossary.md"] });
  assert.match(run().stdout, /src\/visit\.ts \(line 1: session\)/);
});

test("doctor: the glossary files, an entry outside the repository and an import that glossary leaves out", () => {
  const dir = fixture();
  write(dir, "CONTEXT.md", "# Demo\n\nImports: docs/glossary.md\n\n**Customer**:\nSomeone.\n");
  const doctor = () => spawnSync(process.execPath, [cli, "doctor", dir], { cwd: dir, encoding: "utf8" }).stdout;
  let out = doctor();
  assert.match(out, /✓ Glossary files {2}\(CONTEXT\.md\)/);
  assert.match(out, /! Glossary imports are listed {2}\(CONTEXT\.md imports docs\/glossary\.md, which `glossary` .* "glossary": \["CONTEXT\.md","docs\/glossary\.md"\]/);

  setProfile(dir, { glossary: ["CONTEXT.md", "docs/glossary.md"] });
  out = doctor();
  assert.match(out, /✓ Glossary files {2}\(CONTEXT\.md, docs\/glossary\.md\)/);
  assert.doesNotMatch(out, /Glossary imports are listed/);
  assert.match(out, /! Glossary files exist {2}\(docs\/glossary\.md listed in glossary but not found\)/);

  setProfile(dir, { glossary: ["../outside.md"] });
  out = doctor();
  assert.match(out, /✗ Glossary files {2}\(glossary "\.\.\/outside\.md" is not a path inside the repository – CONTEXT\.md applies\)/);
});

test("the data model template has the layout the pack reads", () => {
  const template = readFileSync(join(root, ".claude", "skills", "domain-model", "templates", "data-model.md"), "utf8");
  const installed = readFileSync(join(root, "templates", "docs", "architecture", "data-model.md"), "utf8");
  for (const text of [template, installed]) assert.match(text, /^## Aggregates$/m);
  assert.match(template, /^### AGG-… – <Aggregate name>/m);
  // a block written from the template is found by the ID in its heading
  const filled = template.replace("AGG-… – <Aggregate name>", "AGG-Order – Order");
  assert.equal(dataModelBlocks(filled, ["AGG-Order"]).length, 1);
});
