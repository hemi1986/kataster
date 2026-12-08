/** What an answer of the adopt marathon sets in motion: changed elements, drafted and reused, revise and recheck. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = resolve(here, "..", ".claude", "lib", "adopt-questions.ts");
const {
  changedElements, draftedAndReused, groupedGlossary, isSetAside, markRipple, reviseOrder, rippleOf, skipRevision, snapshot, storeErrors,
} = await import(pathToFileURL(SOURCE).href);

const AT = "2026-12-08T09:00:00Z";
const LATER = "2026-12-09T09:00:00Z";
const NONE = { ids: [], terms: [] };

const MODEL = {
  bounded_contexts: [{ id: "BC-Ordering", name: "Ordering", purpose: "Orders" }],
  aggregates: [{ id: "AGG-Order", name: "Order", context: "BC-Ordering", status: "as-is", evidence: ["a.ts"], invariants: ["x"] }],
  events: [{ id: "EVT-OrderPlaced", name: "Order placed", aggregate: "AGG-Order" }],
  hotspots: [{ id: "HS-1", question: "?", refs: ["AGG-Order"] }],
};
const GLOSSARY = `# Shop

## Language

### Ordering

**Order**:
What a customer places.
_Avoid_: Purchase, cart (the screen)

**Order line**:
One item of an order.

### Billing

**Invoice**:
The demand for payment.
`;

const state = (model = MODEL, glossary = GLOSSARY) => snapshot(model, groupedGlossary(glossary));
const changedModel = (change) => {
  const model = structuredClone(MODEL);
  change(model);
  return changedElements(state(), state(model));
};
const changedGlossary = (from, to) => changedElements(state(), state(MODEL, GLOSSARY.replace(from, to)));

test("groupedGlossary: every entry with the heading it stands under", () => {
  assert.deepEqual(groupedGlossary(GLOSSARY).map((e) => [e.term, e.group]), [
    ["Order", "Ordering"], ["Order line", "Ordering"], ["Invoice", "Billing"],
  ]);
  assert.deepEqual(groupedGlossary("**Clock**:\nTime.\n").map((e) => [e.term, e.group]), [["Clock", ""]]);
  assert.deepEqual([...state().avoided], ["purchase", "cart"]);
});

test("changed IDs: removed, or another name, context or aggregate – nothing else", () => {
  assert.deepEqual(changedElements(state(), state()), NONE);
  assert.deepEqual(changedModel((m) => (m.aggregates[0].name = "Purchase")).ids, ["AGG-Order"]);
  assert.deepEqual(changedModel((m) => (m.aggregates[0].context = "BC-Sales")).ids, ["AGG-Order"]);
  assert.deepEqual(changedModel((m) => (m.events[0].aggregate = "AGG-Cart")).ids, ["EVT-OrderPlaced"]);
  // A rename of the ID is a removal and an addition: the old one counts.
  assert.deepEqual(changedModel((m) => (m.aggregates[0].id = "AGG-Purchase")).ids, ["AGG-Order"]);
  assert.deepEqual(changedModel((m) => {
    Object.assign(m.aggregates[0], { status: "unresolved", evidence: ["b.ts"], invariants: [], description: "new" });
    m.bounded_contexts[0].purpose = "Other";
    m.commands = [{ id: "CMD-PlaceOrder", name: "Place order", produces: ["EVT-OrderPlaced"] }];
    m.hotspots = [];
  }), NONE);
});

test("changed terms: removed, renamed, moved or newly avoided – not reworded", () => {
  assert.deepEqual(changedGlossary("What a customer places.", "A binding request of a customer."), NONE);
  assert.deepEqual(changedGlossary("**Invoice**", "**Bill**").terms, ["Invoice"]);
  assert.deepEqual(changedGlossary("\n### Billing\n", "\n").terms, ["Invoice"]);
  assert.deepEqual(changedGlossary("The demand for payment.", "The demand for payment.\n_Avoid_: order line").terms, ["Order line"]);
  // A second meaning in another context moves nothing that was there.
  assert.deepEqual(changedGlossary("The demand for payment.", "The demand for payment.\n\n**Order**:\nWhat is paid."), NONE);
});

test("drafted and reused: new IDs and entries, what they name, and the earlier terms in the added lines", () => {
  const model = structuredClone(MODEL);
  model.bounded_contexts.push({ id: "BC-Billing", name: "Billing", purpose: "Money" });
  model.aggregates.push({ id: "AGG-Invoice", name: "Invoice", context: "BC-Billing" });
  model.policies = [{ id: "POL-Bill", name: "Bill it", when: ["EVT-OrderPlaced"], then: ["CMD-Issue"] }];
  model.commands = [{ id: "CMD-Issue", name: "Issue", aggregate: "AGG-Invoice", produces: ["EVT-Issued"] }];
  model.events.push({ id: "EVT-Issued", name: "Issued", aggregate: "AGG-Invoice" });
  model.hotspots.push({ id: "HS-2", question: "?", refs: ["AGG-Order"] });
  const glossary = `${GLOSSARY}\n**Credit note**:\nTakes an invoice back.\n`;

  assert.deepEqual(draftedAndReused(state(), state(model, glossary), ["An invoice is issued for every order."]), {
    drafted: { ids: ["BC-Billing", "AGG-Invoice", "EVT-Issued", "CMD-Issue", "POL-Bill", "HS-2"], terms: ["Credit note"] },
    reused: { ids: ["EVT-OrderPlaced", "AGG-Order"], terms: ["Order", "Invoice"] },
  });
  assert.deepEqual(draftedAndReused(snapshot(null, []), state(), ["Order"]).reused, NONE);
});

const options = [
  { key: "A", answer: "a", consequence: "c", keepsDraft: true },
  { key: "B", answer: "b", consequence: "d", keepsDraft: false },
];
const asked = (id, slice, extra = {}) => ({
  id, slice, kind: "term", question: `${id}?`, evidence: [{ ref: "a.ts" }], options, recommended: "A",
  affects: { ids: [], terms: [] }, anchor: {}, after: [], answer: null, applied: null, ...extra,
});
const slice = (slug, extra = {}) => ({
  slug, kind: "package", target: slug, status: "drafted", commit: "1a2b3c4",
  drafted: { ids: [], terms: [], adrs: [], docs: [] }, reused: { ids: [], terms: [] }, builtOn: [], revise: null, revisions: 0,
  ...extra,
});
const answered = (option, at = AT) => ({ form: option === "A" ? "accept" : "option", option, text: option, at });
const applied = (changed = NONE) => ({ at: AT, commit: null, changed });

/** Four slices: the second and third reuse a term of the first, the fourth does not. */
function four(answer = answered("B")) {
  return {
    version: 1, run: "2026-12-07", branch: "adopt/2026-12-07", base: "main",
    slices: Object.fromEntries([
      slice("order"),
      slice("billing", { reused: { ids: [], terms: ["Order"] }, builtOn: ["Q-001"] }),
      slice("shipping", { reused: { ids: ["AGG-Order"], terms: ["Order"] } }),
      slice("catalog", { reused: { ids: ["AGG-Product"], terms: ["Product"] } }),
    ].map((record) => [record.slug, record])),
    questions: [asked("Q-001", "order", { affects: { ids: ["AGG-Order"], terms: ["Order"] }, answer })],
  };
}
const marked = (store) => Object.values(store.slices).filter((s) => s.revise).map((s) => s.slug);
const RENAMED = { ids: [], terms: ["Order"] };

test("an answer that renames a term marks exactly the slices that reused it", () => {
  const before = four();
  const next = markRipple(before, "Q-001", RENAMED, LATER);
  assert.deepEqual(marked(next), ["billing", "shipping"]);
  assert.deepEqual(next.slices.billing.revise, { because: ["Q-001"], ids: [], terms: ["Order"] });
  assert.deepEqual(next.questions[0].applied, { at: LATER, commit: null, changed: RENAMED });
  assert.deepEqual(storeErrors(next), []);
  assert.deepEqual(before, four(), "the input is not changed");
});

test("accepting the recommendation marks nothing; another answer marks who built on the question", () => {
  for (const answer of [answered("A"), { ...answered("A"), form: "option" }]) {
    assert.deepEqual(rippleOf(four(answer), "Q-001", NONE), { revise: [], recheck: [] });
    assert.deepEqual(marked(markRipple(four(answer), "Q-001", NONE, LATER)), []);
  }
  for (const answer of [answered("B"), { form: "free", text: "neither", at: AT }]) {
    assert.deepEqual(rippleOf(four(answer), "Q-001", NONE).revise, [{ slug: "billing", ids: [], terms: [] }]);
  }
  // An accepted answer that still changed the model counts like any other.
  assert.deepEqual(marked(markRipple(four(answered("A")), "Q-001", { ids: ["AGG-Order"], terms: [] }, LATER)), ["billing", "shipping"]);
});

test("a reworded definition marks nobody, a word newly under _Avoid_ does", () => {
  const reworded = changedGlossary("What a customer places.", "A request.");
  assert.deepEqual(marked(markRipple(four(answered("A")), "Q-001", reworded, LATER)), []);
  const avoided = changedGlossary("The demand for payment.", "The demand for payment.\n_Avoid_: Order");
  assert.deepEqual(marked(markRipple(four(answered("A")), "Q-001", avoided, LATER)), ["billing", "shipping"]);
});

test("an applied answer on a changed element is to be rechecked", () => {
  const store = four();
  store.questions.push(
    asked("Q-002", "billing", { affects: { ids: [], terms: ["Order"] }, answer: answered("A"), applied: applied() }),
    asked("Q-003", "billing", { affects: { ids: [], terms: ["Order"] } }),
    asked("Q-004", "catalog", { affects: { ids: ["AGG-Product"], terms: [] }, answer: answered("A"), applied: applied() }),
  );
  const next = markRipple(store, "Q-001", RENAMED, LATER);
  assert.deepEqual(next.questions.map((q) => q.recheck), [undefined, ["Q-001"], undefined, undefined]);

  // Confirmed unchanged: the recheck is gone and nothing else moves.
  const confirmed = markRipple(next, "Q-002", NONE, LATER);
  assert.equal(confirmed.questions[1].recheck, undefined);
  assert.deepEqual(confirmed.slices, next.slices);
});

test("applied again: only another answer than the applied one moves who built on it", () => {
  const first = markRipple(four(), "Q-001", NONE, AT);
  first.slices.billing.revise = null;
  assert.deepEqual(rippleOf(first, "Q-001", NONE).revise, []);
  first.questions[0].answer = answered("A", LATER);
  assert.deepEqual(rippleOf(first, "Q-001", NONE).revise.map((r) => r.slug), ["billing"]);
});

test("a revision marks only later slices", () => {
  const store = four();
  store.slices.order.reused.terms = ["Order"];
  const revision = { slice: "billing", because: ["Q-001"] };
  const next = markRipple(store, revision, RENAMED, LATER);
  assert.deepEqual(marked(next), ["shipping"]);
  assert.deepEqual(next.slices.shipping.revise.because, ["Q-001"]);
  assert.equal(next.questions[0].applied, null);
  assert.deepEqual(rippleOf(store, { slice: "catalog", because: ["Q-001"] }, RENAMED).revise, []);
  assert.throws(() => rippleOf(store, { slice: "nope", because: [] }, NONE), /unknown slice/);
  assert.throws(() => rippleOf(store, "Q-099", NONE), /unknown question/);
});

test("reviseOrder: the marked slices in the order of the plan", () => {
  const store = markRipple(four(), "Q-001", RENAMED, LATER);
  const plan = { slices: ["order", "shipping", "billing", "catalog"].map((slug, i) => ({ slug, position: i + 1 })) };
  assert.deepEqual(reviseOrder(store, plan), ["shipping", "billing"]);
  assert.deepEqual(reviseOrder(four(), plan), []);
});

test("a revision set aside keeps its mark, holds for one pass and is lifted by a new reason", () => {
  const marked = markRipple(four(), "Q-001", RENAMED, LATER);
  const skipped = skipRevision(marked, "shipping", "two\nreadings", 1);
  assert.deepEqual(storeErrors(skipped), []);
  assert.deepEqual(skipped.slices.shipping.revise, { ...marked.slices.shipping.revise, skipped: { pass: 1, reason: "two readings" } });
  assert.deepEqual([isSetAside(skipped.slices.shipping, 1), isSetAside(skipped.slices.shipping, 2), isSetAside(skipped.slices.billing, 1)], [true, false, false]);
  assert.equal("skipped" in markRipple(skipped, "Q-001", RENAMED, LATER).slices.shipping.revise, false);
  assert.throws(() => skipRevision(four(), "shipping", "x", 1), /not marked for revision/);
});

test("the ripple reads no file and no clock", () => {
  const source = readFileSync(SOURCE, "utf8");
  assert.doesNotMatch(source, /from "node:|Date\.now\(|new Date\(/);
});
