/**
 * `/adopt answers` without an agent: the example of section 4.2 of the plan in a temporary repository, driven by the
 * scripts and by hand-made edits only.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { addQuestion, applyBatches, frontierOf, openOfSlice, parseAnswers, storeErrors } from "../.claude/lib/adopt-questions.ts";
import { adoptionMarks, newAdoptRun } from "../.claude/lib/adopt-marathon.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const fixture = (name) => readFileSync(join(here, "fixtures", "adopt", name), "utf8");
const store = () => JSON.parse(fixture("store.json"));

const NOON = "2026-12-07T12:00:00.000Z";
const LATE = "2026-12-07T18:00:00.000Z";
const RUN = "2026-12-07";
const BRANCH = `adopt/${RUN}`;
const STORE = `docs/domain/adoption/questions-${RUN}.json`;
const PAGE = `docs/domain/adoption/questions-${RUN}.md`;
const REVISION = ".claude/state/adopt-marathon-revision.json";
const TALK = 'talk: we do issue zero-value invoices for free trials – does that count as "without lines"?';

// --------------------------------------------------------------------------
// The decisions, pure
// --------------------------------------------------------------------------
const answer = (form, option, at = NOON) => ({ form, ...(option ? { option } : {}), text: form === "accept" ? "ok" : option ?? "words", at });
const ids = (batches) => batches.map((batch) => batch.map((question) => question.id));

test("applyBatches: accepted answers of one slice together, every other alone, none before what it comes after", () => {
  const s = store();
  const [q1, q2, q3, q4] = s.questions;
  assert.deepEqual(applyBatches(s), []);
  q2.answer = answer("accept", "A");
  q3.answer = answer("accept", "A");
  q1.answer = answer("option", "B");
  q4.answer = answer("talk");
  assert.deepEqual(ids(applyBatches(s)), [["Q-002", "Q-003"], ["Q-001"]]);

  // Q-003 comes after Q-001, which stands alone further down: it is not pulled up into the batch of Q-002.
  q3.after = ["Q-002", "Q-001"];
  assert.deepEqual(ids(applyBatches(s)), [["Q-002"], ["Q-001"], ["Q-003"]]);

  q3.recheck = ["Q-001"];
  q2.applied = { at: LATE, commit: null, changed: { ids: [], terms: [] } };
  assert.deepEqual(ids(applyBatches(s)), [["Q-001"]], "what is applied or to be rechecked is not applied again");
});

test("frontierOf and openOfSlice: talk, new, recheck, free – and an applied answer whose hotspot is open again", () => {
  const s = store();
  const [q1, q2, q3, q4] = s.questions;
  const model = { hotspots: [{ id: "HS-12" }, { id: "HS-17" }] };
  const live = () => frontierOf(s, model).map(({ question, why }) => `${question.id} ${why}`);
  assert.deepEqual(live(), [], "an unanswered question of the draft is answered in the document");
  q1.answer = answer("free");
  q2.added = "revision";
  q4.answer = answer("talk");
  assert.deepEqual(live(), ["Q-002 new", "Q-001 free", "Q-004 talk"]);

  q3.answer = answer("accept", "A");
  q3.applied = { at: NOON, commit: null, changed: { ids: [], terms: [] } };
  assert.ok(live().includes("Q-003 recheck"));
  assert.deepEqual(openOfSlice(s, "order", model).map((q) => q.id), ["Q-002", "Q-003"]);
  const resolved = { hotspots: [{ id: "HS-12", status: "resolved" }] };
  assert.deepEqual(openOfSlice(s, "order", resolved).map((q) => q.id), ["Q-002"]);
});

test("addQuestion: the shape of a report question with its slice, asked once, one question per hotspot", () => {
  const s = store();
  const model = { hotspots: [{ id: "HS-12" }, { id: "HS-17" }, { id: "HS-18" }, { id: "HS-19", status: "resolved" }] };
  const raw = {
    key: "q1", slice: "billing", kind: "invariant", question: "Is a trial invoice an invoice?", evidence: [{ ref: "src/trial.ts:3" }],
    options: [
      { key: "A", answer: "Yes.", consequence: "Nothing changes.", keepsDraft: true },
      { key: "B", answer: "No.", consequence: "A second concept.", keepsDraft: false },
    ],
    recommended: "A", affects: { ids: ["AGG-Invoice"], terms: [] }, anchor: { hotspot: "HS-18" },
  };
  const added = addQuestion(s, raw, model);
  assert.deepEqual([added.id, added.existed], ["Q-005", false]);
  assert.deepEqual(storeErrors(added.store), []);
  const question = added.store.questions.at(-1);
  assert.deepEqual([question.slice, question.added, question.answer, question.applied, question.after, question.key], ["billing", "live", null, null, [], undefined]);
  assert.deepEqual(addQuestion(added.store, raw, model), { store: added.store, id: "Q-005", existed: true });

  const refused = (change, pattern) => assert.throws(() => addQuestion(s, { ...raw, ...change }, model), pattern);
  refused({ slice: "shipping" }, /no slice 'shipping' \(it has: shared-kernel, order, billing\)/);
  refused({ slice: undefined }, /slice/);
  refused({ anchor: { hotspot: "HS-99" } }, /HS-99 is not in events\.yaml/);
  refused({ anchor: { hotspot: "HS-19" } }, /HS-19 is resolved/);
  refused({ anchor: { hotspot: "HS-12" } }, /HS-12 has its question already \(Q-003\)/);
  refused({ after: ["Q-099"] }, /after 'Q-099' is no question/);
  refused({ recommended: "B" }, /exactly the recommended option keeps the draft/);
});

test("adoptionMarks: what the repository map has to say, the library that rode along included", () => {
  const map = {
    packages: [{ path: "libs/kernel", adopted: true }, { path: "apps/order", adopted: false }],
    slices: [{ name: "order", adopted: true }],
  };
  const marks = (slice) => adoptionMarks(slice, map).map((mark) => [mark.command.split("repo-map.ts ")[1], mark.marked]);
  assert.deepEqual(marks({ kind: "package", target: "apps/order", library: "libs/kernel" }), [["--adopt apps/order", false], ["--adopt libs/kernel", true]]);
  assert.deepEqual(marks({ kind: "cluster", target: "order" }), [["--adopt-slice order", true]]);
  assert.deepEqual(marks({ kind: "cluster", target: "invoice" }), [["--adopt-slice invoice", false]]);
  assert.deepEqual(marks({ kind: "repository", target: "." }), [["--adopt libs/kernel", true], ["--adopt apps/order", false]]);
});

// --------------------------------------------------------------------------
// The example of section 4.2, end to end
// --------------------------------------------------------------------------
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
const edit = (dir, path, from, to) => {
  const text = read(dir, path);
  assert.ok(text.includes(from), `${path} holds ${from}`);
  write(dir, path, text.replaceAll(from, to));
};
const commit = (dir, message) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "--short", "HEAD");
};

function node(dir, args, now = NOON) {
  const env = { ...process.env, KATASTER_MARATHON_NOW: now, KATASTER_METRICS_NOW: now, KATASTER_MARATHON_LOCK_WAIT_MS: "300" };
  delete env.KATASTER_STATE_DIR;
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8", env });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
/** Every adopt command a test has run: a pass of the answers must find each in ANSWERS.md. */
const ran = new Set();
const skill = (dir, name, args, now) => {
  if (name.startsWith("adopt-")) ran.add(`${name}.ts ${args[0]}`);
  return node(dir, [join(dir, ".claude", "skills", "adopt", "scripts", `${name}.ts`), ...args], now);
};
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
const question = (dir, id) => readStore(dir).questions.find((q) => q.id === id);
const runState = (dir) => JSON.parse(read(dir, ".claude/state/adopt-marathon.json"));

/** Types answers into the document, as the user does. */
function answerIn(dir, answers) {
  let text = read(dir, PAGE);
  for (const [id, typed] of Object.entries(answers)) {
    const pattern = new RegExp(`(### ${id} [\\s\\S]*?\\*\\*Answer:\\*\\*)[^\\n]*`);
    assert.match(text, pattern, `${id} has a block`);
    text = text.replace(pattern, (_, head) => `${head}${typed ? ` ${typed}` : ""}`);
  }
  write(dir, PAGE, text);
}

const MODEL = {
  version: 1,
  domain: "shop",
  bounded_contexts: ["SharedKernel", "Ordering", "Billing"].map((name) => ({ id: `BC-${name}`, name, purpose: name })),
  aggregates: [
    { id: "AGG-Order", name: "Order", context: "BC-Ordering", status: "as-is", evidence: ["src/services/orderService.ts"] },
    { id: "AGG-Invoice", name: "Invoice", context: "BC-Billing", status: "as-is", evidence: ["src/services/invoiceService.ts"] },
  ],
  commands: [
    { id: "CMD-PlaceOrder", name: "Place order", aggregate: "AGG-Order", produces: ["EVT-OrderPlaced"] },
    { id: "CMD-IssueInvoice", name: "Issue invoice", aggregate: "AGG-Invoice", produces: ["EVT-InvoiceIssued"] },
  ],
  events: [
    { id: "EVT-OrderPlaced", name: "Order placed", aggregate: "AGG-Order" },
    { id: "EVT-InvoiceIssued", name: "Invoice issued", aggregate: "AGG-Invoice" },
  ],
  hotspots: [
    { id: "HS-12", question: "Who owns the lines?", refs: ["AGG-Order"] },
    { id: "HS-17", question: "An invoice without lines?", refs: ["AGG-Invoice"] },
  ],
};
const GLOSSARY = `# shop

## Language

**Clock**:
Where the time comes from.

**Order**:
What a customer places. [OPEN]

**Order line**:
One position of it.

**Invoice**:
What is billed.
`;
const writeModel = (dir, model) => write(dir, "docs/domain/events.yaml", `${JSON.stringify(model, null, 2)}\n`);
const modelOf = (dir) => JSON.parse(read(dir, "docs/domain/events.yaml"));
function resolveHotspot(dir, id) {
  const model = modelOf(dir);
  Object.assign(model.hotspots.find((h) => h.id === id), { status: "resolved", resolution: "decided" });
  writeModel(dir, model);
}

const planned = (position, slug, kind, target) =>
  ({ slug, kind, target, dependsOn: [], position, reasons: ["fixture"], files: 1, layers: [], lenses: 3 });

/** Three drafted slices, their questions committed on the run branch, the run waiting for the answers. */
let base;
function example(change = () => {}) {
  if (!base) {
    base = mkdtempSync(join(tmpdir(), "kataster-adopt-answers-"));
    write(base, "package.json", JSON.stringify({ name: "shop", workspaces: ["libs/*"] }));
    write(base, "libs/shared-kernel/package.json", JSON.stringify({ name: "shared-kernel" }));
    write(base, "libs/shared-kernel/src/clock.ts", "export const now = () => new Date();\n");
    ok(node(base, [join(root, "bin", "kataster.mjs"), "init", base, "--yes", "--no-install"]));
    mkdirSync(join(base, ".claude", "node_modules"), { recursive: true });
    cpSync(join(root, ".claude", "node_modules", "yaml"), join(base, ".claude", "node_modules", "yaml"), { recursive: true });
    ok(skill(base, "repo-map", []));
    git(base, "init", "-q", "-b", "main");
    // No background maintenance: a detached `git maintenance` moving objects while the template is copied failed CI.
    git(base, "config", "maintenance.auto", "false");
    git(base, "config", "gc.auto", "0");
    commit(base, "base");
    git(base, "switch", "-q", "-c", BRANCH);
    write(base, "CONTEXT.md", GLOSSARY);
    writeModel(base, MODEL);
    write(base, "docs/adr/0007-clock.md", "---\nstatus: proposed\n---\n\n# Time is read through the kernel's clock\n");
  }
  const dir = mkdtempSync(join(tmpdir(), "kataster-adopt-answers-copy-"));
  copyRepo(base, dir);
  const stored = store();
  change(stored);
  write(dir, STORE, `${JSON.stringify(stored, null, 2)}\n`);
  write(dir, PAGE, fixture("questions.md"));
  const drafts = commit(dir, "adopt: the drafts");
  const run = newAdoptRun({ run: RUN, branch: BRANCH, base: "main", now: NOON });
  write(dir, ".claude/state/adopt-marathon.json", JSON.stringify({
    ...run,
    status: "waiting",
    plan: {
      slices: [planned(1, "shared-kernel", "package", "libs/shared-kernel"), planned(2, "order", "cluster", "order"), planned(3, "billing", "cluster", "invoice")],
      left: [], layered: false, notes: [],
    },
    slices: Object.fromEntries(["shared-kernel", "order", "billing"].map((slug) => [slug, { outcome: "drafted", at: NOON, passes: 1, commit: drafts }])),
    stop: { reason: "every planned slice is drafted or failed", at: NOON, pr: null },
  }));
  return dir;
}

function started(dir) {
  ok(st(dir, "answers-start"));
  return dir;
}

const NEW_QUESTION = {
  key: "q1", kind: "intent", question: "Is the clock part of ordering?", evidence: [{ ref: "libs/shared-kernel/src/clock.ts:1" }],
  options: [
    { key: "A", answer: "No.", consequence: "The draft stays.", keepsDraft: true },
    { key: "B", answer: "Yes.", consequence: "The slice is revised.", keepsDraft: false },
  ],
  recommended: "A", affects: { ids: [], terms: [] }, anchor: {}, after: [],
};

test("the answers of the example: sync, apply, revise, the live round, the slices that can be finished, the end", () => {
  const dir = example();
  no(qs(dir, "sync"), 1, /not being applied – `.*adopt-state\.ts answers-start`/);
  started(dir);
  answerIn(dir, { "Q-002": "ok", "Q-001": "B", "Q-004": TALK });
  assert.equal(
    ok(qs(dir, "sync")),
    "ANSWERED     Q-002 accept (A) · Q-001 option B\n" +
      "TALK         Q-004 – \"we do issue zero-value invoices for free trials – does that count as 'without lines'?\"\n" +
      "OPEN         Q-003 (after Q-002)\n" +
      "NEXT         apply Q-002, then Q-001 alone – node .claude/skills/adopt/scripts/adopt-questions.ts show Q-002\n",
  );
  assert.deepEqual(readStore(dir).questions.map((q) => q.answer?.form ?? null), ["option", "accept", null, "talk"]);

  // An open anchor is not applied, and a batch is for accepted answers only.
  no(qs(dir, "applied", "Q-002"), 1, /Q-002 not recorded as applied:\n {2}- Q-002: the term 'Order' is still marked \[OPEN\]/);
  no(qs(dir, "applied", "Q-001"), 1, /ADR 0007 is still proposed/);
  no(qs(dir, "applied", "Q-002", "Q-001"), 2, /only when all accept the recommendation – apply Q-001 alone/);
  no(qs(dir, "applied", "Q-004"), 1, /'talk' is no answer yet/);
  no(qs(dir, "applied", "Q-003"), 1, /there is no answer to apply/);
  no(qs(dir, "applied", "Q-099"), 1, /no question Q-099/);
  assert.equal(question(dir, "Q-002").applied, null);

  // Q-002 accepted: the anchor is closed, nothing is marked.
  edit(dir, "CONTEXT.md", "What a customer places. [OPEN]", "What a customer places.\n_Avoid_: Purchase");
  const first = ok(qs(dir, "applied", "Q-002"));
  assert.match(first, /APPLIED {6}Q-002 – changed nothing\n[^]*NEXT {9}git add -A && git commit -m "adopt answers: Q-002"\nTHEN {9}apply Q-001 alone/);
  assert.doesNotMatch(first, /REVISE|RECHECK/);
  assert.match(ok(qs(dir, "applied", "Q-002")), /recorded already[^]*NEXT {9}git add -A/);

  // The next answer's diff has to be its own.
  edit(dir, "docs/adr/0007-clock.md", "status: proposed", "status: rejected");
  no(qs(dir, "applied", "Q-001"), 1, /Q-002 applied and not committed – commit first/);
  const q2Commit = commit(dir, "adopt answers: Q-002");

  // Q-001 option B: exactly `order`, which lists it in builtOn.
  const second = ok(qs(dir, "applied", "Q-001"));
  assert.match(second, /APPLIED {6}Q-001 – changed nothing\nREVISE {7}order – built on Q-001\n[^]*THEN {9}`.*revise-next`/);
  let stored = readStore(dir);
  assert.deepEqual(Object.values(stored.slices).map((s) => s.revise), [null, { because: ["Q-001"], ids: [], terms: [] }, null]);
  assert.equal(question(dir, "Q-002").applied.commit, q2Commit, "filled in by the write after its commit");
  assert.match(read(dir, PAGE), new RegExp(`- Q-002 · slice \`order\` – ok · commit \`${q2Commit}\` · changed nothing`));

  no(qs(dir, "revise-next"), 1, /uncommitted changes[^]*commit them first/);
  commit(dir, "adopt answers: Q-001");
  write(dir, `.kataster/adopt/${RUN}/order/report.json`, "{}");
  const next = ok(qs(dir, "revise-next"));
  assert.match(next, /REVISE {7}order – because of Q-001, from [0-9a-f]{7}\nANSWERS {6}\.kataster\/adopt\/2026-12-07\/order\/revise\.json/);
  const revise = JSON.parse(read(dir, `.kataster/adopt/${RUN}/order/revise.json`));
  assert.equal(revise.startCommit, git(dir, "rev-parse", "HEAD"));
  assert.deepEqual([revise.because, revise.answers[0].id, revise.answers[0].option.key], [["Q-001"], "Q-001", "B"]);
  assert.deepEqual(JSON.parse(read(dir, REVISION)), { run: RUN, slug: "order", startCommit: revise.startCommit });
  assert.ok(!existsSync(join(dir, `.kataster/adopt/${RUN}/order/report.json`)), "the draft's report is not the revision's");

  // While the drafter works nothing else is recorded: the merge stands on the commit.
  write(dir, "docs/engineering/conventions.md", "# Conventions\n\nTime is read where it is needed.\n");
  assert.match(ok(qs(dir, "revise-next")), /under way: a fresh drafter goes on from the tree/);
  for (const args of [["sync"], ["applied", "Q-004"], ["adopted", "shared-kernel"]]) {
    no(qs(dir, ...args), 1, /The revision of order is under way \(docs\/engineering\/conventions\.md\)/);
  }
  write(dir, `.kataster/adopt/${RUN}/order/report.json`, JSON.stringify({
    report: "adopt-drafter", slice: "order", mode: "revise", result: "drafted", withdrawn: [],
    drafted: { ids: [], terms: [], adrs: [], docs: [] }, hotspots: [], builtOn: [], questions: [NEW_QUESTION],
  }));
  assert.match(ok(qs(dir, "merge", "order", "--revise")), /THEN {9}`.*revise-next`/);
  no(qs(dir, "sync"), 1, /under way/);
  commit(dir, "adopt order: revision");
  assert.match(ok(qs(dir, "revise-next")), /^NONE {9}no slice is marked for revision\nNEXT {9}`.*frontier`/);

  // The live round: the talk answer and what the revision asks.
  const live = ok(qs(dir, "frontier"));
  assert.match(live, /^TALK {9}Q-004 · slice billing – [^\n]*"we do issue zero-value[^\n]*\nNEW {10}Q-005 · slice order – Is the clock part of ordering\?\nNEXT/);

  // A follow-up of the live round.
  const model = modelOf(dir);
  model.hotspots.push({ id: "HS-18", question: "Is a trial invoice an invoice?", refs: ["AGG-Invoice"] });
  writeModel(dir, model);
  const follow = { ...NEW_QUESTION, slice: "billing", kind: "invariant", question: "Is a trial invoice an invoice?", anchor: { hotspot: "HS-18" } };
  write(dir, ".kataster/adopt/question.json", JSON.stringify({ ...follow, affects: { ids: ["AGG-Nope"], terms: [] } }));
  no(qs(dir, "add", "--file", ".kataster/adopt/question.json"), 1, /affected ID 'AGG-Nope' does not exist/);
  write(dir, ".kataster/adopt/question.json", JSON.stringify(follow));
  assert.match(ok(qs(dir, "add", "--file", ".kataster/adopt/question.json")), /ADDED {8}Q-006 – slice billing\n/);
  assert.match(ok(qs(dir, "add", "--file", ".kataster/adopt/question.json")), /Q-006 – slice billing, asked already/);
  no(qs(dir, "add"), 2, /add needs --file/);
  assert.match(ok(qs(dir, "frontier")), /NEW {10}Q-006/);
  assert.deepEqual([...parseAnswers(read(dir, PAGE)).answers.keys()].sort(), ["Q-003", "Q-004", "Q-005", "Q-006"]);
  assert.match(ok(qs(dir, "check")), /OK {11}6 question\(s\)/);
  commit(dir, "adopt answers: a follow-up");

  // Only the slice without an open question can be finished.
  const closable = ok(qs(dir, "closable"));
  assert.match(closable, /^CLOSABLE {5}shared-kernel – node \.claude\/skills\/adopt\/scripts\/repo-map\.ts --adopt libs\/shared-kernel\n/);
  assert.match(closable, /DRAFTED {6}order – open: Q-003, Q-005\nDRAFTED {6}billing – open: Q-004, Q-006\nNEXT {9}shared-kernel – Phases 5 to 7/);

  const refused = no(qs(dir, "adopted", "shared-kernel"), 1, /shared-kernel is not adopted:/);
  assert.match(refused, /the repository map does not say it is adopted – run: .*--adopt libs\/shared-kernel/);
  assert.match(refused, /no slice report of this run – write docs\/domain\/adoption\/<YYYY-MM-DD>-shared-kernel\.md/);
  no(qs(dir, "adopted", "order"), 1, /open questions: Q-003, Q-005/);
  no(qs(dir, "adopted", "shipping"), 1, /no slice 'shipping'/);
  ok(skill(dir, "repo-map", ["--adopt", "libs/shared-kernel"]));
  no(qs(dir, "adopted", "shared-kernel"), 1, /no slice report/);
  write(dir, `docs/domain/adoption/${RUN}-shared-kernel.md`, "# Adoption – shared-kernel\n");
  assert.match(ok(qs(dir, "adopted", "shared-kernel")), /ADOPTED {6}shared-kernel – docs\/domain\/adoption\/2026-12-07-shared-kernel\.md\nNEXT {9}git add -A[^]*THEN {9}`.*render`/);
  assert.match(ok(qs(dir, "adopted", "shared-kernel")), /recorded already/);
  assert.equal(readStore(dir).slices["shared-kernel"].status, "adopted");
  commit(dir, "adopt shared-kernel: adopted");
  assert.match(ok(qs(dir, "closable")), /NONE {9}no slice can be finished now\nNEXT {9}`.*render`, commit[^]*finish`/);

  // The end of the pass: slices are left, the user decides.
  const finished = ok(st(dir, "finish"));
  assert.match(finished, /ASK {10}still drafted: order, billing – ask the user once: open the pull request now \(push adopt\/2026-12-07,/);
  assert.doesNotMatch(finished, /^PR /m);
  assert.equal(runState(dir).status, "waiting");

  const now = mkdtempSync(join(tmpdir(), "kataster-adopt-answers-pr-"));
  copyRepo(dir, now);
  const ended = ok(st(now, "finish", "--pr", "https://example.test/pr/1"));
  assert.match(ended, /PR {11}https:\/\/example\.test\/pr\/1\nLEFT {9}order – stays drafted: finish it with `\/adopt --cluster order`\nLEFT {9}billing – .*`\/adopt --cluster invoice`/);
  assert.equal(runState(now).status, "finished");

  // A second pass picks up only what is open.
  started(dir);
  const again = ok(qs(dir, "sync"));
  assert.doesNotMatch(again, /ANSWERED|Q-001|Q-002/);
  assert.match(again, /TALK {9}Q-004[^]*OPEN {9}Q-003 · Q-006 · Q-005\n/);
  answerIn(dir, { "Q-003": "ok", "Q-004": "A", "Q-005": "ok", "Q-006": "ok" });
  assert.match(ok(skill(dir, "adopt-questions", ["sync"], LATE)), /NEXT {9}apply Q-003 Q-005 together, then Q-004 alone, then Q-006 – /);
  no(qs(dir, "applied", "Q-003", "Q-004"), 2, /apply Q-004 alone/);
  resolveHotspot(dir, "HS-12");
  assert.match(ok(skill(dir, "adopt-questions", ["applied", "Q-003", "Q-005"], LATE)), /APPLIED {6}Q-003, Q-005 – changed nothing\n/);
  commit(dir, "adopt answers: Q-003, Q-005");
  resolveHotspot(dir, "HS-17");
  ok(skill(dir, "adopt-questions", ["applied", "Q-004"], LATE));
  commit(dir, "adopt answers: Q-004");
  resolveHotspot(dir, "HS-18");
  ok(skill(dir, "adopt-questions", ["applied", "Q-006"], LATE));
  commit(dir, "adopt answers: Q-006");

  assert.match(ok(qs(dir, "revise-next")), /^NONE/);
  assert.match(ok(qs(dir, "frontier")), /^NONE[^]*closable/);
  assert.match(ok(qs(dir, "closable")), /CLOSABLE {5}order – .*--adopt-slice order\nCLOSABLE {5}billing – .*--adopt-slice invoice\n/);
  for (const [slug, concept] of [["order", "order"], ["billing", "invoice"]]) {
    ok(skill(dir, "repo-map", ["--adopt-slice", concept]));
    write(dir, `docs/domain/adoption/${RUN}-${slug}.md`, `# Adoption – ${slug}\n`);
    ok(qs(dir, "adopted", slug));
    commit(dir, `adopt ${slug}: adopted`);
  }
  assert.match(ok(qs(dir, "render")), /UNCHANGED/);
  assert.ok(readStore(dir).questions.every((q) => q.applied?.commit), "every applied answer names its commit");
  assert.equal(git(dir, "status", "--porcelain"), "");
  const done = ok(st(dir, "finish"));
  assert.match(done, /PR {11}every slice is adopted: push adopt\/2026-12-07, open the pull request, then `.*finish --pr <url>`/);
  assert.doesNotMatch(done, /ASK/);
  assert.equal(runState(dir).status, "finished");

  // The dry run of the skill text: this pass needed no command ANSWERS.md does not name.
  const guide = read(root, ".claude/skills/adopt/ANSWERS.md").replace(/\s+/g, " ");
  assert.ok(ran.size >= 10, [...ran].join(", "));
  for (const command of ran) assert.ok(guide.includes(command), `ANSWERS.md lacks ${command}`);
  // The end of the pass, as sub-steps 2 and 4 have it.
  ok(qs(dir, "check"));
  ok(st(dir, "summary", "--out", ".claude/state/adopt-marathon-pr.md"));
  assert.match(ok(st(dir, "status")), /NEXT {9}push adopt\/2026-12-07 and open the pull request/);
  ok(st(dir, "finish", "--pr", "https://example.test/pr/2"));
});

/** Runs a command line as the scripts print it. */
function shell(dir, line) {
  const who = { GIT_AUTHOR_NAME: "Adopt", GIT_AUTHOR_EMAIL: "adopt@example.test", GIT_COMMITTER_NAME: "Adopt", GIT_COMMITTER_EMAIL: "adopt@example.test" };
  const r = spawnSync("sh", ["-c", line], { cwd: dir, encoding: "utf8", env: { ...process.env, ...who } });
  assert.equal(r.status, 0, `${line}: ${r.stdout}${r.stderr}`);
}
const printed = (out) => /^ {2}(git switch -c .*)$/m.exec(out)[1];

test("a revision that is blocked or refused is set aside, the later ones go on, and the next pass tries it again", () => {
  const dir = started(example((s) => {
    for (const slug of ["order", "billing"]) s.slices[slug].revise = { because: ["Q-001"], ids: [], terms: [] };
  }));
  const report = (slug, more) => write(dir, `.kataster/adopt/${RUN}/${slug}/report.json`, JSON.stringify({ report: "adopt-drafter", slice: slug, mode: "revise", ...more }));
  const empty = { result: "drafted", withdrawn: [], drafted: { ids: [], terms: [], adrs: [], docs: [] }, hotspots: [], builtOn: [], questions: [] };
  no(qs(dir, "revise-skip", "shared-kernel", "--reason", "x"), 1, /shared-kernel is not marked for revision/);
  no(qs(dir, "revise-skip", "order"), 2, /needs --reason/);

  assert.match(ok(qs(dir, "revise-next")), /^REVISE {7}order/);
  // The drafter wrote something and gave up; meanwhile the user types into the document.
  write(dir, "docs/engineering/conventions.md", "# half a revision\n");
  answerIn(dir, { "Q-003": "ok" });
  report("order", { result: "blocked", reason: "two readings" });
  const refused = no(qs(dir, "merge", "order", "--revise"), 1, /the drafter is blocked: two readings\nA revision that cannot be repaired is set aside:/);
  assert.match(refused, /revise-skip order --reason "<why>"/);
  const park = printed(refused);
  assert.match(park, /^git switch -c adopt\/2026-12-07-failed-order-revision && git add -A -- \. ':!docs\/domain\/adoption\/questions-2026-12-07\.md' && git commit -m "adopt order: refused revision" && git switch adopt\/2026-12-07$/);
  assert.equal(printed(no(qs(dir, "revise-skip", "order", "--reason", "two readings"), 1, /order is not set aside yet: its revision left files \(docs\/engineering\/conventions\.md\)/)), park);
  shell(dir, park);
  assert.equal(parseAnswers(read(dir, PAGE)).answers.get("Q-003"), "ok", "what was typed stays with the run branch");
  assert.match(git(dir, "show", "--stat", `${BRANCH}-failed-order-revision`), /conventions\.md/);

  const skipped = ok(qs(dir, "revise-skip", "order", "--reason", "two readings"));
  assert.match(skipped, /^SKIPPED {6}order – two readings; it stays drafted[^\n]*\nNEXT {9}git add -A && git commit -m "adopt order: revision set aside"\nTHEN {9}`.*revise-next`/);
  assert.deepEqual(readStore(dir).slices.order.revise, { because: ["Q-001"], ids: [], terms: [], skipped: { pass: 1, reason: "two readings" } });
  assert.match(read(dir, PAGE), /\| `order` \|[^|]*\| drafted, to revise \(set aside\) \|/);
  assert.ok(!existsSync(join(dir, REVISION)));
  assert.match(ok(qs(dir, "revise-skip", "order", "--reason", "again")), /set aside already/);
  commit(dir, "adopt order: revision set aside");

  // The later slice is revised; the one set aside is named and not offered.
  assert.match(ok(qs(dir, "revise-next")), /^SKIPPED {6}order – set aside: two readings; it stays drafted\nREVISE {7}billing/);
  report("billing", empty);
  ok(qs(dir, "merge", "billing", "--revise"));
  commit(dir, "adopt billing: revision");
  assert.match(ok(qs(dir, "revise-next")), /^SKIPPED {6}order[^\n]*\nNONE {9}no other slice is marked for revision\nNEXT {9}`.*frontier`/);
  assert.match(ok(qs(dir, "closable")), /DRAFTED {6}order – open: [^\n]* · to revise, set aside: two readings\n/);
  no(qs(dir, "adopted", "order"), 1, /its revision was set aside – the next pass/);
  assert.match(ok(st(dir, "summary")), /## Not revised\n[^]*- `order` – because of Q-001; set aside: two readings/);

  // A cut-off pass is the same pass; the next one tries again.
  ok(st(dir, "answers-start"));
  assert.match(ok(qs(dir, "revise-next")), /NONE {9}no other slice/);
  ok(st(dir, "finish"));
  started(dir);
  assert.match(ok(qs(dir, "revise-next")), /^REVISE {7}order – because of Q-001/);
  assert.equal(JSON.parse(read(dir, `.kataster/adopt/${RUN}/order/revise.json`)).skipped, undefined);

  // Blocked before anything was written: nothing to park.
  report("order", { result: "blocked", reason: "still two readings" });
  assert.doesNotMatch(no(qs(dir, "merge", "order", "--revise"), 1, /set aside:/), /git switch|git commit/);
  ok(qs(dir, "revise-skip", "order", "--reason", "still two readings"));
  commit(dir, "adopt order: revision set aside again");
  assert.equal(readStore(dir).slices.order.revise.skipped.pass, 2);
});

test("revise-skip refuses what it would leave unchecked, and a second attempt is parked beside the first", () => {
  const dir = started(example((s) => { s.slices.order.revise = { because: ["Q-001"], ids: [], terms: [] }; }));
  ok(qs(dir, "revise-next"));
  git(dir, "branch", `${BRANCH}-failed-order-revision`);
  write(dir, "docs/engineering/conventions.md", "# half a revision\n");
  assert.match(no(qs(dir, "revise-skip", "order", "--reason", "x"), 1, /park them/), /git switch -c adopt\/2026-12-07-failed-order-revision-2 && git add -A &&/);
  commit(dir, "the drafter committed");
  no(qs(dir, "revise-skip", "order", "--reason", "x"), 1, /HEAD moved since the revision of order started[^]*git log --stat [0-9a-f]{7}\.\.HEAD/);
  write(dir, "notes.txt", "x\n");
  rmSync(join(dir, REVISION));
  no(qs(dir, "revise-skip", "order", "--reason", "x"), 1, /changes no revision of order made \(notes\.txt\)/);
});

test("a rename applied for Q-002 marks `billing` and rechecks the applied answer that stood on it", () => {
  const dir = started(example((s) => s.questions[3].affects.ids.push("AGG-Order")));
  answerIn(dir, { "Q-002": "B", "Q-004": "ok" });
  ok(qs(dir, "sync"));

  resolveHotspot(dir, "HS-17");
  no(qs(dir, "applied", "Q-004", "--also", "HS-17"), 2, /a hotspot never counts as changed/);
  no(qs(dir, "applied", "Q-004", "--also", "nonsense"), 2, /neither an ID nor term:<word>/);
  no(qs(dir, "applied", "Q-004", "--also", "AGG-Nope,term:Nope"), 1, /holds: AGG-Nope, Nope/);
  assert.doesNotMatch(ok(qs(dir, "applied", "Q-004")), /REVISE|RECHECK/);
  commit(dir, "adopt answers: Q-004");

  const rename = (text) => text.replaceAll("AGG-Order", "AGG-Purchase").replaceAll("CMD-PlaceOrder", "CMD-PlacePurchase").replaceAll("EVT-OrderPlaced", "EVT-PurchasePlaced");
  write(dir, "docs/domain/events.yaml", rename(read(dir, "docs/domain/events.yaml")));
  edit(dir, "CONTEXT.md", "**Order**:\nWhat a customer places. [OPEN]", "**Purchase**:\nWhat a customer places.");
  const out = ok(skill(dir, "adopt-questions", ["applied", "Q-002", "--also", "term:Invoice"], LATE));
  assert.match(out, /APPLIED {6}Q-002 – changed: AGG-Order, EVT-OrderPlaced, CMD-PlaceOrder, Order, Invoice\n/);
  assert.match(out, /REVISE {7}billing – stands on AGG-Order, Order\nRECHECK {6}Q-004/);
  const stored = readStore(dir);
  assert.deepEqual([stored.slices.order.revise, stored.slices["shared-kernel"].revise], [null, null]);
  assert.deepEqual(question(dir, "Q-004").recheck, ["Q-002"]);
  commit(dir, "adopt answers: Q-002");

  assert.match(ok(qs(dir, "frontier")), /^RECHECK {6}Q-004 · slice billing – [^\n]*answered "ok" · its basis moved: Q-002\n[^]*THEN {9}an answer to recheck that stands is closed with `.*applied <Q>`/);
  assert.match(ok(qs(dir, "closable")), /DRAFTED {6}billing – open: Q-004 · to revise/);
  // Confirmed as it was: the same answer, recorded again.
  assert.match(ok(skill(dir, "adopt-questions", ["applied", "Q-004"], LATE)), /APPLIED {6}Q-004 – changed nothing/);
  assert.equal(question(dir, "Q-004").recheck, undefined);
  commit(dir, "adopt answers: Q-004 stands");
  assert.match(ok(qs(dir, "revise-next")), /REVISE {7}billing – because of Q-002/);

  // A revision that wrote nothing is called off by what is recorded next, and started again later.
  assert.ok(existsSync(join(dir, REVISION)));
  assert.match(ok(qs(dir, "sync")), /NEXT {9}git add -A && git commit -m "adopt answers: sync"\nTHEN {9}`.*revise-next`/);
  assert.ok(!existsSync(join(dir, REVISION)));
  commit(dir, "adopt answers: sync");
  assert.match(ok(qs(dir, "revise-next")), /REVISE {7}billing/);
});

test("answers typed where a hotspot was resolved elsewhere, and answers that are free or changed later", () => {
  const dir = started(example());
  resolveHotspot(dir, "HS-17");
  commit(dir, "resolved in a story");
  answerIn(dir, { "Q-004": "B", "Q-003": "only the support may do that" });
  no(qs(dir, "render"), 1, /is not overwritten[^]*Q-004: the document holds an answer the store does not/);
  const out = ok(qs(dir, "sync"));
  assert.match(out, /^ANSWERED {5}Q-003 free\nRECHECK {6}Q-004\n[^]*WARNING {6}Q-004: the answer differs/);
  assert.match(out, /NEXT {9}apply Q-003 alone/);
  assert.match(ok(qs(dir, "render")), /UNCHANGED/);
  assert.match(ok(qs(dir, "frontier")), /FREE {9}Q-003 · slice order – [^\n]*"only the support may do that"\nRECHECK {6}Q-004/);
  no(qs(dir, "sync", "--also", "x"), 2, /sync takes no --also/);
  no(qs(dir, "applied"), 2, /applied needs the ID/);
  no(qs(dir, "applied", "order"), 2, /not the ID of a question/);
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
