import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { featurePack, nearest, searchWords } from "../.claude/lib/query.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-q-"));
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

const EVENTS = `version: 1
domain: demo
actors:
  - id: ACT-Customer
    name: Customer
external_systems:
  - id: EXT-Payment
    name: Payment provider
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Taking orders.
  - id: BC-Billing
    name: Billing
    purpose: Charging customers.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
    status: target
    invariants:
      - An order has at least one line
      - A cancelled order cannot be paid
  - id: AGG-Invoice
    name: Invoice
    context: BC-Billing
    status: as-is
    evidence: [invoices table (db/schema.sql:4)]
events:
  - id: EVT-OrderPlaced
    name: Order placed
    aggregate: AGG-Order
    description: The customer confirmed the cart.
  - id: EVT-InvoiceIssued
    name: Invoice issued
    aggregate: AGG-Invoice
commands:
  - id: CMD-PlaceOrder
    name: Place order
    actor: ACT-Customer
    aggregate: AGG-Order
    produces: [EVT-OrderPlaced]
    rules: [The cart is not empty]
policies:
  - id: POL-InvoiceOnOrder
    name: Invoice on order
    when: [EVT-OrderPlaced]
    then: [CMD-IssueInvoice]
  - id: POL-Unrelated
    name: Unrelated
    when: [EVT-InvoiceIssued]
    then: [CMD-IssueInvoice]
read_models:
  - id: RM-OpenOrders
    name: Open orders
    fed_by: [EVT-OrderPlaced]
    used_by: [ACT-Customer]
hotspots:
  - id: HS-1
    question: "Can an order be paid after it was cancelled?"
    refs: [AGG-Order]
    status: open
  - id: HS-2
    question: "Are order lines placed one by one?"
    refs: [EVT-OrderPlaced]
    status: resolved
    resolution: "The order is placed as a whole. The long history is in the research file."
  - id: HS-3
    question: "Which tax rate applies?"
    refs: [AGG-Invoice]
    status: open
flows:
  - id: FLOW-OrderToInvoice
    name: From order to invoice
    sequence: [ACT-Customer, CMD-PlaceOrder, EVT-OrderPlaced]
`;

const story = (id, title, extra = "") => `---
id: ${id}
title: ${title}
type: chore
${extra}---

## Story
${title}.
`;

const ADR = (n, slug, title, status, decision) =>
  [`docs/adr/${n}-${slug}.md`, `---\nstatus: ${status}\ndate: 2026-01-01\n---\n\n# ${title}\n\n## Context\nWhy.\n\n## Decision\n${decision}\n\n## Consequences\nMore.\n`];

const GAP_REGISTER = `# Gap register

<!-- kataster:gap-register:begin -->
| Gap | Kind | Aggregate | As-is | Target | Evidence | Next step |
|---|---|---|---|---|---|---|
| GAP-AGG-Invoice | as-is boundary | [AGG-Invoice](events.yaml) | – | – | invoices table | Decide the target boundary |
| GAP-AGG-Legacy | unresolved boundary | [AGG-Legacy](events.yaml) | – | – | – | Grill the boundary |
<!-- kataster:gap-register:end -->

## Manual gaps

| ID | Gap |
|---|---|
| G-1 | Billing has no retry for failed payments |
| G-2 | The order export is slow |
| G-3 | Nothing about the weather |

## Decisions

- none yet
`;

const CONVENTIONS = `# Engineering conventions

## Module layout

One module per context.

## Commands and events

Commands are verbs.

### Naming

Events are past tense.

## Input and errors

Validate at the edge.
`;

function fixture() {
  const dir = repo();
  write(dir, "docs/domain/events.yaml", EVENTS);
  write(dir, "docs/stories/ST-001-place-order.md", story("ST-001", "Place an order", "status: ready\ncontext: BC-Order\nfeature: checkout\n"));
  write(dir, "docs/stories/ST-002-pay.md", story("ST-002", "Pay an invoice", "status: review\ncontext: BC-Billing\nfeature: checkout\n"));
  write(dir, "docs/stories/ST-003-old.md", story("ST-003", "Old thing", "status: done\ncontext: BC-Order\n"));
  write(dir, "docs/stories/ST-004-export.md", story("ST-004", "Export orders", "status: ready\nfeature: reports\n"));
  for (const [path, text] of [
    ADR("0001", "events", "Use events", "accepted", "We store events. Everything else follows."),
    ADR("0002", "old-queue", "Use a queue", "superseded by ADR-0003", "A queue."),
    ADR("0003", "new-queue", "Use a log", "accepted", "A log."),
  ]) write(dir, path, text);
  write(dir, "docs/domain/gap-register.md", GAP_REGISTER);
  write(dir, "docs/engineering/conventions.md", CONVENTIONS);
  write(
    dir,
    "docs/domain/context-map.md",
    "# Target context map\n\n## Contexts\n\n### BC-Order – Order\nOrder target text.\n\n### BC-Billing – Billing\nBilling target text.\n",
  );
  write(dir, "docs/domain/context-map.as-is.md", "# As-is\n\n## Contexts\n\n### BC-Billing – Billing\nBilling as-is text.\n");
  write(
    dir,
    "docs/architecture/data-model.md",
    "# Data model\n\n## Aggregates\n\n### AGG-Order – Order\n| Attribute | Type |\n|---|---|\n| total | Money |\n\n### AGG-Invoice – Invoice\n| Attribute | Type |\n|---|---|\n| amount | Money |\n",
  );
  write(
    dir,
    "CONTEXT.md",
    "# Demo\n\n## Language\n\n**Order**:\nA customer's request for goods.\n\n**Invoice**:\nThe bill for an order.\n",
  );
  write(
    dir,
    "docs/research/tax.md",
    `---\ntopic: tax\nquestion: Which tax rate applies to an invoice?\nretrieved: 2026-12-01\nexpires: 2027-12-01\n---\n\n## Finding 1\n`,
  );
  return dir;
}

const dir = fixture();

function q(args, cwd = dir) {
  const r = spawnSync(process.execPath, [join(cwd, ".claude", "skills", "domain-model", "scripts", "q.ts"), ...args], { cwd, encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

function ok(args) {
  const r = q(args);
  assert.equal(r.status, 0, `${r.out}${r.err}`);
  return r.out;
}

const json = (args) => JSON.parse(ok([...args, "--json"]));

test("q <ID>: an element with its own fields, links as 'ID – Name'", () => {
  const out = ok(["CMD-PlaceOrder"]);
  assert.match(out, /CMD-PlaceOrder – Place order \(command\)/);
  assert.match(out, /aggregate: AGG-Order – Order/);
  assert.match(out, /produces:\n\s+- EVT-OrderPlaced – Order placed/);
  assert.match(out, /actor: ACT-Customer – Customer/);
  assert.doesNotMatch(out, /invariants/, "the linked aggregate is a line, not its fields");
  assert.doesNotMatch(out, /A cancelled order cannot be paid/);
});

test("q <ID> knows every kind of element and ignores the case of an ID", () => {
  for (const id of ["EVT-OrderPlaced", "CMD-PlaceOrder", "AGG-Order", "POL-InvoiceOnOrder", "RM-OpenOrders", "ACT-Customer", "EXT-Payment", "HS-1", "BC-Order", "FLOW-OrderToInvoice"]) {
    assert.match(ok([id]), new RegExp(`## ${id} –`), id);
  }
  assert.match(ok(["evt-orderplaced"]), /EVT-OrderPlaced – Order placed/);
  assert.match(ok(["ST-001"]), /ST-001 · ready · chore · Place an order/);
});

test("an unknown ID ends with exit 2 and the three nearest IDs", () => {
  const r = q(["EVT-OrderPlacd"]);
  assert.equal(r.status, 2);
  assert.match(r.err, /Unknown ID 'EVT-OrderPlacd'/);
  assert.match(r.err, /EVT-OrderPlaced – Order placed/);
  assert.equal(r.out, "");
  assert.equal(q(["ST-999"]).status, 2);
  assert.equal(q(["aggregate", "AGG-Nope"]).status, 2);
  assert.equal(q(["context", "AGG-Order"]).status, 2, "an aggregate is no context");
  assert.equal(q(["aggregate", "BC-Order"]).status, 2);
  assert.equal(q(["adr", "0099"]).status, 2);
  assert.equal(q(["conventions", "nothing like it"]).status, 2);
});

test("nearest names the same kind of element first and at most three", () => {
  const known = ["EVT-A", "EVT-OrderPlaced", "CMD-OrderPlaced", "AGG-Order", "EVT-OrderCancelled"];
  const close = nearest("EVT-OrderPlacd", known);
  assert.equal(close.length, 3);
  assert.equal(close[0], "EVT-OrderPlaced");
});

test("q aggregate: invariants, commands, events, open hotspots whole, decided ones as a line, data model", () => {
  const out = ok(["aggregate", "AGG-Order"]);
  assert.match(out, /A cancelled order cannot be paid/);
  assert.match(out, /- CMD-PlaceOrder – Place order → EVT-OrderPlaced/);
  assert.match(out, /- EVT-OrderPlaced – Order placed/);
  assert.match(out, /Can an order be paid after it was cancelled\?/, "the open hotspot is whole");
  assert.match(out, /- HS-2 – The order is placed as a whole/, "the decided one is a line");
  assert.doesNotMatch(out, /long history/, "its resolution is cut to the first sentence");
  assert.match(out, /\| total \| Money \|/, "the data model block of this aggregate");
  assert.doesNotMatch(out, /amount/, "not the block of another aggregate");
  assert.doesNotMatch(out, /Which tax rate/, "a hotspot of another aggregate stays out");
});

test("q context: aggregates with status and invariant count, commands, events, hotspots, context maps", () => {
  const out = ok(["context", "BC-Order"]);
  assert.match(out, /- AGG-Order – Order – target – 2 invariants/);
  assert.match(out, /- CMD-PlaceOrder – Place order → EVT-OrderPlaced/);
  assert.match(out, /- EVT-OrderPlaced – Order placed/);
  assert.match(out, /Can an order be paid after it was cancelled\?/);
  assert.match(out, /1 decided hotspot: `q hotspots BC-Order --all`/);
  assert.match(out, /Order target text/);
  assert.doesNotMatch(out, /Billing target text/);
  assert.doesNotMatch(out, /AGG-Invoice|Which tax rate/);
  const billing = ok(["context", "BC-Billing"]);
  assert.match(billing, /AGG-Invoice – Invoice – as-is – 0 invariants/);
  assert.match(billing, /Billing target text/);
  assert.match(billing, /Billing as-is text/);
});

test("q hotspots: open by default, all with the decided ones as a line, per context", () => {
  const open = ok(["hotspots"]);
  assert.match(open, /HS-1/);
  assert.match(open, /HS-3/);
  assert.doesNotMatch(open, /HS-2 –/);
  assert.match(open, /1 decided – `q hotspots --all`/);
  assert.match(ok(["hotspots", "--all"]), /- HS-2 – The order is placed as a whole/);
  const billing = ok(["hotspots", "BC-Billing"]);
  assert.match(billing, /HS-3/);
  assert.doesNotMatch(billing, /HS-1/);
});

test("q term: the glossary entries whose term contains the word", () => {
  const out = ok(["term", "inv"]);
  assert.match(out, /\*\*Invoice\*\*/);
  assert.match(out, /The bill for an order/);
  assert.doesNotMatch(out, /customer's request/);
  assert.match(ok(["term", "zzz"]), /No glossary term contains 'zzz'/);
});

test("q adr: the list without retired ADRs, --all with them, one ADR short or in full", () => {
  const list = ok(["adr", "list"]);
  assert.match(list, /- 0001 Use events/);
  assert.match(list, /- 0003 Use a log/);
  assert.doesNotMatch(list, /0002/);
  assert.match(list, /Not listed: 1 superseded/);
  assert.match(ok(["adr", "list", "--all"]), /- 0002 Use a queue \(superseded by ADR-0003\)/);
  const one = ok(["adr", "0001"]);
  assert.match(one, /# 0001 Use events/);
  assert.match(one, /Status: accepted/);
  assert.match(one, /Decision: We store events/);
  assert.doesNotMatch(one, /Everything else follows/);
  assert.doesNotMatch(one, /Consequences/);
  const full = ok(["adr", "1", "--full"]);
  assert.match(full, /Everything else follows/);
  assert.match(full, /## Consequences/);
  assert.doesNotMatch(full, /^status:/m, "the frontmatter is cut off");
});

test("q adr hygiene: undecided, history in the text, broken replacements, replaced, same topic", () => {
  const project = repo();
  const hygiene = (...args) => {
    const r = q(["adr", "hygiene", ...args], project);
    assert.equal(r.status, 0, `${r.out}${r.err}`);
    return r.out;
  };
  const adr = (number, title, status, body = "Why.", date = "2026-01-01") =>
    write(project, `docs/adr/${number}-x.md`, `---\nstatus: ${status}\n${date ? `date: ${date}\n` : "date:\n"}---\n\n# ${title}\n\n${body}\n`);

  assert.equal(hygiene(), "# ADR hygiene\n\nNo ADR.\n");

  adr("0001", "Use events", "accepted");
  assert.equal(hygiene(), "# ADR hygiene\n\n1 ADRs, 1 bind (1 words). Longest: 0001 Use events (1 words)\n\nNothing to tidy.\n");

  // Undecided: oldest first, without a date last.
  adr("0002", "Pick a host", "proposed", "Why.", "");
  adr("0003", "Pick a broker", "proposed", "Why.", "2026-12-01");
  adr("0004", "Pick a mailer", "Proposed", "Why.", '"2026-11-28"');
  // History in the text: a dated heading or a change log, not one inside a code fence and not on a proposed ADR.
  adr("0010", "Keep sessions", "accepted", "Why.\n\n## Note — 2026-11-22\nMoved.\n\n### Again 2026-11-30\nMoved.");
  adr("0011", "Show an example", "accepted", "```md\n## Note — 2026-11-22\n```\n\n## Editorial changes\n- 2026-11-22: typo");
  // Broken replacements; 0012 → 0013 → 0001 is a chain and fine.
  adr("0012", "Old one", "superseded by ADR-0013");
  adr("0013", "Newer one", "superseded by ADR-0001");
  adr("0015", "No target", "superseded");
  adr("0016", "Missing target", "superseded by ADR-0099");
  adr("0017", "Undecided target", "superseded by ADR-0003");
  // Same topic: 0020 – 0021 by mentions, 0021 – 0022 by title words; 0023 and 0024 share only two.
  adr("0020", "Retry failed payments", "accepted", "See ADR-0021, ADR 0021, adr0021 and ADR-0021. ADR-0020.");
  adr("0021", "Cache budget per generation run", "accepted", "ADR-0020 once.");
  adr("0022", "Generation budget, cache 2026 size", "accepted");
  adr("0023", "Queue length limit", "accepted", "ADR-0024, ADR-0024, ADR-0024.");
  adr("0024", "Queue length alarm", "accepted");
  adr("0030", "Long story", "Accepted", "word ".repeat(1411));

  const out = hygiene();
  assert.match(out, /^# ADR hygiene\n\n17 ADRs, 9 bind \(1,\d{3} words\)\. Longest: 0030 Long story \(1,411 words\), /);
  assert.equal(out.match(/Longest: .*/)[0].split(" words), ").length, 5, "the five longest");
  assert.match(out, /## Undecided \(3\)\n\n`proposed` – only the user accepts or rejects\.\n\n- 0004 Pick a mailer – since 2026-11-28\n- 0003 Pick a broker – since 2026-12-01\n- 0002 Pick a host – no date\n/);
  assert.match(out, /## History in the text \(2\)\n\n.*\n\n- 0010 Keep sessions – "Note — 2026-11-22", "Again 2026-11-30"\n- 0011 Show an example – "Editorial changes"\n\n## Broken/);
  assert.match(out, /## Broken replacements \(3\)\n\n- 0015 No target – no replacement named\n- 0016 Missing target – ADR-0099 does not exist\n- 0017 Undecided target – ADR-0003 is proposed\n/);
  assert.match(out, /## Replaced \(2\)\n\n.*\n\n- 0012 Old one – superseded by ADR-0013\n- 0013 Newer one – superseded by ADR-0001\n/);
  assert.equal(
    out.slice(out.indexOf("## Same topic")),
    [
      "## Same topic (1 groups)",
      "",
      "Candidates, not findings – read them before proposing anything.",
      "",
      "- 0020 Retry failed payments · 0021 Cache budget per generation run · 0022 Generation budget, cache 2026 size",
      "  - 0020 names 0021 4 times",
      "  - 0021 and 0022 share: budget, cache, generation",
      "",
    ].join("\n"),
  );

  const data = JSON.parse(hygiene("--json"));
  assert.deepEqual([data.adrs, data.binding], [17, 9]);
  assert.deepEqual(data.longest[0], { number: "0030", title: "Long story", words: 1411 });
  assert.deepEqual(data.undecided[0], { number: "0004", title: "Pick a mailer", date: "2026-11-28" });
  assert.deepEqual(data.changed, [{ number: "0010", title: "Keep sessions", headings: ["Note — 2026-11-22", "Again 2026-11-30"] }, { number: "0011", title: "Show an example", headings: ["Editorial changes"] }]);
  assert.deepEqual(data.replaced.map((a) => a.number), ["0012", "0013"]);
  assert.deepEqual(data.broken[0], { number: "0015", title: "No target", status: "superseded", reason: "no replacement named" });
  assert.deepEqual(data.topics[0].members.map((m) => m.number), ["0020", "0021", "0022"]);
  assert.deepEqual(data.topics[0].pairs, [
    { a: "0020", b: "0021", mentions: { from: "0020", to: "0021", count: 4 } },
    { a: "0021", b: "0022", words: ["budget", "cache", "generation"] },
  ]);
});

test("q adr reads superseded ADRs in a folder of their own like the others", () => {
  const project = repo();
  const run = (...args) => {
    const r = q(["adr", ...args], project);
    assert.equal(r.status, 0, `${r.out}${r.err}`);
    return r.out;
  };
  const adr = (path, title, status) => write(project, `docs/adr/${path}`, `---\nstatus: ${status}\ndate: 2026-01-01\n---\n\n# ${title}\n\n## Decision\n${title}.\n`);
  adr("0002-log.md", "Use a log", "accepted");
  adr("superseded/0001-queue.md", "Use a queue", "superseded by ADR-0002");
  adr("superseded/0003-mail.md", "Send mail", "superseded by ADR-0099");

  assert.match(run("0001"), /Status: superseded by ADR-0002 · `docs\/adr\/superseded\/0001-queue\.md`/);
  assert.match(run("0002"), /`docs\/adr\/0002-log\.md`/);
  assert.match(run("list"), /Not listed: 2 superseded/);
  assert.match(run("list", "--all"), /- 0001 .*\n- 0002 .*\n- 0003 /, "by number, whatever the folder");
  assert.match(run("hygiene"), /^# ADR hygiene\n\n3 ADRs, 1 bind /);
  assert.match(run("hygiene"), /## Broken replacements \(1\)\n\n- 0003 Send mail – ADR-0099 does not exist\n/);
  assert.doesNotMatch(run("hygiene"), /Misplaced/);

  adr("superseded/0004-cache.md", "Use a cache", "accepted");
  assert.match(run("hygiene"), /## Misplaced \(1\)\n\n.*\n\n- 0004 Use a cache – accepted\n/);
});

test("q gaps: the generated rows of the context's aggregates, manual rows marked as matched by text", () => {
  const billing = ok(["gaps", "BC-Billing"]);
  assert.match(billing, /\| GAP-AGG-Invoice \|/);
  assert.match(billing, /\| Gap \| Kind \|/, "the header comes with the rows");
  assert.doesNotMatch(billing, /GAP-AGG-Legacy/);
  assert.match(billing, /\| G-1 \| Billing has no retry for failed payments \| \*\(matched by text\)\*/);
  assert.doesNotMatch(billing, /G-3/);
  const order = ok(["gaps", "BC-Order"]);
  assert.doesNotMatch(order, /GAP-AGG-Invoice/);
  assert.match(order, /G-2 \| The order export is slow/);
  const all = ok(["gaps"]);
  assert.match(all, /GAP-AGG-Legacy/);
  assert.match(all, /G-3/);
  assert.doesNotMatch(all, /matched by text/);
});

test("q stories: all but done by default, filters by status, feature, context and type", () => {
  const all = ok(["stories"]);
  assert.match(all, /ST-001 · ready · chore · Place an order/);
  assert.doesNotMatch(all, /ST-003/);
  assert.match(all, /1 done or superseded not listed/);
  assert.match(ok(["stories", "--status", "done"]), /ST-003/);
  const two = ok(["stories", "--status", "done", "--status", "review"]);
  assert.match(two, /ST-003/);
  assert.match(two, /ST-002/);
  assert.doesNotMatch(two, /ST-001/);
  const feature = ok(["stories", "--feature", "checkout"]);
  assert.match(feature, /ST-001/);
  assert.match(feature, /ST-002/);
  assert.doesNotMatch(feature, /ST-004/);
  assert.doesNotMatch(ok(["stories", "--context", "BC-Billing"]), /ST-001/);
  assert.match(ok(["stories", "--type", "chore"]), /ST-004/);
  assert.match(ok(["stories", "--feature", "none"]), /No story matches/);
});

test("q conventions: the headings, or one section with its subsections", () => {
  const headings = ok(["conventions"]);
  assert.match(headings, /- Module layout/);
  assert.match(headings, /- Commands and events\n\s+- Naming/);
  const section = ok(["conventions", "Commands and events"]);
  assert.match(section, /Commands are verbs/);
  assert.match(section, /Events are past tense/, "a subsection belongs to its section");
  assert.doesNotMatch(section, /Validate at the edge/);
  assert.match(ok(["conventions", "input"]), /Validate at the edge/, "a part of a title is enough when it is unique");
});

test("q find: hits in names, descriptions, rules, invariants, story titles, terms and ADR titles", () => {
  const out = ok(["find", "cancelled"]);
  assert.match(out, /- AGG-Order – Order – invariants/);
  assert.match(out, /- HS-1 – Can an order be paid after it was cancelled\? – question/);
  assert.match(ok(["find", "cart"]), /- EVT-OrderPlaced – Order placed – description/);
  assert.match(ok(["find", "cart"]), /- CMD-PlaceOrder – Place order – rules/);
  assert.match(ok(["find", "invoice"]), /- ST-002 – Pay an invoice – title/);
  assert.match(ok(["find", "invoice"]), /- glossary – Invoice – term/);
  assert.match(ok(["find", "events"]), /- ADR-0001 – Use events – title/);
  assert.match(ok(["find", "qwertyuiop"]), /Nothing matches/);
  assert.equal(q(["find", "of"]).status, 2, "a word of two letters is no search");
  const rows = json(["find", "order cancelled"]);
  assert.equal(rows[0].hits, 2, "more words hit first");
});

test("searchWords: three letters or more, lower case, no duplicates", () => {
  assert.deepEqual(searchWords("The Order, the order of Invoices!"), ["the", "order", "invoices"]);
  assert.deepEqual(searchWords("a of"), []);
});

test("q feature-pack: matches, the context, gaps, stories, ADRs, terms and research in one answer", () => {
  const out = ok(["feature-pack", "--find", "invoice tax"]);
  assert.match(out, /^# Feature pack – find "invoice tax"/);
  assert.match(out, /## Matches/);
  assert.match(out, /- AGG-Invoice – Invoice – name/);
  assert.match(out, /## BC-Billing – Billing/, "the context of the matches");
  assert.doesNotMatch(out, /## BC-Order/);
  assert.match(out, /Which tax rate applies\?/, "its open hotspot, whole");
  assert.match(out, /### Gaps of BC-Billing/);
  assert.match(out, /GAP-AGG-Invoice/);
  assert.match(out, /### Stories of BC-Billing[\s\S]*ST-002/);
  assert.match(out, /## ADRs[\s\S]*- 0001 Use events/);
  assert.match(out, /## Glossary[\s\S]*\*\*Invoice\*\*/);
  assert.match(out, /## Research\n\n- `docs\/research\/tax.md` – Which tax rate applies to an invoice\?/);
  assert.doesNotMatch(out, /Everything else follows/, "no ADR full text");
  assert.doesNotMatch(out, /\| amount \| Money \|/, "no data model");
  assert.match(out, /_\d+ words_\s*$/);
});

test("q feature-pack: --context and --feature name the scope; no match is said, not guessed", () => {
  const out = ok(["feature-pack", "--context", "BC-Order", "--context", "BC-Billing", "--feature", "checkout"]);
  assert.match(out, /## BC-Order – Order/);
  assert.match(out, /## BC-Billing – Billing/);
  assert.match(out, /## Feature `checkout`[\s\S]*ST-001[\s\S]*ST-002/);
  const none = ok(["feature-pack", "--find", "qwertyuiop"]);
  assert.match(none, /Nothing matches/);
  assert.match(none, /No context matched/);
  assert.match(none, /## ADRs/);
  const data = json(["feature-pack", "--find", "invoice"]);
  assert.equal(typeof data.words, "number");
  assert.ok(Array.isArray(data.contexts));
  assert.equal(q(["feature-pack", "--context", "BC-Nope"]).status, 2);
});

test("--json prints data, not Markdown; a bad option or a missing argument is exit 2", () => {
  const aggregate = json(["aggregate", "AGG-Order"]);
  assert.equal(aggregate.aggregate.id, "AGG-Order");
  assert.deepEqual(aggregate.commands, ["CMD-PlaceOrder"]);
  assert.equal(json(["CMD-PlaceOrder"]).id, "CMD-PlaceOrder");
  assert.equal(json(["stories"]).stories.length, 3);
  assert.equal(q(["--nope"]).status, 2);
  assert.equal(q([]).status, 2);
  assert.equal(q(["aggregate"]).status, 2);
  assert.equal(q(["stories", "--status"]).status, 2);
  assert.equal(q(["--help"]).status, 0);
});

test("a project without a model, stories or ADRs answers instead of crashing", () => {
  const empty = repo();
  const r = q(["stories"], empty);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /No story matches/);
  assert.equal(q(["context", "BC-Order"], empty).status, 2);
  assert.match(q(["gaps"], empty).out, /No gap register/);
  assert.match(q(["conventions"], empty).out, /- Module layout/, "the seeded template");
  assert.match(q(["adr", "list"], empty).out, /no ADR/);
});

const snapshot = (base) => {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${p} ${statSync(p).size} ${statSync(p).mtimeMs}`);
    }
  };
  walk(base);
  return out.sort().join("\n");
};

test("q is read-only: no query changes a file, and the sources hold no call that writes", () => {
  const before = snapshot(dir);
  for (const args of [["CMD-PlaceOrder"], ["context", "BC-Order"], ["adr", "list"], ["adr", "hygiene"], ["gaps"], ["stories"], ["feature", "checkout"], ["find", "order"], ["feature-pack", "--find", "order"]]) ok(args);
  assert.equal(snapshot(dir), before);
  for (const file of [".claude/lib/query.ts", ".claude/skills/domain-model/scripts/q.ts"]) {
    const source = readFileSync(join(root, file), "utf8");
    assert.doesNotMatch(source, /writeFile|appendFile|mkdirSync|rmSync|unlinkSync|renameSync|copyFile|child_process|execSync|spawn/, `${file} must not write or run anything`);
  }
});

test("q is pre-approved for both harnesses, next to the other read-only scripts", () => {
  const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
  assert.ok(settings.permissions.allow.includes("Bash(node .claude/skills/domain-model/scripts/*)"));
  assert.match(readFileSync(join(root, ".opencode", "opencode.jsonc"), "utf8"), /node \.claude\/skills\/domain-model\/scripts\/\*/);
});

test("feature-pack opens the three best contexts and names the others in one line each", () => {
  const model = {
    bounded_contexts: ["A", "B", "C", "D", "E"].map((x) => ({ id: `BC-${x}`, name: `Part ${x}`, purpose: x === "E" ? "refund" : "other" })),
    aggregates: ["A", "B", "C", "D", "E"].map((x) => ({ id: `AGG-${x}`, name: `Thing ${x}`, context: `BC-${x}`, description: x === "A" ? "refund refund" : "refund" })),
    events: [],
  };
  const data = { model, stories: [], adrs: [], glossary: [], targetMap: "", asIsMap: "", gapRegister: "", dataModel: "", conventions: "", research: [] };
  const { text, data: out } = featurePack(data, { feature: null, contexts: [], find: "refund" });
  assert.equal((text.match(/^## BC-/gm) ?? []).length, 3 + 0, "three contexts open");
  assert.match(text, /## Other contexts with matches\n\n- BC-[A-E] – Part [A-E] – `q context BC-[A-E]`\n- BC-[A-E]/);
  assert.equal(out.otherContexts.length, 2);
  const all = featurePack(data, { feature: null, contexts: ["BC-A", "BC-B", "BC-C", "BC-D"], find: null });
  assert.equal((all.text.match(/^## BC-/gm) ?? []).length, 4, "a context asked for is always opened");
  assert.doesNotMatch(all.text, /Other contexts/);
});
