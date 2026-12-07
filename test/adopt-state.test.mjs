/** The run of the adopt marathon: its state and transitions, the draft gate and applied answers, as pure functions. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lib = (name) => import(pathToFileURL(resolve(here, "..", ".claude", "lib", name)).href);
const a = await lib("adopt-marathon.ts");
const { MarathonError, acquireLock, runName, writeJson } = await lib("marathon.ts");
const lease = await lib("lease.ts");

const NOW = "2026-12-07T08:00:00.000Z";
const LATER = "2026-12-07T10:00:00.000Z";

function frozen(value) {
  if (value && typeof value === "object") Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

const planned = (slug, position, dependsOn = [], extra = {}) => ({
  slug, kind: "package", target: `libs/${slug}`, dependsOn, position, reasons: [], files: 3, layers: ["src"], lenses: 3, ...extra,
});

/** kernel ← order ← billing ← report, and `catalog` on its own. */
const PLAN = {
  slices: [
    planned("kernel", 1),
    planned("order", 2, ["kernel"], { kind: "cluster", target: "order", library: "libs/money" }),
    planned("billing", 3, ["order"]),
    planned("catalog", 4),
    planned("report", 5, ["billing"]),
  ],
  left: [{ slug: "legacy", reason: "too large for one slice – needs a person to cut the scope" }],
  layered: false,
  notes: ["no dependency order: imports of Go are not read"],
};

const run = (limits = {}) => a.newAdoptRun({ run: "2026-12-07", branch: "adopt/2026-12-07", base: "main", now: NOW, limits });

/** Every transition leaves a valid state behind and its input as it was. */
function apply(name, state, ...args) {
  const result = a[name](frozen(structuredClone(state)), ...args);
  assert.deepEqual(a.adoptStateErrors(result.state ?? result), [], name);
  return result;
}

const withPlan = (limits) => apply("applyPlan", run(limits), PLAN);
const claimed = (state, slug, start = "c0") => apply("applyClaim", state, slug, start, NOW);
const LENS_FILES = ["structure.md", "language.md", "architecture.md"];
const inDraft = (state, slug, start) => apply("applyEvidence", claimed(state, slug, start), slug, LENS_FILES);
const merged = (state, slug, start) => apply("applyMergedStore", inDraft(state, slug, start), slug);

const draftedFacts = (extra = {}) => ({ current: "adopt/2026-12-07", dirty: [], head: "c1", aboveStart: true, stored: { questions: 2 }, ...extra });
const failedFacts = (extra = {}) => ({ current: "adopt/2026-12-07", dirty: [], head: "c0", parked: null, ...extra });
const drafted = (state, slug) => apply("applyDrafted", merged(state, slug), slug, draftedFacts(), LATER);
const failed = (state, slug) => apply("applyFailed", inDraft(state, slug), slug, "validation is red", failedFacts(), LATER);

const refused = (fn, pattern) => assert.throws(fn, (err) => err instanceof MarathonError && pattern.test(err.message), String(pattern));

test("a new run drafts, with the default limits", () => {
  const state = run();
  assert.deepEqual(a.adoptStateErrors(state), []);
  assert.equal(state.status, "running");
  assert.equal(state.phase, "draft");
  assert.deepEqual(state.limits, { maxSlices: 4, maxQuestions: 60, maxFailures: 2 });
  assert.deepEqual(run({ maxSlices: 9 }).limits, { maxSlices: 9, maxQuestions: 60, maxFailures: 2 });
});

test("adoptStateErrors names what is not a state", () => {
  const state = drafted(withPlan(), "kernel");
  const broken = (change) => {
    const copy = structuredClone(state);
    change(copy);
    return a.adoptStateErrors(copy).join("\n");
  };
  assert.notDeepEqual(a.adoptStateErrors(null), []);
  assert.match(broken((s) => (s.version = 2)), /version/);
  assert.match(broken((s) => (s.status = "paused")), /status/);
  assert.match(broken((s) => delete s.limits.maxQuestions), /maxQuestions/);
  assert.match(broken((s) => (s.budgetTokens = 1)), /unknown field/);
  assert.match(broken((s) => delete s.plan.slices[0].dependsOn), /dependsOn/);
  assert.match(broken((s) => delete s.slices.kernel.commit), /needs its commit/);
  assert.match(broken((s) => (s.slices.kernel = { outcome: "failed", at: NOW, passes: 1 })), /needs its reason/);
  assert.match(broken((s) => (s.slices.other = s.slices.kernel)), /not a slice of the plan/);
  const claim = { slug: "order", start: NOW, startCommit: "c1", phase: "draft", pass: 1 };
  assert.match(broken((s) => (s.claim = { ...claim, slug: "kernel" })), /has its result already/);
  assert.match(broken((s) => (s.claim = { ...claim, slug: "nothing" })), /not a slice of the plan/);
  assert.match(broken((s) => Object.assign(s, { claim, status: "waiting" })), /only a running drafting run/);
  assert.match(broken((s) => (s.status = "finished")), /needs stop/);
});

test("the plan is stored once", () => {
  const state = withPlan();
  assert.equal(state.plan.slices.length, 5);
  refused(() => a.applyPlan(state, PLAN), /plans once/);
});

test("only the next slice of the plan is claimed, one at a time", () => {
  refused(() => a.applyClaim(run(), "kernel", "c0", NOW), /no plan yet/);
  const state = withPlan();
  refused(() => a.applyClaim(state, "order", "c0", NOW), /that is kernel/);
  const one = claimed(state, "kernel");
  assert.deepEqual(one.claim, { slug: "kernel", start: NOW, startCommit: "c0", phase: "evidence", pass: 1 });
  refused(() => a.applyClaim(one, "order", "c0", NOW), /kernel is still claimed/);
  refused(() => a.applyClaim(drafted(state, "kernel"), "kernel", "c1", NOW), /drafted already/);
});

test("a slice below a failed one is blocked, and the run goes on past it", () => {
  const state = failed(drafted(withPlan({ maxSlices: 9 }), "kernel"), "order");
  const { slice, blocked } = a.nextSlice(state);
  assert.equal(slice.slug, "catalog");
  assert.deepEqual(blocked, [{ slug: "billing", waitsFor: "order" }, { slug: "report", waitsFor: "order" }]);
  refused(() => a.applyClaim(state, "billing", "c1", NOW), /waits for order/);
  const rest = drafted(state, "catalog");
  assert.equal(a.nextSlice(rest).slice, null);
  assert.match(a.stopReason(rest, a.adoptStopFacts(rest, 0)), /only blocked slices are left: billing waits for order, report waits for order/);
});

test("the drafter starts only when every lens has filed its report", () => {
  const state = claimed(withPlan(), "kernel");
  refused(() => a.applyEvidence(state, "kernel", ["structure.md"]), /no report of the lenses language, architecture/);
  refused(() => a.applyEvidence(state, "order", LENS_FILES), /order is not claimed \(open claim: kernel\)/);
  const draft = apply("applyEvidence", state, "kernel", LENS_FILES);
  assert.equal(draft.claim.phase, "draft");
  assert.equal(apply("applyEvidence", draft, "kernel", LENS_FILES).claim.phase, "draft");
  assert.deepEqual(a.missingLenses({ lenses: 5 }, LENS_FILES), ["data", "behaviour", "history"]);
});

test("a merged store moves the claim to the commit, and may be merged again", () => {
  refused(() => a.applyMergedStore(claimed(withPlan(), "kernel"), "kernel"), /evidence is not recorded/);
  const state = merged(withPlan(), "kernel");
  assert.equal(state.claim.phase, "commit");
  assert.equal(apply("applyMergedStore", state, "kernel").claim.phase, "commit");
  refused(() => a.applyEvidence(state, "kernel", LENS_FILES), /only its commit is missing/);
});

test("drafted is recorded only for a commit on the run branch that holds the slice", () => {
  const state = merged(withPlan(), "kernel");
  const cases = [
    [{ current: "main" }, /not on the run branch/],
    [{ dirty: ["CONTEXT.md"] }, /uncommitted changes: CONTEXT\.md/],
    [{ head: "c0" }, /no new commit above c0/],
    [{ aboveStart: false }, /no new commit above c0/],
    [{ head: null }, /no new commit above c0/],
    [{ stored: null }, /store at HEAD does not hold the slice/],
  ];
  for (const [facts, pattern] of cases) refused(() => a.applyDrafted(state, "kernel", draftedFacts(facts), LATER), pattern);
  refused(() => a.applyDrafted(claimed(withPlan(), "kernel"), "kernel", draftedFacts(), LATER), /evidence is not recorded/);

  const done = apply("applyDrafted", state, "kernel", draftedFacts(), LATER);
  assert.equal(done.claim, null);
  assert.deepEqual(done.slices.kernel, { outcome: "drafted", at: LATER, commit: "c1", passes: 1, questions: 2 });
});

test("failed is recorded only once the run branch is back at the start commit", () => {
  const state = inDraft(withPlan(), "kernel");
  refused(() => a.applyFailed(state, "kernel", " ", failedFacts(), LATER), /without a reason/);
  for (const facts of [{ current: "adopt/2026-12-07-failed-kernel" }, { dirty: ["CONTEXT.md"] }, { head: "c9" }]) {
    refused(() => a.applyFailed(state, "kernel", "red", failedFacts(facts), LATER), /git switch -c adopt\/2026-12-07-failed-kernel .*git switch adopt\/2026-12-07$/);
  }
  const parked = a.parkedBranch(state.branch, "kernel");
  const done = apply("applyFailed", state, "kernel", " validation is red ", failedFacts({ parked }), LATER);
  assert.equal(done.claim, null);
  assert.deepEqual(done.slices.kernel, { outcome: "failed", at: LATER, reason: "validation is red", passes: 1, parked });
  assert.equal(done.consecutiveFailures, 1);
  // A slice that failed before anything was written has nothing to park.
  const empty = apply("applyFailed", claimed(withPlan(), "kernel"), "kernel", "blocked", failedFacts(), LATER);
  assert.equal("parked" in empty.slices.kernel, false);
});

test("two failures in a row stop the run, a drafted slice resets them", () => {
  const reason = (state) => a.stopReason(state, a.adoptStopFacts(state, 0));
  const one = failed(withPlan({ maxSlices: 9 }), "kernel");
  assert.equal(reason(one), null); // catalog does not depend on kernel
  const two = failed(one, "catalog");
  assert.match(reason(two), /^2 slices in a row failed \(limit 2\)$/);

  const reset = drafted(failed(withPlan({ maxSlices: 9 }), "kernel"), "catalog");
  assert.equal(reset.consecutiveFailures, 0);
});

test("release gives the claim back as if it had not been taken", () => {
  const state = withPlan();
  assert.deepEqual(apply("applyRelease", inDraft(state, "kernel"), "kernel"), state);
  refused(() => a.applyRelease(state, "kernel"), /not claimed/);
});

test("stopReason checks failures, questions, the slice limit and the plan in that order", () => {
  const state = withPlan({ maxSlices: 1, maxQuestions: 60 });
  const facts = (open, s = state) => a.adoptStopFacts(s, open);
  assert.equal(a.stopReason(state, facts(59)), null);
  assert.equal(a.stopReason(state, facts(60)), "60 questions are unanswered (limit 60) – later slices would build on them");
  assert.equal(a.stopReason(state, facts(61)), "61 questions are unanswered (limit 60) – later slices would build on them");

  const one = drafted(state, "kernel");
  assert.equal(a.stopReason(one, facts(0, one)), "the run has started 1 slice (limit 1)");
  assert.match(a.stopReason(one, facts(60, one)), /unanswered/);
  assert.match(a.stopReason({ ...one, consecutiveFailures: 2 }, facts(60, one)), /in a row failed/);

  const empty = apply("applyPlan", run(), { slices: [], left: [], layered: false, notes: [] });
  assert.equal(a.stopReason(empty, facts(0, empty)), "there is nothing to adopt");
  let all = withPlan({ maxSlices: 9 });
  for (const slug of ["kernel", "order", "billing", "catalog", "report"]) all = drafted(all, slug);
  assert.equal(a.stopReason(all, facts(0, all)), "every planned slice is drafted or failed");
});

test("orphanAction: every way a claim was cut off", () => {
  const claim = (phase) => ({ slug: "kernel", start: NOW, startCommit: "c0", phase, pass: 1 });
  const facts = (extra = {}) => ({ head: "c0", dirty: [], reported: false, lensFiles: [], ...extra });
  const dirty = { dirty: ["CONTEXT.md"], lensFiles: LENS_FILES };

  assert.equal(a.orphanAction(claim("evidence"), facts()), "release");
  assert.equal(a.orphanAction(claim("evidence"), facts({ lensFiles: ["structure.md"] })), "evidence");
  assert.equal(a.orphanAction(claim("evidence"), facts({ lensFiles: LENS_FILES })), "evidence");
  assert.equal(a.orphanAction(claim("draft"), facts({ lensFiles: LENS_FILES })), "evidence");
  assert.equal(a.orphanAction(claim("draft"), facts(dirty)), "continue");
  assert.equal(a.orphanAction(claim("draft"), facts({ head: "c1" })), "continue");
  assert.equal(a.orphanAction(claim("draft"), facts({ ...dirty, reported: true })), "report");
  // a drafter that ended `blocked` without writing anything has a report as well
  assert.equal(a.orphanAction(claim("draft"), facts({ reported: true })), "report");
  assert.equal(a.orphanAction(claim("commit"), facts(dirty)), "commit");
  assert.equal(a.orphanAction(claim("commit"), facts({ head: "c1" })), "commit");
  assert.equal(a.orphanAction(claim("commit"), facts({ lensFiles: LENS_FILES })), "evidence");
});

test("resume carries the action out", () => {
  const facts = (extra = {}) => ({ head: "c0", dirty: [], reported: false, lensFiles: LENS_FILES, ...extra });
  const draft = inDraft(withPlan(), "kernel");
  const resume = (state, f) => apply("applyResume", state, f, LATER);

  const cut = resume(draft, facts({ dirty: ["CONTEXT.md"] }));
  assert.equal(cut.action, "continue");
  assert.deepEqual([cut.state.claim.phase, cut.state.claim.pass, cut.state.claim.resumed], ["draft", 2, 1]);
  const again = resume(cut.state, facts({ dirty: ["CONTEXT.md"] }));
  assert.deepEqual([again.state.claim.pass, again.state.claim.resumed], [3, 2]);

  const report = resume(draft, facts({ dirty: ["CONTEXT.md"], reported: true }));
  assert.deepEqual([report.action, report.state.claim.pass], ["report", 1]);
  const evidence = resume(draft, facts());
  assert.deepEqual([evidence.action, evidence.state.claim.phase], ["evidence", "evidence"]);
  const commit = resume(merged(withPlan(), "kernel"), facts({ dirty: ["CONTEXT.md"] }));
  assert.deepEqual([commit.action, commit.state.claim.phase], ["commit", "commit"]);
  const released = resume(claimed(withPlan(), "kernel"), facts({ lensFiles: [] }));
  assert.deepEqual([released.action, released.state.claim], ["release", null]);

  assert.equal(resume(withPlan(), null).action, null);
  refused(() => a.applyResume(draft, null, LATER), /facts of the claimed slice kernel/);
});

const ended = (state, openSlices, reason = "the run has started 4 slices (limit 4)") =>
  apply("applyFinish", state, { reason, openSlices }, LATER);

test("a drafting run ends waiting for the answers, or finished when it drafted nothing", () => {
  const state = drafted(withPlan(), "kernel");
  refused(() => a.applyFinish(claimed(state, "order"), { reason: "r", openSlices: 1 }, LATER), /order is still claimed/);
  refused(() => a.applyFinish(state, { openSlices: 1 }, LATER), /no reason to stop yet/);
  refused(() => a.applyFinish(state, { reason: "r", pr: "https://example.test/1", openSlices: 1 }, LATER), /opens no pull request/);

  const waiting = ended(state, 1, "limit");
  assert.equal(waiting.status, "waiting");
  assert.deepEqual(waiting.stop, { reason: "limit", at: LATER, pr: null });
  const nothing = ended(failed(withPlan(), "kernel"), 0);
  assert.equal(nothing.status, "finished");

  for (const next of [
    () => a.applyClaim(waiting, "order", "c1", NOW),
    () => a.applyResume(waiting, null, LATER),
    () => a.applyPlan(waiting, PLAN),
  ]) refused(next, /waits for the answers/);
  refused(() => a.applyFinish(waiting, { openSlices: 1 }, LATER), /waits for the answers already/);
  refused(() => a.applyClaim(nothing, "order", "c1", NOW), /is finished/);
});

test("the answers take a waiting run over and give it back while slices are drafted", () => {
  refused(() => a.applyAnswersStart(withPlan(), NOW), /still drafting/);
  const waiting = ended(drafted(withPlan(), "kernel"), 1, "limit");
  const answering = apply("applyAnswersStart", waiting, NOW);
  assert.deepEqual([answering.status, answering.phase], ["running", "answers"]);
  assert.deepEqual(apply("applyAnswersStart", answering, NOW), answering);
  refused(() => a.applyClaim(answering, "order", "c1", NOW), /applying the answers/);

  const again = apply("applyFinish", answering, { openSlices: 1 }, LATER);
  assert.deepEqual([again.status, again.stop.reason], ["waiting", "limit"]);

  const anyway = apply("applyFinish", again, { pr: "https://example.test/1", openSlices: 1 }, LATER);
  assert.deepEqual([anyway.status, anyway.stop.pr], ["finished", "https://example.test/1"]);

  const all = apply("applyFinish", answering, { openSlices: 0 }, LATER);
  assert.deepEqual([all.status, all.stop.pr], ["finished", null]);
  refused(() => a.applyFinish(all, { openSlices: 0 }, LATER), /finished already/);
  const withPr = apply("applyFinish", all, { pr: "https://example.test/2", openSlices: 0 }, "2026-12-08T00:00:00.000Z");
  assert.deepEqual(withPr.stop, { reason: "limit", at: LATER, pr: "https://example.test/2" });
  refused(() => a.applyAnswersStart(all, NOW), /is finished/);
});

test("nextStep says what a resumed orchestrator does", () => {
  const step = (state, open = 0) => a.nextStep(state, a.adoptStopFacts(state, open));
  assert.deepEqual(step(run()), { action: "plan" });
  const state = withPlan();
  assert.deepEqual(step(state), { action: "claim", slug: "kernel" });
  assert.deepEqual(step(inDraft(state, "kernel"), 99), { action: "work", slug: "kernel", phase: "draft" });
  assert.equal(step(state, 60).action, "stop");
  const waiting = ended(drafted(state, "kernel"), 1);
  assert.deepEqual(step(waiting), { action: "answers" });
  const answering = apply("applyAnswersStart", waiting, NOW);
  assert.deepEqual(step(answering), { action: "answers" });
  const done = apply("applyFinish", answering, { openSlices: 0 }, LATER);
  assert.deepEqual(step(done), { action: "open-pr" });
  assert.match(step(apply("applyFinish", done, { pr: "https://example.test/1", openSlices: 0 }, LATER)).reason, /example\.test/);
  assert.equal(step(ended(failed(state, "kernel"), 0)).action, "none");
});

const storeFixture = () => JSON.parse(readFileSync(join(here, "fixtures", "adopt", "store.json"), "utf8"));

test("the summary names what was drafted, failed and left, and what to answer first", () => {
  let state = drafted(withPlan({ maxSlices: 9 }), "kernel");
  state = failed(state, "order");
  state = ended(state, 1, "the user ended it");
  const store = storeFixture();
  const summary = a.renderSummary(state, store);
  const ids = a.unanswered(store, null).map((q) => q.id);
  assert.equal(ids.length, 4);

  assert.match(summary, /^# Adopt marathon 2026-12-07\n/);
  assert.match(summary, /`adopt\/2026-12-07` → `main` · started 2026-12-07 08:00 UTC · \*\*1 drafted\*\*, 1 failed, 4 left/);
  assert.match(summary, /\*\*Why drafting ended:\*\* the user ended it/);
  assert.match(summary, /\| `kernel` \| package `libs\/kernel` \| drafted \| 2 \| 1 \|/);
  assert.match(summary, /- `order` – validation is red\n/);
  assert.match(summary, /- `billing` – waits for `order`\n- `catalog` – not started\n- `report` – waits for `order`\n- `legacy` – too large/);
  assert.match(summary, /## Plan notes\n\n- no dependency order: imports of Go/);
  assert.match(summary, /4 of 4 questions unanswered, in `docs\/domain\/adoption\/questions-2026-12-07\.md`\. Run `\/adopt answers`/);
  assert.match(summary, /1\. \*\*Q-002\*\* \(impact 12 · term · slice `order`\) – /);
  assert.doesNotMatch(summary, /Still drafted|git branch -D/);
});

test("the summary names a parked draft and, once the run is finished, what stays drafted", () => {
  let state = drafted(withPlan(), "kernel");
  state = apply("applyFailed", inDraft(state, "order", "c1"), "order", "red", failedFacts({ head: "c1", parked: "adopt/2026-12-07-failed-order" }), LATER);
  assert.match(a.renderSummary(state, null), /the draft is kept on `adopt\/2026-12-07-failed-order` – `git branch -D adopt\/2026-12-07-failed-order` deletes it/);
  assert.match(a.renderSummary(state, null), /it is still running[\s\S]*## Questions\n\nThere are none\./);

  state = ended(drafted(state, "catalog"), 2);
  state = apply("applyFinish", apply("applyAnswersStart", state, NOW), { pr: "https://example.test/1", openSlices: 1 }, LATER);
  const store = storeFixture();
  store.slices.catalog = { ...store.slices.order, slug: "catalog", status: "adopted" };
  const summary = a.renderSummary(state, store);
  assert.match(summary, /## Still drafted[\s\S]*- `kernel` – `\/adopt libs\/kernel`\n\n/);
  assert.match(summary, /\| `catalog` \| package `libs\/catalog` \| adopted \|/);
  assert.doesNotMatch(summary, /Run `\/adopt answers`/);
  assert.match(a.renderSummary(withPlan(), null), /## Drafted\n\nNone\./);
});

test("the shared parts of the story marathon take the adopt run's names", () => {
  const day = new Date(2026, 11, 7);
  assert.deepEqual(runName(day, () => false), { run: "2026-12-07", branch: "marathon/2026-12-07" });
  assert.deepEqual(runName(day, (b) => b === "adopt/2026-12-07", "adopt"), { run: "2026-12-07-2", branch: "adopt/2026-12-07-2" });

  const dir = mkdtempSync(join(tmpdir(), "adopt-state-"));
  const file = join(dir, "state", "adopt-marathon.json");
  writeJson(file, run());
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), run());

  writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, host: hostname(), at: NOW }));
  assert.throws(() => acquireLock(file, { waitMs: 0, owner: "adopt-state.ts" }), /when no adopt-state\.ts is running/);
  assert.throws(() => acquireLock(file, { waitMs: 0 }), /when no marathon-state\.ts is running/);

  const held = lease.takeOrchestrator(null, "2026-12-07", "claude-code:a", NOW);
  assert.match(lease.orchestratorError(held, "2026-12-07", "claude-code:b", "adopt-state.ts resume"), /Take the run over with `adopt-state\.ts resume`/);
  assert.match(lease.orchestratorError(held, "2026-12-07", "claude-code:b"), /Take the run over with `marathon-state\.ts resume`/);

  assert.match(lease.ADOPT_STATE_FILE, /state[\\/]adopt-marathon\.json$/);
  assert.match(lease.ADOPT_LEASE_FILE, /state[\\/]adopt-marathon-lease\.json$/);
  assert.match(lease.ADOPT_REPORTS_DIR, /state[\\/]adopt-marathon-reports$/);
});

// --------------------------------------------------------------------------
// What a draft may write, the draft gate and applied answers
// --------------------------------------------------------------------------
const GLOSSARY_PATHS = ["CONTEXT.md", "./docs/glossary.md"];

test("isDraftPath: the documents of a draft, and nothing else", () => {
  const allowed = [
    "CONTEXT.md", "docs/glossary.md", "docs/domain/events.yaml", "docs/domain/event-storming.md",
    "docs/domain/context-map.as-is.md", "docs/architecture/data-model.md", "docs/engineering/conventions.md",
    "docs/product/vision.md", "docs/adr/0007-clock.md", "libs/billing/invoicing/AGENTS.md", "apps/shop/CLAUDE.md",
    ".claude/rules/order.md", ".kataster/adopt/2026-12-07/order/report.json",
  ];
  for (const path of allowed) assert.equal(a.draftPathError(path, GLOSSARY_PATHS), null, path);

  const refusals = [
    ["src/services/orderService.ts", /no code, tests or configuration/],
    ["test/order.test.ts", /no code, tests or configuration/],
    ["package.json", /no code, tests or configuration/],
    [".claude/project.json", /no code, tests or configuration/],
    [".claude/CLAUDE.md", /no code, tests or configuration/],
    [".claude/rules/deep/order.md", /no code, tests or configuration/],
    ["CLAUDE.md", /no code, tests or configuration/],
    ["docs/adr/README.md", /no code, tests or configuration/],
    ["docs/architecture/repo-map.json", /no code, tests or configuration/],
    ["libs/AGENTS.md/../../src/a.ts", /no code, tests or configuration/],
    ["docs/domain/context-map.md", /target context map is never written/],
    ["docs/stories/ST-001-order.md", /writes no stories/],
    ["docs/stories/AGENTS.md", /writes no stories/],
    ["docs/domain/adoption/questions-2026-12-07.json", /not the drafter's/],
    ["docs/domain/gap-register.md", /comes with \/adopt answers/],
    ["docs/architecture/boundaries.yaml", /adds no checks/],
    ["docs/architecture/boundaries-baseline.json", /adds no checks/],
    ["docs/engineering/checks.yaml", /adds no checks/],
    ["AGENTS.md", /root AGENTS\.md holds hard conventions/],
    ["../elsewhere/AGENTS.md", /outside the repository/],
    ["/etc/AGENTS.md", /outside the repository/],
  ];
  for (const [path, pattern] of refusals) {
    assert.match(a.draftPathError(path, GLOSSARY_PATHS) ?? "allowed", pattern, path);
    assert.equal(a.isDraftPath(path, GLOSSARY_PATHS), false, path);
  }
  // A glossary entry opens no door that is shut.
  assert.equal(a.isDraftPath("docs/stories/glossary.md", ["docs/stories/glossary.md"]), false);
});

const START_MODEL = {
  bounded_contexts: [{ id: "BC-Kernel" }],
  aggregates: [{ id: "AGG-Plan", status: "target" }],
  hotspots: [],
};
const ORDER = { id: "AGG-Order", context: "BC-Ordering", status: "as-is", evidence: ["orderRepository.save"] };
const HS = { id: "HS-12", question: "Who owns the lines?", refs: ["AGG-Order"] };
const drafterQuestion = (key, extra = {}) => ({
  key, kind: "boundary", question: "Does an order own its lines?",
  evidence: [{ ref: "src/repositories/orderRepository.ts:44" }],
  options: [
    { key: "A", answer: "It does.", consequence: "The draft stays.", keepsDraft: true },
    { key: "B", answer: "Unclear for now.", consequence: "The hotspot stays open.", keepsDraft: false, keepsOpen: true },
  ],
  recommended: "A", affects: { ids: ["AGG-Order"], terms: ["Order"] }, anchor: { hotspot: "HS-12" }, after: [],
  ...extra,
});

/** A draft of one slice that passes the gate. */
function draft() {
  return {
    slug: "order",
    mode: "draft",
    report: {
      report: "adopt-drafter", slice: "order", mode: "draft", result: "drafted",
      drafted: { ids: ["BC-Ordering", "AGG-Order"], terms: ["Order"], adrs: ["0007"], docs: ["libs/billing/order/AGENTS.md"] },
      hotspots: ["HS-12"], builtOn: [], withdrawn: [],
      questions: [
        drafterQuestion("q1"),
        drafterQuestion("q2", {
          kind: "architecture", question: "Is the clock a decision?", anchor: { adr: "0007" }, affects: { ids: [], terms: [] },
          options: [
            { key: "A", answer: "yes", consequence: "stays", keepsDraft: true },
            { key: "B", answer: "no", consequence: "goes", keepsDraft: false },
          ],
        }),
      ],
      notes: [],
    },
    startCommit: "c0",
    head: "c0",
    changed: [
      "CONTEXT.md", "docs/domain/events.yaml", "docs/adr/0007-clock.md", "libs/billing/order/AGENTS.md",
      "docs/stories/BACKLOG.md",
    ],
    rendered: ["docs/stories/BACKLOG.md"],
    glossaryPaths: ["CONTEXT.md"],
    invalid: [],
    before: structuredClone(START_MODEL),
    after: {
      bounded_contexts: [{ id: "BC-Kernel" }, { id: "BC-Ordering" }],
      aggregates: [{ id: "AGG-Plan", status: "target" }, { ...ORDER }],
      hotspots: [{ ...HS }],
    },
    glossary: [{ term: "Order", text: "**Order**:\nWhat a customer places." }],
    startAdrs: [{ file: "0001-events.md", title: "Events", status: "accepted" }],
    adrs: [{ file: "0001-events.md", title: "Events", status: "accepted" }, { file: "0007-clock.md", title: "Clock", status: "proposed" }],
    added: { ids: ["BC-Ordering", "AGG-Order", "HS-12"], terms: ["Order"] },
    reused: { ids: [], terms: [] },
    store: { version: 1, run: "2026-12-07", branch: "adopt/2026-12-07", base: "main", slices: {}, questions: [] },
  };
}

function gate(change = () => {}) {
  const facts = draft();
  change(facts);
  return a.draftErrors(frozen(facts)).join("\n");
}
const touches = (path) => (f) => f.changed.push(path);

test("draftErrors: a clean draft passes, and so does a package doc three directories deep", () => {
  assert.equal(gate(), "");
  assert.equal(gate(touches("apps/shop/modules/order/AGENTS.md")), "");
});

test("draftErrors: every hard rule of the brief has its error", () => {
  const rules = {
    "no production code": [touches("src/services/orderService.ts"), /^src\/services\/orderService\.ts: a draft changes no code, tests or configuration/],
    "no tests": [touches("test/order.test.ts"), /^test\/order\.test\.ts: a draft changes no code, tests or configuration/],
    "no checks": [touches("docs/engineering/checks.yaml"), /checks\.yaml: a draft adds no checks/],
    "never target": [(f) => (f.after.aggregates[1].status = "target"), /AGG-Order is `target` – a draft never writes a target/],
    "never target, not by omission": [(f) => delete f.after.aggregates[1].status, /AGG-Order has no status, which means `target`/],
    "as-is with evidence, or the validation is red": [(f) => (f.invalid = ["AGG-Order: status 'as-is' needs evidence"]), /events\.yaml is not valid: AGG-Order: status 'as-is' needs evidence/],
    "unresolved has an open hotspot with a question": [(f) => {
      f.after.aggregates[1].status = "unresolved";
      f.after.hotspots[0].refs = [];
    }, /slice order: AGG-Order is unresolved and has no open hotspot with a question/],
    "no inference as a fact: a hotspot has a question": [(f) => f.report.questions.shift(), /slice order: HS-12 has no question/],
    "no inference as a fact: a question has evidence": [(f) => (f.report.questions[0].evidence = []), /question q1: evidence/],
    "no inference as a fact: an [OPEN] term has a question": [(f) => (f.glossary[0].text += " [OPEN]"), /term 'Order' is \[OPEN\] and has no question/],
    "no inference as a fact: an ADR is a proposal": [(f) => (f.adrs[1].status = "accepted"), /0007-clock\.md: an ADR of a draft is `status: proposed`/],
    "no inference as a fact: a hotspot is not resolved": [(f) => (f.after.hotspots[0].status = "resolved"), /HS-12: a draft resolves no hotspot/],
    "one slice": [(f) => (f.report.slice = "billing"), /for slice 'billing', not 'order' – a draft is one slice of the plan/],
    "no stories": [touches("docs/stories/ST-001-order.md"), /a draft writes no stories/],
    "never the target map": [touches("docs/domain/context-map.md"), /the target context map is never written/],
    "never the root AGENTS.md": [touches("AGENTS.md"), /AGENTS\.md: the root AGENTS\.md holds hard conventions/],
  };
  for (const [rule, [change, pattern]] of Object.entries(rules)) assert.match(gate(change), pattern, rule);
});

test("draftErrors: the checkout, what the hooks render and the existing decisions", () => {
  assert.match(gate((f) => (f.head = "c1")), /HEAD is 'c1', not the slice's start commit c0/);
  assert.match(gate((f) => (f.rendered = [])), /docs\/stories\/BACKLOG\.md: a draft writes no stories/);
  assert.match(gate((f) => {
    f.changed.push("docs/domain/gap-register.md");
  }), /gap-register\.md: the gap register comes/);
  assert.equal(gate((f) => {
    f.changed.push("docs/domain/gap-register.md");
    f.rendered.push("docs/domain/gap-register.md");
  }), "");
  // Rendered covers only what the hooks render.
  assert.match(gate((f) => {
    f.changed.push("src/a.ts");
    f.rendered.push("src/a.ts");
  }), /src\/a\.ts: a draft changes no code/);

  assert.match(gate((f) => (f.after.aggregates[0].status = "as-is")), /AGG-Plan was `target`/);
  assert.match(gate((f) => f.after.aggregates.shift()), /AGG-Plan was `target`/);
  assert.match(gate((f) => (f.after.aggregates[0].invariants = ["x"])), /AGG-Plan is `target`/);
  assert.match(gate(touches("docs/adr/0001-events.md")), /0001-events\.md: a draft does not change or remove an existing ADR/);
  const unreadable = gate((f) => {
    f.after = null;
    f.invalid = ["invalid YAML"];
  });
  assert.match(unreadable, /events\.yaml is not valid: invalid YAML/);
  assert.doesNotMatch(unreadable, /AGG-Plan/);
});

test("draftErrors: the report matches the diff and its questions are anchored", () => {
  assert.match(gate((f) => f.report.drafted.ids.push("EVT-OrderPlaced")), /claims the ID 'EVT-OrderPlaced', which the diff does not contain/);
  assert.match(gate((f) => f.report.drafted.terms.push("Invoice")), /claims the term 'Invoice'/);
  assert.match(gate((f) => f.report.drafted.adrs.push("0001")), /claims the ADR '0001'/);
  assert.match(gate((f) => f.report.drafted.docs.push(".claude/rules/order.md")), /claims the document '\.claude\/rules\/order\.md'/);
  assert.match(gate((f) => f.report.hotspots.push("HS-13")), /claims the hotspot 'HS-13'/);

  assert.match(gate((f) => (f.report.questions[0].anchor = {})), /question q1: .*keepsOpen/);
  assert.match(gate((f) => {
    f.report.questions[0].anchor = {};
    delete f.report.questions[0].options[1].keepsOpen;
  }), /question q1: a boundary question needs a hotspot/);
  assert.match(gate((f) => f.report.questions[0].affects.ids.push("AGG-Nope")), /question q1: affected ID 'AGG-Nope' does not exist/);
  assert.match(gate((f) => (f.report.builtOn = ["Q-099"])), /builtOn 'Q-099' is no question/);
  assert.match(gate((f) => {
    f.before.hotspots = [{ id: "HS-3", question: "?", status: "resolved" }];
    f.after.hotspots.push({ ...f.before.hotspots[0] });
    f.report.questions.push(drafterQuestion("q3", { question: "Again?", anchor: { hotspot: "HS-3" } }));
  }), /question q3: HS-3 is resolved – a question needs an open hotspot/);

  assert.match(gate((f) => delete f.report.hotspots), /report: required field 'hotspots'/);
  assert.match(gate((f) => (f.report.result = "done")), /report: result/);
  assert.match(gate((f) => (f.mode = "revise")), /report is of a draft, but this is a revise/);
  assert.deepEqual(a.draftErrors({ ...draft(), report: null }).length > 0, true);
});

test("draftErrors: a blocked report needs its reason and no more", () => {
  const blocked = { report: "adopt-drafter", slice: "order", mode: "draft", result: "blocked", reason: "the scope is two domains" };
  assert.equal(gate((f) => {
    f.report = blocked;
    f.changed.push("src/a.ts");
  }), "");
  const { reason, ...bare } = blocked;
  assert.match(gate((f) => (f.report = bare)), /report: required field 'reason'/);
});

test("draftErrors: a revision may reword its own proposal and close the hotspot of a question it withdraws", () => {
  const asked = draft().report.questions.map(({ key, ...fields }, i) => (
    { ...fields, id: `Q-00${i + 1}`, slice: "order", answer: null, applied: null }
  ));
  const record = {
    slug: "order", kind: "package", target: "libs/order", status: "drafted", commit: "c0",
    drafted: { ids: ["AGG-Order", "HS-12"], terms: ["Order"], adrs: ["0007"], docs: [] },
    reused: { ids: [], terms: [] }, builtOn: [], revise: { because: ["Q-009"], ids: [], terms: [] }, revisions: 0,
  };
  const revision = (f) => {
    f.mode = "revise";
    f.store.slices.order = structuredClone(record);
    f.store.questions = structuredClone(asked);
    f.before = structuredClone(f.after);
    f.after.hotspots[0] = { ...HS, status: "resolved", resolution: "moot" };
    f.startAdrs = structuredClone(f.adrs);
    f.added = { ids: [], terms: [] };
    f.changed = ["docs/domain/events.yaml", "docs/adr/0007-clock.md"];
    f.rendered = [];
    f.report = {
      ...f.report, mode: "revise", withdrawn: ["Q-001"], questions: [],
      drafted: { ids: ["AGG-Order"], terms: [], adrs: ["0007"], docs: [] },
    };
  };
  assert.equal(gate(revision), "");
  assert.match(gate((f) => {
    revision(f);
    f.report.withdrawn = [];
  }), /HS-12: a draft resolves no hotspot/);
  assert.match(gate((f) => {
    revision(f);
    f.store.slices.order.drafted.adrs = [];
    f.report.drafted.adrs = [];
  }), /0007-clock\.md: a draft does not change or remove an existing ADR/);

  // What it renames, a later slice may still ask about; an earlier one may not.
  const elsewhere = (order) => (f) => {
    revision(f);
    const other = { ...structuredClone(record), slug: "billing", drafted: { ids: [], terms: [], adrs: [], docs: [] }, revise: null };
    const own = f.store.slices.order;
    f.store.slices = order === "later" ? { order: own, billing: other } : { billing: other, order: own };
    f.store.questions.push({ ...structuredClone(asked[0]), id: "Q-003", slice: "billing", kind: "term", anchor: {}, affects: { ids: ["AGG-Gone"], terms: [] } });
    delete f.store.questions.at(-1).options[1].keepsOpen;
  };
  assert.equal(gate(elsewhere("later")), "");
  assert.match(gate(elsewhere("earlier")), /Q-003: affected ID 'AGG-Gone' does not exist/);
  assert.match(gate((f) => {
    revision(f);
    f.store.slices = {};
  }), /has no draft to revise/);
});

const appliedQuestion = (answer, extra = {}) => {
  const { key, ...fields } = drafterQuestion("q1", { kind: "boundary" });
  fields.options.push({ key: "C", answer: "That is the boundary you want.", consequence: "target", keepsDraft: false });
  return { ...fields, id: "Q-003", slice: "order", answer: answer && { at: NOW, text: answer.option ?? "x", ...answer }, applied: null, ...extra };
};
const accept = { form: "accept", option: "A" };
const stillOpen = { form: "option", option: "B" };
const wantIt = { form: "option", option: "C" };
const resolved = { ...HS, status: "resolved", resolution: "It does." };
const appliedTo = (answer, { aggregate = {}, hotspot = resolved, question = {}, ...facts } = {}) => a.appliedErrors(frozen({
  question: appliedQuestion(answer, question),
  before: { aggregates: [{ ...ORDER }], hotspots: [{ ...HS }] },
  after: { aggregates: [{ ...ORDER, ...aggregate }], hotspots: hotspot ? [hotspot] : [] },
  glossary: [],
  adrs: [],
  ...facts,
})).join("\n");

test("appliedErrors: the anchor is closed, or still open for 'still unclear'", () => {
  assert.equal(appliedTo(accept), "");
  assert.match(appliedTo(accept, { hotspot: HS }), /Q-003: HS-12 is still open/);
  assert.match(appliedTo(accept, { hotspot: null }), /HS-12 is gone from events\.yaml/);
  assert.equal(appliedTo(stillOpen, { hotspot: HS, aggregate: { status: "unresolved" } }), "");
  assert.match(appliedTo(stillOpen), /option B leaves HS-12 open – it must not be resolved/);
  assert.match(appliedTo({ form: "free" }, { hotspot: HS }), /HS-12 is still open/);

  const term = { question: { anchor: { term: "Order" } } };
  assert.equal(appliedTo(accept, { ...term, glossary: [{ term: "Order", text: "A thing." }] }), "");
  assert.equal(appliedTo(accept, term), "", "renamed or removed");
  assert.match(appliedTo(accept, { ...term, glossary: [{ term: "Order", text: "A thing. [OPEN]" }] }), /'Order' is still marked \[OPEN\]/);

  const adr = (status) => ({ question: { anchor: { adr: "0007" } }, adrs: [{ file: "0007-clock.md", title: "Clock", status }] });
  assert.equal(appliedTo(accept, adr("accepted")), "");
  assert.equal(appliedTo(accept, adr("rejected")), "");
  assert.match(appliedTo(accept, adr("proposed")), /ADR 0007 is still proposed/);
  assert.match(appliedTo(accept, { ...adr("accepted"), adrs: [] }), /ADR 0007 is gone/);

  assert.match(appliedTo(null), /no answer to apply/);
  assert.match(appliedTo({ form: "talk" }), /goes to the live round/);
  assert.match(appliedTo(accept, { question: { withdrawn: { at: NOW, reason: "moot" } } }), /withdrawn/);
});

test("appliedErrors: target only through a boundary answer that names the aggregate and that the user chose", () => {
  const target = { aggregate: { status: "target" } };
  const became = /AGG-Order became `target`/;
  assert.equal(appliedTo(wantIt, target), "");
  assert.equal(appliedTo({ form: "free" }, target), "");
  assert.match(appliedTo(accept, target), became);
  assert.match(appliedTo(stillOpen, { ...target, hotspot: HS }), became);
  assert.match(appliedTo(wantIt, { ...target, question: { kind: "lifecycle" } }), became);
  assert.match(appliedTo(wantIt, { ...target, question: { affects: { ids: [], terms: [] } } }), became);
  assert.match(appliedTo(wantIt, { aggregate: { status: undefined }, question: { kind: "term" } }), became);
  const second = { after: { aggregates: [{ ...ORDER }, { id: "AGG-OrderLine", status: "target" }], hotspots: [resolved] } };
  assert.match(appliedTo(wantIt, second), /AGG-OrderLine became `target`/);
  const already = { before: { aggregates: [{ ...ORDER, status: "target" }] }, ...target, question: { kind: "term" } };
  assert.equal(appliedTo(accept, already), "", "it was target before");
});
