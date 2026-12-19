import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { currentRound, decideReview, isMinorRound, stopReason } from "../.claude/orchestrator/decide.ts";
import { TransitionError, newStory, transition } from "../.claude/orchestrator/machine.ts";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import { PHASES } from "../.claude/orchestrator/types.ts";
import { schemaErrors } from "../.claude/lib/json-schema.ts";
import { MAX_FIX_PASSES, reviewNext } from "../.claude/lib/marathon.ts";

const here = dirname(fileURLToPath(import.meta.url));
const orchestrator = resolve(here, "..", ".claude", "orchestrator");

const NOW = "2026-12-15T10:00:00.000Z";
const limits = (o = {}) => ({
  maxStories: 6, maxFixRounds: 3, maxFailures: 3, gateFoundation: true, budgetUsd: null, budgetTokens: null,
  stepTimeoutMinutes: 60, gateTimeoutMinutes: 20, rateLimitWaitMinutes: 60, ...o,
});
const candidate = (o = {}) => ({ id: "ST-001", title: "Place an order", type: "domain", status: "ready", lane: "full", aggregate: "AGG-ORDER", feature: null, touches: ["src/orders/**"], openDeps: [], ...o });

/** A story in `phase`, as the driver would have left it. */
function at(phase, o = {}) {
  const base = newStory(candidate(o.candidate));
  const { candidate: _c, ...rest } = o;
  const started = phase === "planned" ? {} : { branch: "story/st-001", worktree: "/w/st-001", slot: 0 };
  return { ...base, ...started, phase, pendingReviewers: ["code-reviewer"], ...rest };
}

const output = (o = {}) => ({
  result: "ready", summary: "built", criteria: [], resolved: [], decisions: [], questions: [], newTerms: [], adrProposals: [], interactions: [], riskFound: "", ...o,
});
const question = (kind = "domain") => ({
  question: "Which rule applies?", kind, evidence: "story text",
  options: [{ key: "A", answer: "one", consequence: "x" }, { key: "B", answer: "two", consequence: "y" }], recommended: "A",
});
let counter = 0;
const finding = (o = {}) => ({
  id: `CR-${++counter}`, agent: "code-reviewer", stillOpen: false, severity: "minor", fixNow: false, mergeBlocker: null,
  area: "orders", file: "src/orders/place.ts", line: null, finding: "something is off", source: "ADR-1", suggestion: "fix it", ...o,
});
const record = (agent, o = {}) => ({ agent, round: 1, at: NOW, verdict: "pass", findings: [], questions: [], ...o });
const gateResult = (name, ok, summary = "") => ({ name, ok, summary, excerpt: ok ? "" : "FAIL some test" });
const report = (ok, o = {}) => ({
  ok, at: NOW, commit: "abc123", durationMs: 10, logFile: "gates/st-001-01.log", unproven: [], flaky: [],
  results: ok ? [gateResult("committed", true), gateResult("verify", true)] : [gateResult("committed", true), gateResult("verify", false, "test: 2 files red")],
  ...o,
});

const EVENTS = {
  started: { type: "started", branch: "story/st-001", worktree: "/w/st-001", slot: 1 },
  "setup-failed": { type: "setup-failed", detail: "npm install failed" },
  implemented: { type: "implemented", output: output(), session: "sess-1" },
  "step-failed": { type: "step-failed", step: "implement", kind: "step-failed", detail: "timeout twice" },
  gates: { type: "gates", report: report(false) },
  reviewed: { type: "reviewed", review: record("code-reviewer") },
  "merge-conflict": { type: "merge-conflict", files: ["src/a.ts"] },
  merged: { type: "merged", commit: "deadbeef" },
  answered: { type: "answered", answers: [{ id: "Q-001", question: "Which rule?", answer: "A" }], fresh: false },
  resumed: { type: "resumed" },
  retry: { type: "retry" },
};

/** Table 5.2 – the only (phase, event) pairs that do not throw. `merging` + `step-failed` is T08's addition: a merge that fails for another reason than a conflict. */
const ALLOWED = {
  planned: ["started", "setup-failed", "resumed"],
  implementing: ["implemented", "step-failed", "resumed"],
  verifying: ["gates", "resumed"],
  reviewing: ["step-failed", "reviewed", "resumed"],
  merging: ["gates", "merge-conflict", "merged", "step-failed", "resumed"],
  done: [],
  blocked: ["answered", "retry"],
};

const deepFreeze = (v) => {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    Object.values(v).forEach(deepFreeze);
  }
  return v;
};
const go = (story, event, lim = limits()) => transition(story, event, lim, NOW);

// --------------------------------------------------------------------------
// The table: every phase × event
// --------------------------------------------------------------------------
test("every pair of phase and event is allowed by table 5.2 or throws a TransitionError", () => {
  assert.deepEqual(Object.keys(ALLOWED).sort(), [...PHASES].sort(), "the table names every phase");
  for (const phase of PHASES) {
    for (const [type, event] of Object.entries(EVENTS)) {
      const story = deepFreeze(at(phase, { blocked: phase === "blocked" ? { kind: "question", detail: "d", from: "implementing", at: NOW } : null }));
      const input = JSON.stringify(story);
      const frozen = deepFreeze(structuredClone(event));
      if (ALLOWED[phase].includes(type)) {
        const next = go(story, frozen);
        assert.ok(PHASES.includes(next.phase), `${phase} + ${type}`);
        assert.notEqual(next, story);
      } else {
        assert.throws(() => go(story, frozen), TransitionError, `${phase} + ${type}`);
      }
      assert.equal(JSON.stringify(story), input, `${phase} + ${type} leaves the input alone`);
    }
  }
});

test("a pair the table allows only under a condition throws when the condition fails", () => {
  assert.throws(() => go(at("merging"), { type: "gates", report: report(true) }), TransitionError, "a green run in merging is no event");
  assert.throws(() => go(at("reviewing", { pendingReviewers: ["acceptance-tester"] }), EVENTS.reviewed), TransitionError, "the reviewer is not due");
  assert.throws(() => go(at("reviewing", { pendingReviewers: [] }), EVENTS.reviewed), TransitionError);
});

// --------------------------------------------------------------------------
// Rows of 5.2
// --------------------------------------------------------------------------
test("planned: started sets branch, worktree and slot and keeps the order; setup-failed blocks", () => {
  const planned = at("planned", { order: { kind: "answers", answers: [] } });
  const next = go(planned, EVENTS.started);
  assert.equal(next.phase, "implementing");
  assert.deepEqual([next.branch, next.worktree, next.slot], ["story/st-001", "/w/st-001", 1]);
  assert.deepEqual(next.order, planned.order);
  const failed = go(planned, EVENTS["setup-failed"]);
  assert.equal(failed.phase, "blocked");
  assert.deepEqual(failed.blocked, { kind: "setup", detail: "npm install failed", from: "planned", at: NOW });
});

test("implementing: ready appends what the builder reported and goes to verifying", () => {
  const out = output({
    decisions: [{ question: "q", decision: "d", why: "w" }],
    newTerms: [{ term: "Order", meaning: "m" }],
    adrProposals: [{ title: "t", why: "w" }],
  });
  const next = go(at("implementing"), { type: "implemented", output: out, session: "sess-9" });
  assert.equal(next.phase, "verifying");
  assert.equal(next.builderSession, "sess-9");
  assert.deepEqual([next.decisions, next.newTerms, next.adrProposals], [out.decisions, out.newTerms, out.adrProposals]);
  const again = go(next.phase === "verifying" ? { ...next, phase: "implementing" } : next, { type: "implemented", output: out, session: "sess-9" });
  assert.equal(again.decisions.length, 1, "what a second pass reports again is held once");
});

test("implementing: blocked and spec-wrong block with their kind", () => {
  const blocked = go(at("implementing"), { type: "implemented", session: "s", output: output({ result: "blocked", summary: "needs a decision", questions: [question()] }) });
  assert.deepEqual(blocked.blocked, { kind: "question", detail: "needs a decision", from: "implementing", at: NOW });
  const wrong = go(at("implementing"), { type: "implemented", session: "s", output: output({ result: "spec-wrong", summary: "scenario 2 contradicts 1", questions: [question()] }) });
  assert.equal(wrong.blocked.kind, "spec");
  assert.equal(wrong.builderSession, null, "only a ready result sets the session");
});

test("riskFound raises the lane to full, names the reason and opens both reviewers", () => {
  for (const lane of ["fast", "light"]) {
    const next = go(at("implementing", { lane, pendingReviewers: lane === "fast" ? [] : ["code-reviewer"] }), { type: "implemented", session: "s", output: output({ riskFound: "touches the payment export" }) });
    assert.equal(next.lane, "full");
    assert.equal(next.laneRaised, "touches the payment export");
    assert.deepEqual(next.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  }
  const full = go(at("implementing", { lane: "full" }), { type: "implemented", session: "s", output: output({ riskFound: "more risk" }) });
  assert.equal(full.laneRaised, null, "a lane that is full already is not raised");
  const none = go(at("implementing", { lane: "light" }), { type: "implemented", session: "s", output: output({ riskFound: "  " }) });
  assert.equal(none.lane, "light", "blank is empty");
});

test("a conflict round marks the branch as merged-in and brings the code reviewer back unless the lane is fast", () => {
  const order = { kind: "conflict", files: ["src/a.ts"] };
  const implemented = { type: "implemented", session: "s", output: output() };
  const light = go(at("implementing", { lane: "light", order, pendingReviewers: [] }), implemented);
  assert.equal(light.mergedIn, true);
  assert.deepEqual(light.pendingReviewers, ["code-reviewer"]);
  const full = go(at("implementing", { lane: "full", order, pendingReviewers: ["acceptance-tester"] }), implemented);
  assert.deepEqual(full.pendingReviewers, ["code-reviewer", "acceptance-tester"], "the code reviewer comes first and nobody is dropped");
  const fast = go(at("implementing", { lane: "fast", order, pendingReviewers: [] }), implemented);
  assert.equal(fast.mergedIn, true);
  assert.deepEqual(fast.pendingReviewers, []);
  const raised = go(at("implementing", { lane: "fast", order, pendingReviewers: [] }), { ...implemented, output: output({ riskFound: "risk" }) });
  assert.deepEqual(raised.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  const other = go(at("implementing", { order: { kind: "gates", failed: [] }, pendingReviewers: [] }), implemented);
  assert.equal(other.mergedIn, false);
});

test("step-failed blocks an implementing, reviewing or merging story with the kind of the event", () => {
  for (const phase of ["implementing", "reviewing", "merging"]) {
    for (const kind of ["invalid-output", "step-failed"]) {
      const next = go(at(phase), { type: "step-failed", step: phase === "implementing" ? "implement" : "code-reviewer", kind, detail: "boom" });
      assert.deepEqual(next.blocked, { kind, detail: "boom", from: phase, at: NOW });
      assert.equal(next.phase, "blocked");
    }
  }
});

test("a review that fails half way: the reviewers who gave theirs are due again, so the next round holds their findings", () => {
  const fix = finding({ severity: "major" });
  const story = at("reviewing", { pendingReviewers: ["acceptance-tester"], reviews: [record("code-reviewer", { verdict: "fix", findings: [fix] })] });
  const blocked = go(story, { type: "step-failed", step: "acceptance-tester", kind: "step-failed", detail: "timeout twice" });
  assert.deepEqual(blocked.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  assert.equal(blocked.reviews.length, 1, "the review stays");
  const first = go(at("reviewing", { pendingReviewers: ["code-reviewer", "acceptance-tester"] }), { type: "step-failed", step: "code-reviewer", kind: "step-failed", detail: "x" });
  assert.deepEqual(first.pendingReviewers, ["code-reviewer", "acceptance-tester"], "nobody reviewed yet: nothing changes");
});

test("verifying: green gates go to reviewing, or to merging when no reviewer is due; unproven criteria become notes once", () => {
  const green = report(true, { unproven: ["docs updated"] });
  const reviewing = go(at("verifying", { pendingReviewers: ["code-reviewer"] }), { type: "gates", report: green });
  assert.equal(reviewing.phase, "reviewing");
  assert.deepEqual(reviewing.notes, ["criterion proven by a note only: docs updated"]);
  const merging = go(at("verifying", { pendingReviewers: [] }), { type: "gates", report: green });
  assert.equal(merging.phase, "merging");
  assert.deepEqual(go({ ...merging, phase: "verifying" }, { type: "gates", report: green }).notes, merging.notes, "the same note is not added twice");
});

test("red gates send the story back with the failed results; the round counts", () => {
  for (const phase of ["verifying", "merging"]) {
    const rep = report(false);
    const next = go(at(phase, { fixRounds: 1 }), { type: "gates", report: rep });
    assert.equal(next.phase, "implementing", phase);
    assert.equal(next.fixRounds, 2);
    assert.deepEqual(next.order, { kind: "gates", failed: [rep.results[1]] });
  }
});

test("maxFixRounds is the hard limit for every way back to implementing", () => {
  const sends = [
    ["verifying", { type: "gates", report: report(false) }],
    ["merging", { type: "gates", report: report(false) }],
    ["merging", { type: "merge-conflict", files: ["a"] }],
    ["reviewing", { type: "reviewed", review: record("code-reviewer", { verdict: "fix", findings: [finding({ severity: "blocker" })] }) }],
  ];
  for (const max of [0, 1, 3]) {
    for (const [phase, event] of sends) {
      const lim = limits({ maxFixRounds: max });
      let story = at(phase);
      let returns = 0;
      for (let i = 0; i <= max + 1; i++) {
        const next = go({ ...story, phase, pendingReviewers: ["code-reviewer"] }, event, lim);
        if (next.phase === "blocked") {
          assert.equal(next.blocked.kind, "fix-rounds");
          assert.equal(next.blocked.from, phase);
          break;
        }
        assert.equal(next.phase, "implementing");
        returns += 1;
        story = next;
      }
      assert.equal(returns, max, `${phase} + ${event.type} with maxFixRounds ${max}`);
      assert.equal(story.fixRounds, max);
    }
  }
});

test("reviewing: a review that leaves another reviewer due is stored and the story stays", () => {
  const next = go(at("reviewing", { pendingReviewers: ["code-reviewer", "acceptance-tester"] }), { type: "reviewed", review: record("code-reviewer") });
  assert.equal(next.phase, "reviewing");
  assert.deepEqual(next.pendingReviewers, ["acceptance-tester"]);
  assert.equal(next.reviews.length, 1);
});

test("reviewing: the last review decides – merge, fix, block", () => {
  const merge = go(at("reviewing", { pendingReviewers: ["code-reviewer"] }), { type: "reviewed", review: record("code-reviewer", { findings: [finding({ fixNow: false })] }) });
  assert.equal(merge.phase, "merging");
  assert.equal(merge.notes.length, 1, "the other minor is noted");
  assert.match(merge.notes[0], /^minor CR-\d+ src\/orders\/place\.ts: something is off$/);

  const fix = go(at("reviewing"), { type: "reviewed", review: record("code-reviewer", { verdict: "fix", findings: [finding({ severity: "major" })] }) });
  assert.equal(fix.phase, "implementing");
  assert.equal(fix.order.kind, "findings");
  assert.equal(fix.fixRounds, 1);
  assert.equal(fix.minorRound, false);

  const blocked = go(at("reviewing"), { type: "reviewed", review: record("code-reviewer", { verdict: "block", questions: [question("technical")] }) });
  assert.equal(blocked.phase, "blocked");
  assert.equal(blocked.blocked.kind, "review-block");
});

test("a technical question is noted with the reviewer's recommendation, in a merge and in a fix round", () => {
  const asks = (o) => go(at("reviewing"), { type: "reviewed", review: record("code-reviewer", { questions: [question("technical"), question("domain")], ...o }) });
  const q = question("technical");
  const note = `question noted: ${q.question} – ${q.options.find((o) => o.key === q.recommended).answer}`;
  const merge = asks({});
  assert.equal(merge.phase, "merging");
  assert.deepEqual(merge.notes, [note], "the domain question is for the question document, not a note");
  const fix = asks({ verdict: "fix", findings: [finding({ severity: "blocker", mergeBlocker: "rule-bypass" })] });
  assert.equal(fix.phase, "implementing");
  assert.deepEqual(fix.notes, [note]);
  assert.deepEqual(asks({ verdict: "block" }).notes, [], "with `block` the question is the reason, not a note");
});

test("a fix round puts the reviewers that must look again back in line and keeps the minors it does not take", () => {
  const major = finding({ severity: "major" });
  const note = finding({ severity: "minor" });
  const fix = go(at("reviewing", { pendingReviewers: ["acceptance-tester"], reviews: [record("code-reviewer", { findings: [major, note] })] }), {
    type: "reviewed", review: record("acceptance-tester", { verdict: "fix", findings: [] }),
  });
  assert.deepEqual(fix.pendingReviewers, ["acceptance-tester"]);
  assert.equal(fix.notes.length, 1);
  assert.match(fix.notes[0], new RegExp(note.id));
  assert.deepEqual(fix.order.findings.map((f) => f.id), [major.id]);
});

test("the round for fixNow minors alone is used once", () => {
  const minor = finding({ fixNow: true });
  const first = go(at("reviewing"), { type: "reviewed", review: record("code-reviewer", { findings: [minor] }) });
  assert.equal(first.phase, "implementing");
  assert.equal(first.minorRound, true);
  assert.deepEqual(first.pendingReviewers, [], "nobody reviews that pass again");
  const second = go({ ...first, phase: "reviewing", pendingReviewers: ["code-reviewer"] }, { type: "reviewed", review: record("code-reviewer", { round: 2, findings: [finding({ fixNow: true })] }) });
  assert.equal(second.phase, "merging", "the second one is noted");
  assert.equal(second.notes.length, 1);
  const atMax = go(at("reviewing", { fixRounds: 3 }), { type: "reviewed", review: record("code-reviewer", { findings: [finding({ fixNow: true })] }) });
  assert.equal(atMax.phase, "merging", "no story is blocked for a minor");
});

test("a block keeps the reviewers of the round due, so a retry looks at the story again", () => {
  const stillOpen = finding({ severity: "blocker", stillOpen: true });
  const blocked = go(at("reviewing", { pendingReviewers: ["acceptance-tester"], reviews: [record("code-reviewer", { findings: [stillOpen] })] }), {
    type: "reviewed", review: record("acceptance-tester"),
  });
  assert.equal(blocked.blocked.kind, "still-open");
  assert.deepEqual(blocked.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  const fixRounds = go(at("reviewing", { fixRounds: 3 }), { type: "reviewed", review: record("code-reviewer", { verdict: "fix", findings: [finding({ severity: "blocker", mergeBlocker: "security" })] }) });
  assert.equal(fixRounds.blocked.kind, "fix-rounds");
  assert.deepEqual(fixRounds.pendingReviewers, ["code-reviewer"], "the merge blocker has to be reviewed again after a retry");
});

test("merging: a conflict goes back to work with the files, a merge ends in done", () => {
  const conflict = go(at("merging"), { type: "merge-conflict", files: ["src/a.ts", "src/b.ts"] });
  assert.equal(conflict.phase, "implementing");
  assert.deepEqual(conflict.order, { kind: "conflict", files: ["src/a.ts", "src/b.ts"] });
  const merged = go(at("merging"), EVENTS.merged);
  assert.equal(merged.phase, "done");
  assert.equal(merged.mergeCommit, "deadbeef");
  assert.deepEqual([merged.worktree, merged.slot, merged.branch], [null, null, "story/st-001"]);
});

test("blocked: answered and retry go back to work on the branch, or to planned without one", () => {
  const blocked = (o = {}) => at("blocked", { fixRounds: 3, blocked: { kind: "fix-rounds", detail: "d", from: "reviewing", at: NOW }, builderSession: "sess-1", ...o });
  const answers = EVENTS.answered.answers;

  // A block of the review or the round limit is one more round (T12): the rounds used stay counted.
  const limited = go(blocked(), EVENTS.answered);
  assert.deepEqual([limited.phase, limited.fixRounds, limited.blocked], ["implementing", 4, null]);

  const kept = go(blocked({ blocked: { kind: "question", detail: "d", from: "implementing", at: NOW } }), EVENTS.answered);
  assert.equal(kept.phase, "implementing");
  assert.deepEqual(kept.order, { kind: "answers", answers });
  assert.equal(kept.fixRounds, 0);
  assert.equal(kept.blocked, null);
  assert.equal(kept.builderSession, "sess-1");

  for (const story of [blocked(), blocked({ branch: null, worktree: null, slot: null })]) {
    const fresh = go(story, { ...EVENTS.answered, fresh: story.branch !== null });
    assert.equal(fresh.phase, "planned");
    assert.deepEqual([fresh.branch, fresh.worktree, fresh.slot, fresh.builderSession], [null, null, null, null]);
    assert.deepEqual(fresh.order, { kind: "answers", answers });
    assert.equal(fresh.fixRounds, 0);
    assert.equal(fresh.blocked, null);
  }

  const resumed = go(blocked(), EVENTS.retry);
  assert.deepEqual([resumed.phase, resumed.order, resumed.fixRounds, resumed.blocked], ["implementing", { kind: "resume" }, 0, null]);
  const rebuilt = go(blocked({ branch: null, worktree: null, slot: null }), EVENTS.retry);
  assert.deepEqual([rebuilt.phase, rebuilt.order, rebuilt.fixRounds, rebuilt.blocked], ["planned", { kind: "build" }, 0, null]);
});

test("resumed: `build` becomes `resume` and the session is dropped; every other order and every later phase stays", () => {
  const running = (phase, order) => at(phase, { order, builderSession: "sess-1", fixRounds: 2 });
  const built = go(running("implementing", { kind: "build" }), EVENTS.resumed);
  assert.deepEqual([built.phase, built.order, built.builderSession, built.fixRounds], ["implementing", { kind: "resume" }, null, 2]);
  for (const order of [{ kind: "gates", failed: [] }, { kind: "findings", findings: [finding()] }, { kind: "conflict", files: ["a.ts"] }, { kind: "answers", answers: [] }]) {
    const next = go(running("implementing", order), EVENTS.resumed);
    assert.deepEqual([next.order, next.builderSession], [order, null]);
  }
  for (const phase of ["planned", "verifying", "reviewing", "merging"]) {
    const story = running(phase, { kind: "build" });
    assert.deepEqual(go(story, EVENTS.resumed), story);
  }
});

test("retry keeps what the story still owes: findings no reviewer looks at again must not be merged unfixed", () => {
  const blocked = (kind, from, o = {}) => at("blocked", { fixRounds: 3, builderSession: "sess-1", pendingReviewers: [], blocked: { kind, detail: "d", from, at: NOW }, ...o });
  const findings = { kind: "findings", findings: [finding({ severity: "major" })] };
  // The step that had the findings to fix failed, or the round limit held them back.
  for (const story of [blocked("step-failed", "implementing", { order: findings }), blocked("invalid-output", "implementing", { order: findings }), blocked("fix-rounds", "reviewing", { stalled: findings })]) {
    const next = go(story, EVENTS.retry);
    assert.deepEqual([next.phase, next.order, next.fixRounds, next.builderSession, next.stalled], ["implementing", findings, 0, null, undefined]);
  }
  // A finding that survived its fix round goes to the builder again.
  const open = finding({ severity: "blocker", stillOpen: true });
  const still = go(blocked("still-open", "reviewing", { reviews: [record("code-reviewer", { findings: [open] })] }), EVENTS.retry);
  assert.deepEqual(still.order, { kind: "findings", findings: [open] });
  // A conflict's merge was aborted with the block: `merging` meets it again.
  const conflict = go(blocked("fix-rounds", "merging", { stalled: { kind: "conflict", files: ["a.ts"] } }), EVENTS.retry);
  assert.deepEqual([conflict.phase, conflict.order], ["merging", { kind: "resume" }]);
  // A step of a later phase leaves nothing of the order open.
  assert.deepEqual(go(blocked("step-failed", "reviewing", { order: findings }), EVENTS.retry).order, { kind: "resume" });
});

test("a fresh start gets the lane's reviewers back and forgets the merged-in branch", () => {
  const spent = at("blocked", { lane: "full", pendingReviewers: [], minorRound: true, mergedIn: true, blocked: { kind: "question", detail: "d", from: "reviewing", at: NOW } });
  const fresh = go(spent, { ...EVENTS.answered, fresh: true });
  assert.deepEqual(fresh.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  assert.equal(fresh.minorRound, false);
  assert.equal(fresh.mergedIn, false);
});

test("newStory starts a story from its candidate with the reviewers of its lane", () => {
  const story = newStory(candidate({ lane: "full", touches: ["a/**"] }));
  assert.deepEqual([story.phase, story.order, story.fixRounds, story.branch, story.blocked], ["planned", { kind: "build" }, 0, null, null]);
  assert.deepEqual(story.pendingReviewers, ["code-reviewer", "acceptance-tester"]);
  assert.deepEqual(newStory(candidate({ lane: "light" })).pendingReviewers, ["code-reviewer"]);
  assert.deepEqual(newStory(candidate({ lane: "fast" })).pendingReviewers, []);
  const c = candidate();
  const s = newStory(c);
  s.touches.push("x");
  assert.deepEqual(c.touches, ["src/orders/**"], "the candidate is not shared");
  assert.equal(JSON.stringify(Object.keys(story).sort()), JSON.stringify([
    "adrProposals", "blocked", "branch", "conflictKeys", "decisions", "feature", "fixRounds", "id", "interactions", "lane", "laneRaised", "mergeCommit", "mergedIn", "minorRound",
    "newTerms", "notes", "order", "pendingReviewers", "phase", "reviews", "slot", "steps", "title", "touches", "type", "worktree", "builderSession",
  ].sort()), "every field of StoryRun is set");
});

// --------------------------------------------------------------------------
// decideReview – table 5.4
// --------------------------------------------------------------------------
const decide = (records, o = {}, lim = limits()) => decideReview(at("reviewing", { reviews: records, ...o }), lim);

test("decideReview: the first row that applies wins", () => {
  // 1 – a blocking finding that is still open
  const open = finding({ severity: "major", stillOpen: true });
  assert.deepEqual(decide([record("code-reviewer", { findings: [open], verdict: "block" })]), {
    next: "block", kind: "still-open", detail: `${open.id} (src/orders/place.ts) still open after the fix round that was to fix it`,
  });
  // 2 – a block verdict
  const blockRound = decide([record("acceptance-tester", { verdict: "block", questions: [question("technical")] })]);
  assert.equal(blockRound.kind, "review-block");
  assert.match(blockRound.detail, /^acceptance-tester says the story cannot be solved as it is: Which rule applies\?$/);
  const technical = decide([record("code-reviewer", { verdict: "fix", findings: [finding({ severity: "blocker" })], questions: [question("technical")] })]);
  assert.equal(technical.next, "fix", "a question does not keep the findings from their fix round");
  // no question blocks by itself
  for (const kind of ["domain", "product", "technical"]) assert.deepEqual(decide([record("code-reviewer", { questions: [question(kind)] })]), { next: "merge" });
  // 5 – nothing to do
  assert.deepEqual(decide([record("code-reviewer"), record("acceptance-tester")]), { next: "merge" });
});

test("decideReview: a blocker, a major, a merge blocker or an acceptance tester's fix sends findings back", () => {
  const major = finding({ severity: "major" });
  const minorNow = finding({ fixNow: true });
  const minorLater = finding();
  const d = decide([record("code-reviewer", { findings: [major, minorNow, minorLater] }), record("acceptance-tester")]);
  assert.equal(d.next, "fix");
  assert.deepEqual(d.findings.map((f) => f.id), [major.id, minorNow.id], "the minor without fixNow stays out");
  assert.deepEqual(d.again, [], "a major alone does not call a reviewer back");

  const mb = finding({ severity: "blocker", mergeBlocker: "injection" });
  assert.deepEqual(decide([record("code-reviewer", { findings: [mb] }), record("acceptance-tester")]).again, ["code-reviewer"]);
  assert.deepEqual(decide([record("code-reviewer"), record("acceptance-tester", { verdict: "fix", findings: [finding({ agent: "acceptance-tester", severity: "major" })] })]).again, ["acceptance-tester"]);
  assert.deepEqual(
    decide([record("code-reviewer", { findings: [mb] }), record("acceptance-tester", { verdict: "fix", findings: [] })]).again,
    ["code-reviewer", "acceptance-tester"], "in reviewer order",
  );
  // the acceptance tester says fix with a fixNow minor only: not the minor round
  const gap = decide([record("acceptance-tester", { verdict: "fix", findings: [finding({ agent: "acceptance-tester", fixNow: true })] })]);
  assert.equal(gap.next, "fix");
  assert.deepEqual(gap.again, ["acceptance-tester"]);
  assert.equal(isMinorRound(gap), false);
});

test("decideReview: a pass is no pass with an open blocker (E12)", () => {
  const d = decide([record("acceptance-tester", { verdict: "pass", findings: [finding({ agent: "acceptance-tester", severity: "major" })] })]);
  assert.equal(d.next, "fix");
  const mb = decide([record("code-reviewer", { verdict: "pass", findings: [finding({ severity: "blocker", mergeBlocker: "privacy" })] })]);
  assert.deepEqual([mb.next, mb.again], ["fix", ["code-reviewer"]]);
});

test("decideReview: fixNow minors get one round of their own, never at the limit", () => {
  const minor = finding({ fixNow: true });
  const d = decide([record("code-reviewer", { findings: [minor, finding()] })]);
  assert.deepEqual([d.next, d.findings.map((f) => f.id), d.again, isMinorRound(d)], ["fix", [minor.id], [], true]);
  assert.deepEqual(decide([record("code-reviewer", { findings: [minor] })], { minorRound: true }), { next: "merge" });
  assert.deepEqual(decide([record("code-reviewer", { findings: [minor] })], { fixRounds: 3 }), { next: "merge" });
  assert.equal(decide([record("code-reviewer", { findings: [minor] })], { fixRounds: 2 }).next, "fix");
  assert.equal(decide([record("code-reviewer", { findings: [minor] })], { fixRounds: 0 }, limits({ maxFixRounds: 0 })).next, "merge");
  assert.equal(isMinorRound({ next: "merge" }), false);
});

test("decideReview: a still-open minor is no block – only blocking findings that survive their fix round are", () => {
  const survivor = finding({ fixNow: true, stillOpen: true });
  const d = decide([record("code-reviewer", { findings: [survivor] })]);
  assert.equal(d.next, "fix");
  assert.equal(isMinorRound(d), true);
  assert.equal(decide([record("code-reviewer", { findings: [finding({ severity: "blocker", mergeBlocker: "security", stillOpen: true })] })]).kind, "still-open");
});

test("decideReview judges the records of the highest round only", () => {
  const old = record("code-reviewer", { round: 1, verdict: "fix", findings: [finding({ severity: "blocker" })] });
  const now = record("acceptance-tester", { round: 2 });
  assert.deepEqual(currentRound({ reviews: [old, now] }), [now]);
  assert.deepEqual(decide([old, now]), { next: "merge" });
  assert.deepEqual(currentRound({ reviews: [] }), []);
  assert.throws(() => decide([]), /no review/);
});

// --------------------------------------------------------------------------
// Parity with the marathon's reviewNext
// --------------------------------------------------------------------------
/** What the marathon records of a review: the verdict in its words, the counts from the findings. */
function legacy(r, at) {
  const f = r.findings;
  const count = (sev) => f.filter((x) => x.severity === sev).length;
  return {
    agent: r.agent,
    verdict: r.agent === "code-reviewer" ? (count("blocker") ? "fix-blockers-first" : "ready-to-merge") : r.verdict === "fix" ? "not-accepted" : "accepted",
    blocker: count("blocker"), major: count("major"), minor: count("minor"), question: r.questions.length,
    mergeBlocker: f.filter((x) => x.mergeBlocker).length,
    fixNow: f.filter((x) => x.severity === "minor" && x.fixNow).length,
    stillOpen: f.filter((x) => x.stillOpen).length,
    at,
  };
}

const cr = (verdict, ...findings) => ({ agent: "code-reviewer", verdict, findings, questions: [] });
const at_ = (verdict, ...findings) => ({ agent: "acceptance-tester", verdict, findings: findings.map((f) => ({ ...f, agent: "acceptance-tester" })), questions: [] });
const blocker = (o = {}) => finding({ severity: "blocker", ...o });
const major = (o = {}) => finding({ severity: "major", ...o });
const minor = (o = {}) => finding(o);
const mb = (o = {}) => finding({ severity: "blocker", mergeBlocker: "security", ...o });

const PARITY = [
  { name: "clean round", round: [cr("pass"), at_("pass")], expect: "merge" },
  { name: "a blocker", round: [cr("fix", blocker()), at_("pass")], expect: "fix:" },
  { name: "a major and a gap", round: [cr("fix", major()), at_("fix", major())], expect: "fix:acceptance-tester" },
  { name: "a merge blocker", round: [cr("fix", mb()), at_("pass")], expect: "fix:code-reviewer" },
  { name: "the acceptance tester does not accept", round: [cr("pass"), at_("fix", major())], expect: "fix:acceptance-tester" },
  { name: "fixNow minors alone", round: [cr("pass", minor({ fixNow: true })), at_("pass")], expect: "fix-minor" },
  { name: "the minor round is spent", round: [cr("pass", minor({ fixNow: true }))], minorPass: true, expect: "merge" },
  { name: "minors that stay noted", round: [cr("pass", minor(), minor()), at_("pass", minor())], expect: "merge" },
  { name: "a blocker with both fix passes used", round: [cr("fix", blocker())], fixPasses: 2, expect: "block:fix-rounds" },
  { name: "the same blocker after its fix pass", prior: [cr("fix", blocker())], round: [cr("fix", blocker({ stillOpen: true }))], fixPasses: 1, expect: "block:still-open" },
  { name: "fixNow minors with both fix passes used", round: [cr("pass", minor({ fixNow: true }))], fixPasses: 2, expect: "merge" },
  { name: "a merge blocker and a gap", round: [cr("fix", mb()), at_("fix", major())], fixPasses: 1, expect: "fix:code-reviewer+acceptance-tester" },
  { name: "a major from the acceptance tester that accepts", round: [cr("pass"), at_("pass", major())], expect: "fix:" },
  { name: "a new finding in a re-review gets its pass", prior: [at_("fix", major())], round: [at_("fix", major())], fixPasses: 1, expect: "fix:acceptance-tester" },
];

test("the marathon's reviewNext and decideReview give the same outcome for 14 review rounds", () => {
  assert.equal(MAX_FIX_PASSES, 2, "the parity is stated for the marathon's limit of 2");
  assert.ok(PARITY.length >= 12);
  for (const c of PARITY) {
    // the marathon
    const claim = {
      branch: "story/st-001", start: "2026-12-15T09:00:00.000Z", attempts: 1, passStart: "2026-12-15T10:10:00.000Z",
      fixPasses: c.fixPasses ?? 0, minorPass: c.minorPass ?? false,
      reviews: [...(c.prior ?? []).map((r) => legacy(r, "2026-12-15T10:00:00.000Z")), ...c.round.map((r) => legacy(r, "2026-12-15T10:20:00.000Z"))],
    };
    const old = reviewNext(claim);
    const marathon =
      old.action === "merge" ? "merge"
      : old.action === "escalate" ? `block:${old.reason === "still-open" ? "still-open" : "fix-rounds"}`
      : old.fix === "minor" ? "fix-minor"
      : `fix:${old.again.join("+")}`;

    // the orchestrator: the last review of the round arrives as an event
    const records = (list, round) => list.map((r) => record(r.agent, { round, verdict: r.verdict, findings: r.findings, questions: r.questions }));
    const last = c.round.at(-1);
    const story = at("reviewing", {
      pendingReviewers: [last.agent], fixRounds: c.fixPasses ?? 0, minorRound: c.minorPass ?? false,
      reviews: [...records(c.prior ?? [], 1), ...records(c.round.slice(0, -1), 2)],
    });
    const next = go(story, { type: "reviewed", review: records([last], 2)[0] }, limits({ maxFixRounds: MAX_FIX_PASSES }));
    const orchestrated =
      next.phase === "merging" ? "merge"
      : next.phase === "blocked" ? `block:${next.blocked.kind}`
      : next.minorRound && !story.minorRound ? "fix-minor"
      : `fix:${next.pendingReviewers.join("+")}`;

    assert.equal(marathon, c.expect, `${c.name}: reviewNext`);
    assert.equal(orchestrated, c.expect, `${c.name}: decideReview`);
  }
});

// --------------------------------------------------------------------------
// stopReason
// --------------------------------------------------------------------------
const runOf = (o = {}) => ({
  version: 1, run: "r", integrationBranch: "staffellauf/2026-12-15", integrationWorktree: "/w/integration", base: "main", baseCommit: "abc",
  harness: "opencode", parallel: 1, limits: limits(), status: "running", startedAt: NOW, only: null, stories: {}, consecutiveBlocked: 0, stop: null, pr: null, ...o,
});
const facts = (o = {}) => ({ integrationRed: null, harnessUnavailable: null, interrupted: false, usage: null, next: { id: "ST-009", type: "domain" }, ...o });
const reason = (run, f) => stopReason(run, f)?.reason ?? null;

test("stopReason: nothing stops a run that has room and a next story", () => {
  assert.equal(stopReason(runOf(), facts()), null);
});

test("stopReason names each reason, and the first that applies wins", () => {
  const order = [
    ["integration-red", { integrationRed: "tree differs" }],
    ["harness-unavailable", { harnessUnavailable: "401" }],
    ["interrupted", { interrupted: true }],
    ["budget", { usage: { tokens: 2_000_000, costUsd: null } }],
    ["nothing-left", { next: null }],
  ];
  const run = runOf({ limits: limits({ budgetTokens: 1_000_000, maxFailures: 1 }), consecutiveBlocked: 1 });
  let all = facts();
  for (const [, extra] of order.slice(0, 4)) all = { ...all, ...extra };
  // peel the reasons off from the top
  assert.equal(reason(run, { ...all, next: null }), "integration-red");
  assert.equal(reason(run, { ...all, integrationRed: null, next: null }), "harness-unavailable");
  assert.equal(reason(run, { ...all, integrationRed: null, harnessUnavailable: null, next: null }), "interrupted");
  assert.equal(reason(run, { ...all, integrationRed: null, harnessUnavailable: null, interrupted: false, next: null }), "budget");
  assert.equal(reason(run, { ...all, integrationRed: null, harnessUnavailable: null, interrupted: false, usage: null, next: null }), "max-failures");
  assert.equal(reason(runOf(), facts({ next: null })), "nothing-left");
  assert.equal(stopReason(runOf(), facts({ integrationRed: "tree differs" })).detail, "tree differs");
});

test("stopReason: budgets, failures in a row, the story limit", () => {
  const tokens = runOf({ limits: limits({ budgetTokens: 1_000_000 }) });
  assert.equal(reason(tokens, facts({ usage: { tokens: 999_999, costUsd: null } })), null);
  assert.equal(reason(tokens, facts({ usage: { tokens: 1_000_000, costUsd: null } })), "budget");
  assert.match(stopReason(tokens, facts({ usage: { tokens: 1_500_000, costUsd: null } })).detail, /1\.50M of 1\.00M/);
  const usd = runOf({ limits: limits({ budgetUsd: 5 }) });
  assert.equal(reason(usd, facts({ usage: { tokens: 1, costUsd: 4.99 } })), null);
  assert.equal(reason(usd, facts({ usage: { tokens: 1, costUsd: 5 } })), "budget");
  assert.equal(reason(usd, facts({ usage: { tokens: 1, costUsd: null } })), null, "without a price only the token budget counts");
  assert.equal(reason(runOf({ consecutiveBlocked: 2 }), facts()), null);
  assert.equal(reason(runOf({ consecutiveBlocked: 3 }), facts()), "max-failures");

  const started = Object.fromEntries(["ST-001", "ST-002"].map((id) => [id, at("done", { id })]));
  const full = runOf({ limits: limits({ maxStories: 2 }), stories: started });
  assert.equal(reason(full, facts()), "max-stories");
  assert.equal(reason(full, facts({ next: { id: "ST-002", type: "domain" } })), null, "a story the run started already is no new one");
  assert.equal(reason(runOf({ limits: limits({ maxStories: 3 }), stories: started }), facts()), null);
  assert.equal(reason(full, facts({ next: null })), "nothing-left", "the limit stops a story that would start; without one the run is simply done");
});

test("stopReason: the foundation gate holds after a merged tech task unless the next story is one", () => {
  const foundation = (o = {}) => runOf({ stories: { "ST-001": at("done", { id: "ST-001", type: "tech-task", ...o }) } });
  assert.equal(reason(foundation(), facts()), "foundation-gate");
  assert.match(stopReason(foundation(), facts()).detail, /ST-001 merged and ST-009 is no foundation task/);
  assert.equal(reason(foundation(), facts({ next: { id: "ST-009", type: "tech-task" } })), null);
  assert.equal(reason(runOf({ limits: limits({ gateFoundation: false }), stories: foundation().stories }), facts()), null);
  assert.equal(reason(foundation({ phase: "blocked" }), facts()), null, "only a merged tech task counts");
  assert.equal(reason(runOf({ stories: { "ST-001": at("done", { id: "ST-001", type: "domain" }) } }), facts()), null);
});

// --------------------------------------------------------------------------
// Schemas
// --------------------------------------------------------------------------
const validImplement = () => output({
  criteria: [{ criterion: "Order is placed", kind: "test", ref: "test/place.test.ts#ST-001: Order is placed" }],
  resolved: [{ id: "CR-1", action: "fixed", note: "" }],
  decisions: [{ question: "q", decision: "d", why: "w" }],
  questions: [question("technical")],
  newTerms: [{ term: "Order", meaning: "a placed basket" }],
  adrProposals: [{ title: "t", why: "w" }],
  interactions: [{ story: "ST-002", effect: "ST-002 must read the new status" }],
});
const validReview = () => ({
  verdict: "fix", summary: "one major", previous: [{ id: "CR-1", state: "still-open" }],
  findings: [
    { severity: "major", fixNow: false, mergeBlocker: null, area: "orders", file: "src/a.ts", line: 12, finding: "f", source: "ADR-1", suggestion: "s" },
    { severity: "blocker", fixNow: false, mergeBlocker: "security", area: "orders", file: "src/a.ts", line: null, finding: "f", source: "ADR-1", suggestion: "s" },
  ],
  questions: [question("product")],
  interactions: [{ story: "ST-002", effect: "ST-002 must read the new status" }],
});

test("each schema accepts a complete example", () => {
  assert.deepEqual(schemaErrors(validImplement(), IMPLEMENT_SCHEMA), []);
  assert.deepEqual(schemaErrors(validReview(), REVIEW_SCHEMA), []);
  assert.deepEqual(schemaErrors(output(), IMPLEMENT_SCHEMA), [], "empty lists and an empty riskFound are fine");
});

test("each required field of each object is missing in exactly one error", () => {
  /** Every (path, field) of the schema's objects, with a function that removes it from a copy of the instance. */
  function required(schema, path = []) {
    const out = [];
    if (schema.type === "object") {
      for (const key of schema.required) out.push([...path, key]);
      for (const [key, sub] of Object.entries(schema.properties)) out.push(...required(sub, [...path, key]));
    } else if (schema.type === "array" && schema.items) {
      out.push(...required(schema.items, [...path, 0]));
    }
    return out;
  }
  for (const [schema, make] of [[IMPLEMENT_SCHEMA, validImplement], [REVIEW_SCHEMA, validReview]]) {
    const paths = required(schema);
    assert.ok(paths.length > 20);
    for (const path of paths) {
      const instance = make();
      let parent = instance;
      for (const p of path.slice(0, -1)) parent = parent[p];
      delete parent[path.at(-1)];
      const errors = schemaErrors(instance, schema);
      assert.equal(errors.length, 1, `${path.join(".")}: ${errors.join(" | ")}`);
      assert.match(errors[0], new RegExp(`required field '${path.at(-1)}' is missing`));
    }
  }
});

test("the schemas refuse what the rules forbid", () => {
  const errors = (mutate, schema = IMPLEMENT_SCHEMA, make = validImplement) => {
    const instance = make();
    mutate(instance);
    return schemaErrors(instance, schema);
  };
  assert.ok(errors((o) => { o.extra = 1; }).some((e) => /unknown field 'extra'/.test(e)));
  assert.ok(errors((o) => { o.result = "done"; }).length);
  assert.ok(errors((o) => { o.summary = ""; }).length, "a summary is not empty");
  assert.ok(errors((o) => { o.questions[0].options.pop(); }).length, "a question has two options");
  assert.ok(errors((o) => { o.questions[0].recommended = "a"; }).length, "keys are capital letters");
  assert.ok(errors((o) => { o.criteria[0].kind = "claim"; }).length);
  assert.ok(errors((r) => { r.findings[0].mergeBlocker = "other"; }, REVIEW_SCHEMA, validReview).length);
  assert.ok(errors((r) => { r.findings[0].line = 1.5; }, REVIEW_SCHEMA, validReview).length);
  assert.ok(errors((r) => { r.findings[0].fixNow = "yes"; }, REVIEW_SCHEMA, validReview).length);
  assert.ok(errors((r) => { r.verdict = "pass-ish"; }, REVIEW_SCHEMA, validReview).length);
  assert.ok(errors((r) => { r.previous[0].state = "open"; }, REVIEW_SCHEMA, validReview).length);
  for (const mergeBlocker of ["security", "privacy", "authorization", "injection", "server-error", "rule-bypass", null]) {
    assert.deepEqual(errors((r) => { r.findings[0].mergeBlocker = mergeBlocker; }, REVIEW_SCHEMA, validReview), []);
  }
});

test("both schemas follow the rules for schemas sent to a harness", () => {
  for (const schema of [IMPLEMENT_SCHEMA, REVIEW_SCHEMA]) {
    const walk = (node, where) => {
      assert.ok(node && typeof node === "object", where);
      assert.ok(!("$schema" in node), `${where}: no $schema field`);
      if (node.type === "object") {
        assert.equal(node.additionalProperties, false, `${where}: additionalProperties`);
        assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${where}: every field is required`);
        for (const [k, sub] of Object.entries(node.properties)) walk(sub, `${where}.${k}`);
      }
      if (node.type === "array") walk(node.items, `${where}[]`);
    };
    walk(schema, "(root)");
    assert.deepEqual(JSON.parse(JSON.stringify(schema)), schema, "plain data");
  }
});

// --------------------------------------------------------------------------
// The rules for the code
// --------------------------------------------------------------------------
test("the pure modules import neither fs nor child_process, read no clock and no discovery", () => {
  for (const file of ["machine.ts", "decide.ts", "schemas.ts", "types.ts", join("harness", "types.ts")]) {
    const source = readFileSync(join(orchestrator, file), "utf8");
    const imports = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']/gms)].map((m) => m[1]);
    assert.ok(!imports.some((i) => /^(node:)?(fs|child_process)(\/|$)/.test(i)), `${file} imports ${imports.join(", ")}`);
    assert.ok(!imports.some((i) => /discovery|engineering/.test(i)), `${file} reaches for the discovery files (E9)`);
    assert.ok(!/\bDate\.now\b|\bnew Date\b|\bperformance\.now\b|\bMath\.random\b|\bprocess\./.test(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")), `${file} reads the clock, a random number or the process`);
  }
});

test("no file or folder of the orchestrator is named like one the installer skips", () => {
  const skipped = new Set(["state", "node_modules", "project.json", "install.json"]);
  const names = readdirSync(orchestrator, { recursive: true }).map((p) => basename(String(p)));
  assert.ok(names.includes("machine.ts"));
  assert.deepEqual(names.filter((n) => skipped.has(n)), []);
});

test("gates: a flaky file becomes one note per file, once, green or red", () => {
  const green = go(at("verifying", { pendingReviewers: [] }), { type: "gates", report: report(true, { flaky: ["test/a.test.mjs"] }) });
  assert.deepEqual(green.notes, ["flaky: test/a.test.mjs"]);
  const red = go(at("verifying", { notes: ["flaky: test/a.test.mjs"] }), { type: "gates", report: report(false, { flaky: ["test/a.test.mjs", "test/b.test.mjs"] }) });
  assert.deepEqual(red.notes, ["flaky: test/a.test.mjs", "flaky: test/b.test.mjs"]);
  assert.equal(red.phase, "implementing");
  assert.deepEqual(go(at("verifying"), { type: "gates", report: report(true) }).notes, [], "no flaky file, no note");
});

test("a later pass adds only what is new: decisions, terms, ADR proposals and interactions are held once", () => {
  const decision = { question: "Which rounding?", decision: "round up", why: "money" };
  const first = go(at("implementing"), { type: "implemented", session: "s", output: output({
    decisions: [decision], newTerms: [{ term: "Basket", meaning: "a" }], adrProposals: [{ title: "Use UTC", why: "a" }], interactions: [{ story: "ST-002", effect: "reads the status" }],
  }) });
  const second = go({ ...first, phase: "implementing" }, { type: "implemented", session: "s", output: output({
    decisions: [{ question: "which  rounding?", decision: "Round up", why: "other words" }, { ...decision, decision: "round down" }],
    newTerms: [{ term: "basket", meaning: "b" }], adrProposals: [{ title: "use\n UTC", why: "b" }], interactions: [{ story: "ST-002", effect: "Reads  the status" }],
  }) });
  assert.deepEqual(second.decisions.map((d) => d.decision), ["round up", "round down"]);
  assert.equal(second.newTerms.length, 1);
  assert.equal(second.adrProposals.length, 1);
  assert.equal(second.interactions.length, 1);
});
