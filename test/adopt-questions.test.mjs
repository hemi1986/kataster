/**
 * The questions of the adopt marathon: the store, impact and order, the document and the answers coming back – and
 * `adopt-questions.ts` merging a drafter's report in a temporary repository.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const {
  applyAnswers, classifyAnswer, consistencyErrors, impactOf, keepTyped, mergeReport, orderQuestions, parseAnswers,
  questionState, renderDocument, renderQuestion, storeErrors, talkNote,
} = await import(pathToFileURL(resolve(here, "..", ".claude", "lib", "adopt-questions.ts")).href);

const fixture = (name) => readFileSync(join(here, "fixtures", "adopt", name), "utf8").replaceAll("\r\n", "\n");
const GENERATED = "2026-12-07T21:40:12Z";
const NOW = "2026-12-08T09:00:00Z";
const DOCUMENT = fixture("questions.md");
const store = () => JSON.parse(fixture("store.json"));
const question = (s, id) => s.questions.find((q) => q.id === id);

/** The document with an answer typed into the block of each given question. */
function answered(answers, document = DOCUMENT) {
  let out = document;
  for (const [id, answer] of Object.entries(answers)) {
    const start = out.indexOf(`### ${id} `);
    const at = out.indexOf("**Answer:**", start) + "**Answer:**".length;
    assert.ok(start >= 0 && at > start, `no block for ${id}`);
    out = `${out.slice(0, at)} ${answer}${out.slice(at)}`;
  }
  return out;
}

const apply = (answers, s = store(), model = null) => applyAnswers(s, parseAnswers(answered(answers)).answers, NOW, model);

const MODEL = {
  bounded_contexts: ["BC-SharedKernel", "BC-Ordering", "BC-Billing"].map((id) => ({ id })),
  aggregates: [{ id: "AGG-Order", status: "as-is" }, { id: "AGG-Invoice", status: "as-is" }],
  commands: [{ id: "CMD-PlaceOrder" }, { id: "CMD-IssueInvoice" }],
  events: [{ id: "EVT-OrderPlaced" }, { id: "EVT-InvoiceIssued" }],
  hotspots: [{ id: "HS-12", question: "Who owns the lines?", refs: ["AGG-Order"] }, { id: "HS-17", question: "Empty invoice?" }],
};
const GLOSSARY = ["Clock", "Order", "Order line", "Invoice"].map((term) => ({ term, text: `**${term}**:\nA ${term}.` }));
const ADRS = [{ file: "0007-clock.md", title: "Clock", status: "proposed" }];
const model = (changes = {}) => ({ ...MODEL, ...changes });

test("storeErrors: the fixture is a store", () => {
  assert.deepEqual(storeErrors(store()), []);
});

test("storeErrors: shape, references and options", () => {
  const broken = (change, expected) => {
    const s = store();
    change(s);
    assert.match(storeErrors(s).join("\n"), expected);
  };
  assert.ok(storeErrors(null).length);
  broken((s) => (s.version = 2), /version: must be 1/);
  broken((s) => delete s.questions[0].answer, /required field 'answer'/);
  broken((s) => delete s.slices.order.builtOn, /slices\/order: .*'builtOn'/);
  broken((s) => (s.slices.order.slug = "orders"), /slug does not match/);
  broken((s) => (s.questions[1].id = "Q-001"), /two questions have this ID/);
  broken((s) => (s.questions[0].slice = "nope"), /unknown slice 'nope'/);
  broken((s) => (s.questions[0].options = s.questions[0].options.slice(0, 1)), /at least 2/);
  broken((s) => (s.questions[0].recommended = "C"), /is no option/);
  broken((s) => (s.questions[0].options[1].keepsDraft = true), /exactly the recommended option keeps the draft/);
  broken((s) => (s.questions[0].evidence = []), /at least 1/);
  broken((s) => (s.questions[2].after = ["Q-099"]), /after 'Q-099'/);
  broken((s) => (s.slices.order.builtOn = ["Q-099"]), /builtOn 'Q-099'/);
});

test("renderDocument equals the fixture byte for byte", () => {
  assert.equal(renderDocument(store(), null, GENERATED), DOCUMENT);
  assert.equal(renderDocument(store(), model(), GENERATED), DOCUMENT);
});

test("the example answers come back in their four forms", () => {
  const note = "we do issue zero-value invoices for free trials – does that count as \"without lines\"?";
  const { store: next, errors, warnings } = apply({ "Q-002": "ok", "Q-001": "B", "Q-004": `talk: ${note}` });
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(question(next, "Q-002").answer, { form: "accept", option: "A", text: "ok", at: NOW });
  assert.deepEqual(question(next, "Q-001").answer, { form: "option", option: "B", text: "B", at: NOW });
  assert.equal(question(next, "Q-004").answer.form, "talk");
  assert.equal(talkNote(question(next, "Q-004").answer.text), note);
  assert.equal(question(next, "Q-003").answer, null);
  assert.deepEqual(next.questions.map((q) => questionState(q, null)), ["answered", "answered", "open", "talk"]);
  assert.deepEqual(storeErrors(next), []);

  // Rendered again, the answers stand where they were typed and read the same.
  const document = renderDocument(next, null, GENERATED);
  assert.match(document, /\nopen: 3\ntalk: 1\napplied: 0\n/);
  assert.match(document, /\*\*Answer:\*\* ok\n/);
  assert.doesNotMatch(document, /answer that one first/);
  const again = applyAnswers(next, parseAnswers(document).answers, "2027-01-01T00:00:00Z");
  assert.deepEqual(again.store, next);
});

test("classifyAnswer: accept words, letters, talk and free answers", () => {
  const q = question(store(), "Q-002");
  const form = (text) => classifyAnswer(text, q)?.form;
  for (const text of ["ok", "OK", "Ok.", "yes", "Yes.", "y", "Y."]) assert.equal(form(text), "accept", text);
  for (const text of ["B", "b", "b.", "B)"]) assert.deepEqual([form(text), classifyAnswer(text, q).option], ["option", "B"], text);
  for (const text of ["talk", "Talk.", "talk: only for B2B?", "talk – later", "talk\nabout this"]) assert.equal(form(text), "talk", text);
  for (const text of ["ja", "ok, but rename it", "talking is not needed", "A and B", "yes please"]) assert.equal(form(text), "free", text);
  assert.equal(classifyAnswer("  ", q), null);
  assert.match(classifyAnswer("D", q).error, /'D' is no option \(A, B, C\)/);
  assert.equal(talkNote("talk"), "");
  assert.equal(talkNote("talk: only for B2B?"), "only for B2B?");
});

test("parseAnswers: multi-line and quoted answers, and a formatter that re-wrapped the document", () => {
  const free = "Both exist.\n\nAn Order is placed:\n```\n# not a heading\n```";
  assert.equal(parseAnswers(answered({ "Q-002": free })).answers.get("Q-002"), free);

  const quoted = DOCUMENT.replace("**Answer:**\n", "> **Answer:** ok\n> and nothing else\n");
  assert.equal(parseAnswers(quoted).answers.get("Q-002"), "ok\nand nothing else");
  const below = DOCUMENT.replace("**Answer:**\n", "**Answer:**\n\n> B\n\n* * *\n");
  assert.equal(parseAnswers(below).answers.get("Q-002"), "B");

  const rewrapped = answered({ "Q-002": "ok", "Q-001": "B" })
    .replaceAll("\n", "\r\n")
    .replace("is it one concept, and which is the domain word?", "what do we\r\nanswer: is it one concept?")
    .replace("**Answer:** B", "__Note__\r\n\r\n**Answer**:   B")
    .replace(/\r\n- \*\*A\*\*/g, "\r\n\r\n* **A**");
  const { answers, errors } = parseAnswers(rewrapped);
  assert.deepEqual(errors, []);
  assert.deepEqual([...answers], [["Q-002", "ok"], ["Q-003", ""], ["Q-001", "B"], ["Q-004", ""]]);

  assert.equal(parseAnswers("### Q-001\n\nanswer: b\n").answers.get("Q-001"), "b");
});

test("parseAnswers needs nothing but headings and answers", () => {
  const bare = answered({ "Q-002": "ok", "Q-003": "C", "Q-001": "B", "Q-004": "talk" })
    .split("\n")
    .filter((line) => /^### Q-|^\*\*Answer/.test(line))
    .join("\n");
  assert.deepEqual([...parseAnswers(bare).answers], [["Q-002", "ok"], ["Q-003", "C"], ["Q-001", "B"], ["Q-004", "talk"]]);
});

test("parseAnswers and applyAnswers: what is refused, and the store stays as it was", () => {
  const twice = `${DOCUMENT}\n### Q-001 · term\n\n**Answer:** ok\n`;
  assert.match(parseAnswers(twice).errors.join(), /Q-001: two blocks/);
  assert.match(parseAnswers("### Q-001 · term\n\nok\n").errors.join(), /Q-001: the block has no 'Answer:' line/);

  const refused = (answers, expected) => {
    const s = store();
    const result = applyAnswers(s, answers, NOW);
    assert.match(result.errors.join("\n"), expected);
    assert.equal(result.store, s);
  };
  const all = () => parseAnswers(answered({ "Q-001": "ok" })).answers;
  refused(all().set("Q-009", "ok"), /Q-009: the store has no such question/);
  refused(all().set("Q-002", "F"), /Q-002: 'F' is no option/);
  const missing = all();
  missing.delete("Q-004");
  refused(missing, /Q-004: its block is missing/);
});

test("applyAnswers: warnings, a deleted answer, and a changed answer to an applied question", () => {
  const early = apply({ "Q-003": "ok" });
  assert.deepEqual(early.warnings, ["Q-003 is answered before Q-002 – Q-002 may reopen it"]);

  const first = apply({ "Q-001": "B" }).store;
  assert.equal(question(applyAnswers(first, parseAnswers(DOCUMENT).answers, NOW).store, "Q-001").answer, null);

  question(first, "Q-001").applied = { at: NOW, commit: "4d5e6f7", changed: { ids: [], terms: [] } };
  const same = applyAnswers(first, parseAnswers(answered({ "Q-001": "B" })).answers, NOW);
  assert.deepEqual([same.warnings, question(same.store, "Q-001").recheck], [[], undefined]);

  const changed = applyAnswers(first, parseAnswers(answered({ "Q-001": "ok" })).answers, NOW);
  assert.match(changed.warnings.join(), /Q-001: the answer differs from the applied one/);
  assert.deepEqual(question(changed.store, "Q-001").recheck, ["Q-001"]);
  const document = renderDocument(changed.store, null, GENERATED);
  assert.match(document, /## To recheck\n\n### Q-001 /);
  assert.equal(parseAnswers(document).answers.get("Q-001"), "ok");
});

test("closed questions are one line each and need no block", () => {
  const s = store();
  question(s, "Q-001").answer = { form: "option", option: "B", text: "B", at: NOW };
  question(s, "Q-001").applied = { at: NOW, commit: "4d5e6f7", changed: { ids: ["AGG-Order"], terms: ["Clock"] } };
  question(s, "Q-002").withdrawn = { at: NOW, reason: "made moot by the revision" };
  const resolved = model({ hotspots: [MODEL.hotspots[0], { id: "HS-17", question: "?", status: "resolved", resolution: "A rule." }] });
  s.slices.order.revise = { because: ["Q-001"], ids: [], terms: [] };

  const document = renderDocument(s, resolved, GENERATED);
  assert.match(document, /\nopen: 1\ntalk: 0\napplied: 2\n/);
  assert.match(document, /\| `order` \| .* \| drafted, to revise \| 1 \|/);
  assert.ok(document.endsWith([
    "## Answered",
    "",
    "- Q-001 · slice `shared-kernel` – B · commit `4d5e6f7` · changed: `AGG-Order`, Clock",
    "- Q-002 · slice `order` – withdrawn: made moot by the revision",
    "- Q-004 · slice `billing` – resolved in HS-17: A rule.",
    "",
  ].join("\n")));
  const { answers, errors } = parseAnswers(document);
  assert.deepEqual([[...answers.keys()], errors], [["Q-003"], []]);
  assert.deepEqual(applyAnswers(s, answers, NOW, resolved).errors, []);
});

test("questionState: a question with a hotspot is as open as its hotspot", () => {
  const q = question(store(), "Q-003");
  const closed = model({ hotspots: [{ id: "HS-12", question: "?", status: "resolved" }] });
  assert.equal(questionState(q, model()), "open");
  assert.equal(questionState(q, closed), "applied");
  const applied = { ...q, answer: { form: "free", text: "x", at: NOW }, applied: { at: NOW, commit: null, changed: { ids: [], terms: [] } } };
  assert.equal(questionState(applied, model()), "answered");
  assert.equal(questionState(applied, null), "applied");
  assert.equal(questionState({ ...applied, withdrawn: { at: NOW, reason: "moot" } }, closed), "withdrawn");
});

test("still unclear: an applied keepsOpen answer closes the question and leaves its hotspot open", () => {
  const asked = apply({ "Q-003": "B" }).store;
  assert.equal(questionState(question(asked, "Q-003"), model()), "answered", "not applied yet");
  question(asked, "Q-003").applied = { at: NOW, commit: "4d5e6f7", changed: { ids: [], terms: [] } };
  assert.equal(questionState(question(asked, "Q-003"), model()), "applied");
  assert.deepEqual(consistencyErrors(asked, model(), GLOSSARY, ADRS), { errors: [], warnings: [] });
  const document = renderDocument(asked, model(), GENERATED);
  assert.match(document, /\nopen: 3\ntalk: 0\napplied: 1\n/);
  assert.match(document, /## Answered\n\n- Q-003 · slice `order` – B · /);
  assert.deepEqual(applyAnswers(asked, parseAnswers(document).answers, NOW, model()).errors, []);

  // An answer typed since is not applied: the question is open again until it is.
  const typed = structuredClone(question(asked, "Q-003"));
  typed.answer = { form: "free", text: "the order owns them", at: "2026-12-09T09:00:00Z" };
  assert.equal(questionState(typed, model()), "answered");
  typed.answer = { form: "option", option: "B", text: "b", at: "2026-12-09T09:00:00Z" };
  assert.equal(questionState(typed, model()), "answered");

  // Accepting a recommended "still unclear" does the same.
  const accepted = structuredClone(question(asked, "Q-003"));
  accepted.recommended = "B";
  accepted.answer = { form: "accept", option: "B", text: "ok", at: NOW };
  assert.equal(questionState(accepted, model()), "applied");
});

test("keepsOpen is only for a question on a hotspot", () => {
  const s = store();
  question(s, "Q-002").options[2].keepsOpen = true;
  assert.match(storeErrors(s).join("\n"), /Q-002: only a question on a hotspot has an option that leaves it open/);
  const options = [{ key: "A", answer: "a", consequence: "c", keepsDraft: true, keepsOpen: true }, { key: "B", answer: "b", consequence: "d", keepsDraft: false }];
  assert.throws(() => mergeReport(store(), "shipping", report([reportQuestion("q1", "?", { options })]), facts()), /question q1: only a question on a hotspot/);
  const anchored = report([reportQuestion("q1", "?", { options, anchor: { hotspot: "HS-30" } })]);
  assert.deepEqual(storeErrors(mergeReport(store(), "shipping", anchored, facts())), []);
});

test("impact: other slices, dependent questions, named elements", () => {
  const s = store();
  assert.deepEqual(impactOf(s, "Q-002"), { impact: 12, slices: ["billing"], questions: ["Q-003"], elements: 4 });
  assert.deepEqual(["Q-001", "Q-003", "Q-004"].map((id) => impactOf(s, id).impact), [5, 6, 2]);

  // A later slice starts to use the term: the question grows.
  s.slices["shared-kernel"].reused.terms = ["Order"];
  assert.equal(impactOf(s, "Q-002").impact, 17);

  question(s, "Q-002").affects.ids = Array.from({ length: 14 }, (_, i) => `AGG-X${i}`);
  assert.equal(impactOf(s, "Q-002").elements, 10);
  question(s, "Q-004").after = ["Q-003"];
  assert.deepEqual(impactOf(s, "Q-002").questions, ["Q-003", "Q-004"]);
});

test("order: impact, then kind, then ID, never before what it comes after – whatever the input order", () => {
  const ids = (s) => orderQuestions(s).map((q) => q.id);
  assert.deepEqual(ids(store()), ["Q-002", "Q-003", "Q-001", "Q-004"]);
  const shuffled = store();
  shuffled.questions.reverse();
  assert.deepEqual(ids(shuffled), ids(store()));

  const waits = store();
  question(waits, "Q-002").after = ["Q-004"];
  assert.deepEqual(ids(waits), ["Q-004", "Q-002", "Q-003", "Q-001"]);

  const tie = store();
  question(tie, "Q-004").affects = { ids: ["AGG-Invoice"], terms: [] };
  question(tie, "Q-001").affects = { ids: ["AGG-Invoice"], terms: [] };
  tie.slices.order.builtOn = [];
  tie.slices.billing.builtOn = [];
  tie.slices.billing.reused = { ids: [], terms: [] };
  assert.deepEqual(ids(tie).slice(-2), ["Q-004", "Q-001"], "invariant before architecture");

  const cycle = store();
  question(cycle, "Q-002").after = ["Q-003"];
  assert.deepEqual(ids(cycle).sort(), ["Q-001", "Q-002", "Q-003", "Q-004"]);
});

const reportQuestion = (key, text, extra = {}) => ({
  key, kind: "term", question: text,
  evidence: [{ ref: "src/a.ts:1" }],
  options: [{ key: "A", answer: "a", consequence: "c", keepsDraft: true }, { key: "B", answer: "b", consequence: "d", keepsDraft: false }],
  recommended: "A", affects: { ids: [], terms: [] }, anchor: {}, after: [],
  ...extra,
});
const facts = (extra = {}) => ({
  kind: "package", target: "apps/shipping", commit: "9f0a1b2", at: NOW,
  drafted: { ids: ["BC-Shipping"], terms: ["Parcel"], adrs: [], docs: [] }, reused: { ids: ["AGG-Order"], terms: [] },
  builtOn: ["Q-002"], ...extra,
});
const report = (questions, extra = {}) => ({ slice: "shipping", mode: "draft", questions, ...extra });
const own = (s) => s.questions.filter((q) => q.slice === "shipping").map((q) => [q.id, q.question, q.after]);

test("mergeReport: gives out IDs after the highest, resolves local keys, is idempotent", () => {
  const before = store();
  const asked = report([reportQuestion("q1", "First?", { after: ["q2", "Q-002"] }), reportQuestion("q2", "Second?")]);
  const merged = mergeReport(before, "shipping", asked, facts());
  assert.deepEqual(own(merged), [["Q-005", "First?", ["Q-006", "Q-002"]], ["Q-006", "Second?", []]]);
  assert.deepEqual(storeErrors(merged), []);
  assert.deepEqual(before, store(), "the input is not changed");
  assert.equal(merged.slices.shipping.status, "drafted");
  assert.equal("at" in merged.slices.shipping, false);

  question(merged, "Q-006").answer = { form: "accept", option: "A", text: "ok", at: NOW };
  assert.deepEqual(mergeReport(merged, "shipping", asked, facts()), merged);

  // The draft ran again and asks something else: the unanswered question goes, its ID is not given out again.
  const rerun = mergeReport(merged, "shipping", report([reportQuestion("q1", "Third?")]), facts());
  assert.deepEqual(own(rerun).map(([id, text]) => [id, text]), [["Q-006", "Second?"], ["Q-007", "Third?"]]);
});

test("mergeReport: a revision adds to the slice and withdraws what became moot", () => {
  const first = mergeReport(store(), "shipping", report([reportQuestion("q1", "First?")]), facts());
  first.slices.shipping.revise = { because: ["Q-002"], ids: ["AGG-Order"], terms: [] };
  const revision = report([reportQuestion("q1", "New?")], { mode: "revise", withdrawn: ["Q-005"] });
  const computed = facts({ commit: "aaaaaaa", drafted: { ids: ["EVT-Shipped"], terms: [], adrs: [], docs: [] }, reused: { ids: [], terms: [] }, builtOn: [] });
  const revised = mergeReport(first, "shipping", revision, computed);
  assert.deepEqual(question(revised, "Q-005").withdrawn, { at: NOW, reason: "made moot by the revision" });
  assert.deepEqual(revised.slices.shipping.drafted.ids, ["BC-Shipping", "EVT-Shipped"]);
  assert.deepEqual(revised.slices.shipping.reused.ids, ["AGG-Order"]);
  assert.deepEqual(revised.slices.shipping.builtOn, ["Q-002"]);
  assert.deepEqual([revised.slices.shipping.revise, revised.slices.shipping.revisions], [null, 1]);
  assert.deepEqual(mergeReport(revised, "shipping", revision, computed), revised);
});

test("findings: listed per slice at the end of the document, never asked, kept through a revision", () => {
  const found = [{ ref: "src/a.ts:3", note: "swallows the error" }];
  const first = mergeReport(store(), "shipping", report([reportQuestion("q1", "First?")], { findings: found }), facts());
  assert.deepEqual(first.slices.shipping.findings, found);
  assert.deepEqual(storeErrors(first), []);
  assert.equal("findings" in mergeReport(store(), "shipping", report([]), facts()).slices.shipping, false, "none, no field");

  first.slices.shipping.revise = { because: ["Q-002"], ids: [], terms: [] };
  const more = [...found, { ref: "commit 1a2b3c4d", note: "reverted without a reason" }];
  const revised = mergeReport(first, "shipping", report([], { mode: "revise", findings: more.slice(1) }), facts());
  assert.deepEqual(revised.slices.shipping.findings, more, "a revision adds, the draft's stay");

  const document = renderDocument(revised, null, GENERATED);
  assert.match(document, /\n- \*Findings\* at the end are what the code does wrong or untidily – for your backlog, no answer needed\.\n/);
  assert.ok(document.endsWith("## Findings\n\n### Slice `shipping`\n\n- `src/a.ts:3` – swallows the error\n- commit `1a2b3c4d` – reverted without a reason\n"));
  const bare = structuredClone(revised);
  delete bare.slices.shipping.findings;
  assert.deepEqual(parseAnswers(document).answers, parseAnswers(renderDocument(bare, null, GENERATED)).answers, "nothing in it is read back");
  assert.doesNotMatch(renderDocument(store(), null, GENERATED), /Findings/);

  const broken = structuredClone(first);
  broken.slices.shipping.findings = [{ ref: "src/a.ts:3" }];
  assert.match(storeErrors(broken).join("\n"), /note/);
});

test("mergeReport: what it refuses", () => {
  const refused = (r, expected) => assert.throws(() => mergeReport(store(), "shipping", r, facts()), expected);
  refused(report([], { slice: "other" }), /for slice 'other'/);
  refused(report([], { result: "blocked" }), /blocked – there is nothing to merge/);
  refused(report([reportQuestion("q1", "?", { kind: "opinion" })]), /question q1: kind/);
  refused(report([reportQuestion("q1", "?", { recommended: "B" })]), /keeps the draft/);
  refused(report([reportQuestion("q1", "?", { after: ["q9"] })]), /after 'q9'/);
  refused(report([reportQuestion("q1", "?"), reportQuestion("q1", "Other?")]), /same key/);
  refused(report([reportQuestion("q1", "?"), reportQuestion("q2", "?")]), /ask the same/);
  refused(report([], { mode: "revise", withdrawn: ["Q-001"] }), /'Q-001' is no question of slice 'shipping'/);
});

test("consistency: the fixture agrees with its discovery files", () => {
  assert.deepEqual(consistencyErrors(store(), model(), GLOSSARY, ADRS), { errors: [], warnings: [] });
});

test("consistency: every rule has a failing case", () => {
  const check = (change, expected) => {
    const input = { store: store(), model: structuredClone(MODEL), glossary: structuredClone(GLOSSARY), adrs: structuredClone(ADRS) };
    change(input);
    assert.match(consistencyErrors(input.store, input.model, input.glossary, input.adrs).errors.join("\n"), expected);
  };
  check((i) => i.store.questions.splice(2, 1), /slice order: HS-12 has no question/);
  check((i) => (question(i.store, "Q-002").anchor = { hotspot: "HS-12" }), /HS-12 has more than one question \(Q-002, Q-003\)/);
  for (const kind of ["boundary", "lifecycle", "invariant", "missing-behaviour"]) {
    check((i) => Object.assign(question(i.store, "Q-002"), { kind }), new RegExp(`Q-002: a ${kind} question needs a hotspot`));
  }
  check((i) => {
    i.model.aggregates[1].status = "unresolved";
  }, /slice billing: AGG-Invoice is unresolved and has no open hotspot with a question/);
  check((i) => (i.glossary[2].text += " [OPEN]"), /slice order: term 'Order line' is \[OPEN\] and has no question/);
  check((i) => delete question(i.store, "Q-001").anchor.adr, /slice shared-kernel: ADR 0007 is proposed and has no question/);
  check((i) => (question(i.store, "Q-003").anchor.hotspot = "HS-99"), /Q-003: HS-99 is not in events.yaml/);
  check((i) => question(i.store, "Q-004").affects.ids.push("AGG-Nope"), /Q-004: affected ID 'AGG-Nope' does not exist/);
  check((i) => question(i.store, "Q-004").affects.terms.push("Nope"), /Q-004: affected term 'Nope' does not exist/);
  check((i) => (question(i.store, "Q-002").anchor.term = "Nope"), /Q-002: anchor term 'Nope' does not exist/);
  check((i) => (question(i.store, "Q-001").anchor.adr = "0099"), /Q-001: there is no ADR 0099/);
});

test("consistency: warnings for a hotspot resolved elsewhere and for what an answer renamed", () => {
  const resolved = model({ hotspots: [MODEL.hotspots[0], { id: "HS-17", question: "?", status: "resolved" }] });
  assert.deepEqual(consistencyErrors(store(), resolved, GLOSSARY, ADRS), {
    errors: [],
    warnings: ["Q-004: HS-17 was resolved outside the document – its resolution is taken as the answer"],
  });

  const renamed = store();
  question(renamed, "Q-002").applied = { at: NOW, commit: "4d5e6f7", changed: { ids: ["AGG-Order"], terms: ["Order"] } };
  const after = model({ aggregates: [{ id: "AGG-Purchase", status: "as-is" }, MODEL.aggregates[1]] });
  const result = consistencyErrors(renamed, after, GLOSSARY, ADRS);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, ["Q-003: affected ID 'AGG-Order' was changed by an applied answer"]);
});

test("keepTyped: a new render holds what is typed, recorded or not, and says what it could not hold", () => {
  const typed = answered({ "Q-001": "B", "Q-003": "only for B2B", "Q-004": "talk" });
  const { view, errors } = keepTyped(store(), typed, null);
  assert.deepEqual(errors, []);
  assert.deepEqual(parseAnswers(renderDocument(view, null, GENERATED)).answers, parseAnswers(typed).answers);
  assert.equal(question(view, "Q-004").answer.form, "talk");

  const withdrawn = store();
  question(withdrawn, "Q-004").withdrawn = { at: NOW, reason: "moot" };
  assert.deepEqual(keepTyped(withdrawn, typed, null).errors, ["Q-004: the document holds an answer the store does not, and the question is closed"]);
  assert.deepEqual(keepTyped(withdrawn, DOCUMENT, null).errors, []);
  const gone = store();
  gone.questions = gone.questions.filter((q) => q.id !== "Q-003");
  assert.match(keepTyped(gone, typed, null).errors.join("\n"), /Q-003: .* the store has no such question/);
  assert.match(keepTyped(store(), DOCUMENT.replace(/^\*\*Answer:\*\*$/m, "My answer"), null).errors.join("\n"), /no 'Answer:' line/);
});

test("renderQuestion: one question as the document shows it", () => {
  const shown = renderQuestion(store(), "Q-003", null);
  assert.ok(shown.startsWith("### Q-003 · boundary · slice `order`"));
  assert.ok(shown.endsWith("**Answer:**"));
  assert.ok(DOCUMENT.includes(shown));
});

// --------------------------------------------------------------------------
// adopt-questions.ts, drafting half
// --------------------------------------------------------------------------
const root = resolve(here, "..");
const NOON = "2026-12-07T12:00:00.000Z";
const LATE = "2026-12-07T18:00:00.000Z";
const RUN = "2026-12-07";
const BRANCH = `adopt/${RUN}`;
const STORE = `docs/domain/adoption/questions-${RUN}.json`;
const PAGE = `docs/domain/adoption/questions-${RUN}.md`;

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.email=adopt@example.test", "-c", "user.name=Adopt", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const commit = (dir, message) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
};

function node(dir, args, { input, now = NOON } = {}) {
  const r = spawnSync(process.execPath, args, {
    cwd: dir, encoding: "utf8", input,
    env: { ...process.env, KATASTER_MARATHON_NOW: now, KATASTER_METRICS_NOW: now, KATASTER_MARATHON_LOCK_WAIT_MS: "300" },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
const skill = (dir, name, args, opts) => node(dir, [join(dir, ".claude", "skills", "adopt", "scripts", `${name}.ts`), ...args], opts);
const st = (dir, ...args) => skill(dir, "adopt-state", args);
const qs = (dir, ...args) => skill(dir, "adopt-questions", args);
const ok = (r) => {
  assert.equal(r.code, 0, r.out);
  return r.out;
};
const no = (r, code, pattern) => {
  assert.equal(r.code, code, r.out);
  assert.match(r.out, pattern);
  return r.out;
};
const readStore = (dir) => JSON.parse(read(dir, STORE));
const claimOf = (dir) => JSON.parse(read(dir, ".claude/state/adopt-marathon.json")).claim;

/** shared-kernel ← order ← billing, with a gap register from an earlier adoption. */
let base;
function repository() {
  if (!base) {
    base = mkdtempSync(join(tmpdir(), "kataster-adopt-questions-"));
    const manifest = (name, deps = []) => JSON.stringify({ name, dependencies: Object.fromEntries(deps.map((dep) => [dep, "workspace:*"])) });
    write(base, "package.json", JSON.stringify({ name: "shop", workspaces: ["libs/*", "apps/*"] }));
    write(base, "libs/shared-kernel/package.json", manifest("shared-kernel"));
    write(base, "libs/shared-kernel/src/clock.ts", "export const now = () => new Date();\n");
    write(base, "apps/order/package.json", manifest("order", ["shared-kernel"]));
    write(base, "apps/order/src/order.ts", "export const order = 1;\n");
    write(base, "apps/billing/package.json", manifest("billing", ["shared-kernel", "order"]));
    write(base, "apps/billing/src/invoice.ts", "export const invoice = 1;\n");
    ok(node(base, [join(root, "bin", "kataster.mjs"), "init", base, "--yes", "--no-install"]));
    mkdirSync(join(base, ".claude", "node_modules"), { recursive: true });
    cpSync(join(root, ".claude", "node_modules", "yaml"), join(base, ".claude", "node_modules", "yaml"), { recursive: true });
    ok(skill(base, "gap-register", []));
    git(base, "init", "-q", "-b", "main");
    // No background maintenance: a detached `git maintenance` moving objects while the template is copied failed CI.
    git(base, "config", "maintenance.auto", "false");
    git(base, "config", "gc.auto", "0");
    commit(base, "base");
  }
  const dir = mkdtempSync(join(tmpdir(), "kataster-adopt-questions-copy-"));
  copyRepo(base, dir);
  return dir;
}

/** A planned run with its first slice claimed and its evidence filed. */
function claimed(dir, slug = "shared-kernel") {
  if (!existsSync(join(dir, ".claude/state/adopt-marathon.json"))) {
    ok(st(dir, "start-run", "--max-slices", "2"));
    ok(skill(dir, "repo-map", []));
    commit(dir, "adopt: repository map");
    ok(st(dir, "plan"));
  }
  ok(st(dir, "claim", slug));
  for (const lens of ["structure", "language", "architecture"]) write(dir, `.kataster/adopt/${RUN}/${slug}/evidence/${lens}.md`, `# ${lens}\n`);
  ok(st(dir, "evidence", slug));
  return dir;
}

/** A write of events.yaml, with what the hook renders after it. */
function writeModel(dir, model) {
  write(dir, "docs/domain/events.yaml", `${JSON.stringify({ version: 1, domain: "shop", events: [], ...model }, null, 2)}\n`);
  ok(node(dir, [join(dir, ".claude", "hooks", "validate-docs.ts")], { input: JSON.stringify({ cwd: dir, tool_input: { file_path: "docs/domain/events.yaml" } }) }));
}

const asked = (key, kind, text, extra = {}) => ({
  key, kind, question: text, evidence: [{ ref: "libs/shared-kernel/src/clock.ts:1" }],
  options: [
    { key: "A", answer: "As drafted.", consequence: "The draft stays.", keepsDraft: true },
    { key: "B", answer: "Otherwise.", consequence: "The slice is revised.", keepsDraft: false },
  ],
  recommended: "A", affects: { ids: [], terms: [] }, anchor: {}, after: [], ...extra,
});

function fileReport(dir, slug, extra) {
  const report = {
    report: "adopt-drafter", slice: slug, mode: "draft", result: "drafted",
    drafted: { ids: [], terms: [], adrs: [], docs: [] }, hotspots: [], builtOn: [], questions: [], ...extra,
  };
  write(dir, `.kataster/adopt/${RUN}/${slug}/report.json`, JSON.stringify(report));
  return report;
}

const KERNEL_MODEL = {
  bounded_contexts: [{ id: "BC-SharedKernel", name: "Shared kernel", purpose: "What every part uses" }],
  hotspots: [{ id: "HS-1", question: "Is the clock a rule?", refs: ["BC-SharedKernel"] }],
};
const glossary = (...entries) => `# shop\n\n## Language\n\n${entries.join("\n\n")}\n`;
const CLOCK = "**Clock**:\nWhere the time comes from.";

function draftKernel(dir) {
  write(dir, "CONTEXT.md", glossary(CLOCK));
  writeModel(dir, KERNEL_MODEL);
  write(dir, "docs/adr/0007-clock.md", "---\nstatus: proposed\n---\n\n# Time is read through the clock\n");
  write(dir, "libs/shared-kernel/AGENTS.md", "# shared-kernel\n");
  return fileReport(dir, "shared-kernel", {
    drafted: { ids: ["BC-SharedKernel"], terms: ["Clock"], adrs: ["0007"], docs: ["libs/shared-kernel/AGENTS.md"] },
    hotspots: ["HS-1"],
    questions: [
      asked("q1", "term", "Is Clock the word?", { affects: { ids: [], terms: ["Clock"] }, anchor: { term: "Clock" } }),
      asked("q2", "architecture", "Is the clock a decision?", { anchor: { adr: "0007" } }),
      asked("q3", "invariant", "Is the clock a rule?", { affects: { ids: ["BC-SharedKernel"], terms: [] }, anchor: { hotspot: "HS-1" }, after: ["q1"] }),
    ],
  });
}

function draftOrder(dir) {
  write(dir, "CONTEXT.md", glossary(CLOCK, "**Order**:\nWhat a customer places, stamped by the Clock."));
  writeModel(dir, {
    bounded_contexts: [...KERNEL_MODEL.bounded_contexts, { id: "BC-Ordering", name: "Ordering", purpose: "Taking orders" }],
    aggregates: [{ id: "AGG-Order", name: "Order", context: "BC-Ordering", status: "as-is", evidence: ["apps/order/src/order.ts"] }],
    hotspots: [...KERNEL_MODEL.hotspots, { id: "HS-2", question: "Who owns the lines?", refs: ["AGG-Order"] }],
  });
  // Written after the model: the register the hook refreshed does not link it yet.
  write(dir, "docs/domain/context-map.as-is.md", "# As is\n\n## BC-Ordering – Ordering\n");
  return fileReport(dir, "order", {
    drafted: { ids: ["BC-Ordering", "AGG-Order"], terms: ["Order"], adrs: [], docs: [] },
    hotspots: ["HS-2"],
    questions: [asked("q1", "boundary", "Does an order own its lines?", { affects: { ids: ["AGG-Order"], terms: ["Order"] }, anchor: { hotspot: "HS-2" } })],
  });
}

/** Merge, the commit of the orchestrator, `slice drafted`. */
function take(dir, slug) {
  ok(qs(dir, "merge", slug));
  commit(dir, `adopt ${slug}: draft`);
  ok(st(dir, "slice", slug, "drafted"));
}

test("merge: the report becomes the store and the document, and the claim waits for its commit", () => {
  const dir = claimed(repository());
  const startCommit = claimOf(dir).startCommit;
  draftKernel(dir);
  const out = ok(qs(dir, "merge", "shared-kernel"));
  assert.match(out, /MERGED {7}shared-kernel – 3 question\(s\): Q-001, Q-002, Q-003/);
  assert.match(out, /NEXT {9}git add -A && git commit -m "adopt shared-kernel: draft"\nTHEN {9}`.*slice shared-kernel drafted`/);
  assert.equal(claimOf(dir).phase, "commit");

  const stored = readStore(dir);
  assert.deepEqual(storeErrors(stored), []);
  assert.deepEqual([stored.run, stored.branch, stored.base], [RUN, BRANCH, "main"]);
  assert.deepEqual(stored.slices["shared-kernel"], {
    kind: "package", target: "libs/shared-kernel", files: 1, layers: stored.slices["shared-kernel"].layers, commit: startCommit,
    drafted: { ids: ["BC-SharedKernel", "HS-1"], terms: ["Clock"], adrs: ["0007"], docs: ["libs/shared-kernel/AGENTS.md"] },
    reused: { ids: [], terms: [] }, builtOn: [], slug: "shared-kernel", status: "drafted", revise: null, revisions: 0,
  });
  assert.deepEqual(stored.questions[2].after, ["Q-001"]);

  const page = read(dir, PAGE);
  assert.match(page, /^---\nkataster: adopt-questions\n[^]*generated: 2026-12-07T12:00:00Z\nopen: 3\n/);
  assert.deepEqual([...parseAnswers(page).answers.keys()].sort(), ["Q-001", "Q-002", "Q-003"]);

  // Merged again, at another time: nothing changes – before the commit and after it.
  const files = () => [read(dir, STORE), read(dir, PAGE), read(dir, ".claude/state/adopt-marathon.json")];
  const first = files();
  ok(skill(dir, "adopt-questions", ["merge", "shared-kernel"], { now: LATE }));
  assert.deepEqual(files(), first);
  commit(dir, "adopt shared-kernel: draft");
  assert.match(ok(qs(dir, "merge", "shared-kernel")), /merged and committed already[^]*slice shared-kernel drafted/);
  assert.deepEqual(files(), first);

  assert.match(ok(st(dir, "slice", "shared-kernel", "drafted")), /DRAFTED {6}shared-kernel – 3 question\(s\)/);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.match(ok(st(dir, "status")), /3 of 60 unanswered/);
  assert.match(ok(qs(dir, "check")), /OK {11}3 question\(s\) of 1 slice\(s\)/);
  assert.match(ok(qs(dir, "render")), /UNCHANGED/);
  no(qs(dir, "merge", "shared-kernel"), 1, /shared-kernel is not claimed/);
});

test("a later slice: what it reused and built on, the gap register, typed answers, list and show", () => {
  const dir = claimed(repository());
  assert.match(ok(qs(dir, "list", "--open")), /^No question\./);
  draftKernel(dir);
  take(dir, "shared-kernel");
  // The user answers while the run goes on.
  write(dir, PAGE, answered({ "Q-002": "ok" }, read(dir, PAGE)));
  commit(dir, "an answer");

  claimed(dir, "order");
  assert.match(ok(qs(dir, "list", "--slice", "shared-kernel")), /Q-001 · open · term · slice shared-kernel · impact \d+\n {2}Is Clock the word\?\n {2}the draft assumes A – As drafted\.\n {2}affects terms: Clock · term Clock\n[^]*3 question\(s\)/);
  draftOrder(dir);
  const register = read(dir, "docs/domain/gap-register.md");
  assert.match(ok(qs(dir, "merge", "order")), /builds on Q-001/);
  const record = readStore(dir).slices.order;
  assert.deepEqual(record.drafted, { ids: ["BC-Ordering", "AGG-Order", "HS-2"], terms: ["Order"], adrs: [], docs: [] });
  assert.deepEqual([record.reused.terms, record.builtOn], [["Clock"], ["Q-001"]]);
  assert.notEqual(read(dir, "docs/domain/gap-register.md"), register, "the merge renders the register again");
  ok(skill(dir, "gap-register", ["--check"]));
  assert.equal(parseAnswers(read(dir, PAGE)).answers.get("Q-002"), "ok", "a typed answer stays");
  assert.equal(readStore(dir).questions[1].answer, null, "and is not recorded by a merge");
  commit(dir, "adopt order: draft");
  ok(st(dir, "slice", "order", "drafted"));
  assert.equal(git(dir, "status", "--porcelain"), "");

  const listed = JSON.parse(ok(qs(dir, "list", "--slice", "order", "--json")));
  assert.deepEqual(listed.map((q) => [q.id, q.slice, q.state, q.anchor.hotspot, q.assumes.key]), [["Q-004", "order", "open", "HS-2", "A"]]);
  assert.match(ok(qs(dir, "list", "--open", "--caller", "claude-code:drafter")), /4 question\(s\)/);
  assert.match(ok(qs(dir, "show", "Q-004")), /^STATE {8}open\n### Q-004 · boundary · slice `order`[^]*\*\*Answer:\*\*\n$/);
  no(qs(dir, "show", "Q-099"), 1, /no question Q-099/);
  no(qs(dir, "show", "4"), 2, /not the ID of a question/);
  no(qs(dir, "list", "--slice", "billing"), 1, /no slice 'billing' \(it has: shared-kernel, order\)/);
  no(qs(dir, "check", "--open"), 2, /check takes no --open/);
  no(qs(dir, "sync-all"), 2, /Unknown command/);
  assert.match(ok(qs(dir, "merge", "--help")), /^Usage:/);
});

test("merge: a red gate, a blocked report or another session writes nothing", () => {
  const dir = claimed(repository());
  const nothing = () => {
    assert.ok(!existsSync(join(dir, "docs", "domain", "adoption")), "nothing written");
    assert.equal(claimOf(dir).phase, "draft");
  };
  no(qs(dir, "merge", "order"), 1, /order is not claimed/);
  no(qs(dir, "merge", "shared-kernel"), 1, /no report of the drafter: .*shared-kernel\/report\.json/);
  const report = draftKernel(dir);
  write(dir, "libs/shared-kernel/src/clock.ts", "export const now = () => 0;\n");
  write(dir, "docs/stories/BACKLOG.md", "# by hand\n");
  const red = no(qs(dir, "merge", "shared-kernel"), 1, /does not pass the gate:\n {2}- /);
  assert.match(red, /clock\.ts: a draft changes no code/);
  assert.match(red, /BACKLOG\.md: a draft writes no stories/);
  assert.match(red, /git switch -c adopt\/2026-12-07-failed-shared-kernel[^]*slice shared-kernel failed --reason/);
  nothing();
  git(dir, "checkout", "--", "libs/shared-kernel/src/clock.ts");
  rmSync(join(dir, "docs", "stories", "BACKLOG.md"));

  // The managed block of the gap register is the renderer's; the rest of the file is not a draft's.
  const register = read(dir, "docs/domain/gap-register.md");
  write(dir, "docs/domain/gap-register.md", `${register}- decided by the drafter\n`);
  no(qs(dir, "merge", "shared-kernel"), 1, /gap-register\.md: the gap register comes with \/adopt answers/);
  write(dir, "docs/domain/gap-register.md", register);

  fileReport(dir, "shared-kernel", { result: "blocked", reason: "the scope is two domains" });
  no(qs(dir, "merge", "shared-kernel"), 1, /the drafter is blocked: the scope is two domains[^]*parked and recorded as failed:[^]*git commit[^]*failed --reason/);
  nothing();
  // A drafter that is blocked before it wrote anything leaves nothing a commit could park.
  git(dir, "stash", "-q", "-u");
  fileReport(dir, "shared-kernel", { result: "blocked", reason: "the scope is two domains" });
  const clean = no(qs(dir, "merge", "shared-kernel"), 1, /cannot be repaired is recorded as failed:\n {2}.*slice shared-kernel failed --reason/);
  assert.doesNotMatch(clean, /git commit|git switch/);
  git(dir, "stash", "pop", "-q");
  write(dir, `.kataster/adopt/${RUN}/shared-kernel/report.json`, JSON.stringify(report));
  no(qs(dir, "merge", "shared-kernel", "--revise"), 1, /revised while the answers are applied/);
  ok(st(dir, "resume", "--caller", "claude-code:first"));
  no(qs(dir, "merge", "shared-kernel", "--caller", "claude-code:other"), 1, /claude-code:first is the orchestrator/);
  git(dir, "stash", "-q", "-u");
  git(dir, "switch", "-q", "main");
  no(qs(dir, "merge", "shared-kernel"), 1, /not on the run branch/);
  git(dir, "switch", "-q", BRANCH);
  git(dir, "stash", "pop", "-q");
  nothing();
  ok(qs(dir, "merge", "shared-kernel", "--caller", "claude-code:first"));
});

test("check and render: a tampered document is named, and nothing typed is overwritten", () => {
  const dir = claimed(repository());
  no(qs(dir, "check"), 1, /no question store yet/);
  draftKernel(dir);
  take(dir, "shared-kernel");
  const page = read(dir, PAGE);
  const checked = (content, pattern) => {
    write(dir, PAGE, content);
    no(qs(dir, "check"), 1, pattern);
  };
  checked(answered({ "Q-001": "Z" }, page), /ERROR {8}Q-001: 'Z' is no option/);
  checked(page.replace("### Q-002 ", "### Q-009 "), /Q-009: the store has no such question[^]*Q-002: its block is missing/);
  checked(`${page}\n### Q-001 · term\n\n**Answer:**\n`, /Q-001: two blocks with this ID/);
  rmSync(join(dir, PAGE));
  no(qs(dir, "check"), 1, /questions-2026-12-07\.md is missing/);
  assert.match(ok(qs(dir, "render")), /WRITTEN/);

  write(dir, PAGE, answered({ "Q-003": "yes" }, page));
  assert.match(ok(qs(dir, "check")), /WARNING {6}Q-003 is answered before Q-001[^]*OK/);
  // Everything but the answers is regenerated.
  write(dir, PAGE, answered({ "Q-003": "yes" }, page).replace("## Open", "## Open\n\nmy notes"));
  ok(qs(dir, "render"));
  assert.doesNotMatch(read(dir, PAGE), /my notes/);
  assert.equal(parseAnswers(read(dir, PAGE)).answers.get("Q-003"), "yes");

  const broken = read(dir, PAGE).replace("**Answer:** yes", "yes");
  write(dir, PAGE, broken);
  no(qs(dir, "render"), 1, /is not overwritten[^]*no 'Answer:' line/);
  assert.equal(read(dir, PAGE), broken);
});

test("merge --revise: the revision is taken up and marks the later slices that stand on what it changed", () => {
  const dir = claimed(repository());
  draftKernel(dir);
  take(dir, "shared-kernel");
  claimed(dir, "order");
  draftOrder(dir);
  take(dir, "order");
  ok(st(dir, "finish"));
  ok(st(dir, "answers-start"));
  no(qs(dir, "merge", "shared-kernel"), 1, /applying the answers/);
  no(qs(dir, "merge", "shared-kernel", "--revise"), 1, /no revision was started/);

  const marked = readStore(dir);
  marked.slices["shared-kernel"].revise = { because: ["Q-001"], ids: [], terms: ["Clock"] };
  write(dir, STORE, `${JSON.stringify(marked, null, 2)}\n`);
  commit(dir, "adopt: Q-001 applied");
  assert.match(ok(qs(dir, "revise-next")), /REVISE {7}shared-kernel/);
  write(dir, "CONTEXT.md", read(dir, "CONTEXT.md").replace("**Clock**:", "**Time source**:"));
  fileReport(dir, "shared-kernel", {
    mode: "revise", withdrawn: ["Q-001"], drafted: { ids: [], terms: ["Time source"], adrs: [], docs: [] },
    questions: [asked("q1", "term", "Is Time source the word?", { affects: { ids: [], terms: ["Time source"] }, anchor: { term: "Time source" } })],
  });

  const out = ok(qs(dir, "merge", "shared-kernel", "--revise"));
  assert.match(out, /MERGED {7}shared-kernel – 4 question\(s\)/);
  assert.match(out, /REVISE {7}order – Clock/);
  assert.match(out, /NEXT {9}git add -A && git commit -m "adopt shared-kernel: revision"/);
  const stored = readStore(dir);
  const record = stored.slices["shared-kernel"];
  assert.deepEqual([record.revise, record.revisions, record.drafted.terms], [null, 1, ["Clock", "Time source"]]);
  assert.deepEqual(stored.slices.order.revise, { because: ["Q-001"], ids: [], terms: ["Clock"] });
  assert.equal(question(stored, "Q-001").withdrawn.at, NOON);
  assert.deepEqual([question(stored, "Q-005").slice, question(stored, "Q-005").added], ["shared-kernel", "revision"]);
  assert.deepEqual(Object.keys(stored.slices), ["shared-kernel", "order"]);

  const first = [read(dir, STORE), read(dir, PAGE)];
  ok(skill(dir, "adopt-questions", ["merge", "shared-kernel", "--revise"], { now: LATE }));
  assert.deepEqual([read(dir, STORE), read(dir, PAGE)], first);
  commit(dir, "adopt shared-kernel: revision");
  ok(qs(dir, "check"));
  no(qs(dir, "merge", "shared-kernel", "--revise"), 1, /HEAD is '\w+', not the slice's start commit/);
});

/** A template repository copied; once more from scratch if a file vanished under the copy (seen on CI). */
function copyRepo(from, to) {
  try {
    cpSync(from, to, { recursive: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
  }
}
