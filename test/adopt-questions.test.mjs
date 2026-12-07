/** The questions of the adopt marathon: the store, impact and order, the document and the answers coming back. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const {
  applyAnswers, classifyAnswer, consistencyErrors, impactOf, mergeReport, orderQuestions, parseAnswers,
  questionState, renderDocument, storeErrors, talkNote,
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
