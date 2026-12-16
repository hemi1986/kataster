import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as adopt from "../.claude/lib/adopt-questions.ts";
import * as doc from "../.claude/lib/questions-doc.ts";
import { newStory, transition } from "../.claude/orchestrator/machine.ts";
import { detailPart } from "../.claude/orchestrator/prompts.ts";
import { renderQuestions, syncQuestions, withRows } from "../.claude/orchestrator/questions.ts";
import { openStore, runStateErrors } from "../.claude/orchestrator/store.ts";

// --------------------------------------------------------------------------
// T12: the pure parts – the shared parser, the store, the document, the table and the transitions
// --------------------------------------------------------------------------
const LIMITS = { maxStories: 5, maxFixRounds: 1, maxFailures: 3, gateFoundation: false, budgetUsd: null, budgetTokens: null, stepTimeoutMinutes: 30, gateTimeoutMinutes: 30, rateLimitWaitMinutes: 30 };
const NOW = "2026-12-16T10:00:00.000Z";
const candidate = { id: "ST-001", title: "extract helper", type: "chore", status: "ready", lane: "light", aggregate: null, feature: null, touches: [], openDeps: [] };
const finding = { id: "CR-1", agent: "code-reviewer", stillOpen: true, severity: "major", fixNow: false, mergeBlocker: null, area: "a", file: "src/x.ts", line: 2, finding: "Wrong.", source: "s", suggestion: "Right it." };
const story = (over = {}) => ({ ...newStory(candidate), branch: "st-001", worktree: "/tmp/wt", slot: 0, ...over });
const blocked = (kind, over = {}) => story({ phase: "blocked", fixRounds: 1, blocked: { kind, detail: "d", from: "reviewing", at: NOW }, ...over });
const reviews = (over = {}) => [{ agent: "code-reviewer", round: 1, at: NOW, commit: "a".repeat(40), verdict: "fix", findings: [finding], questions: [], ...over }];

test("the adopt marathon reads its document with the same functions, moved", () => {
  for (const name of ["parseAnswers", "classifyAnswer", "talkNote"]) assert.equal(adopt[name], doc[name], name);
  const { answers, errors } = doc.parseAnswers("### Q-001 · domain\n\n**Answer:** ok\n\n---\n\n### Q-002 · x\n\n**Answer:**\nfree\ntext\n");
  assert.deepEqual([...answers], [["Q-001", "ok"], ["Q-002", "free\ntext"]]);
  assert.deepEqual(errors, []);
});

test("sync: a question keeps its ID, a reviewer's same words count once, and a later block opens an answered one again", () => {
  const asked = [{ question: "Which  Rounding?", kind: "domain", evidence: "e", options: [{ key: "A", answer: "up", consequence: "c" }], recommended: "A" }];
  const run = { stories: { "ST-001": blocked("question", { asked, reviews: reviews({ questions: [{ ...asked[0], question: "which rounding?" }] }) }) } };
  let store = syncQuestions({ version: 1, run: "r", questions: [] }, run, NOW);
  assert.deepEqual(store.questions.map((q) => [q.id, q.source, q.blocking]), [["Q-001", "code-reviewer", false], ["Q-002", "builder", true]], "two sources, two questions");
  assert.deepEqual(syncQuestions(store, run, NOW), store, "syncing again changes nothing");

  const applied = { ...store, questions: store.questions.map((q) => ({ ...q, appliedAt: "2026-12-16T11:00:00.000Z", answer: "A" })) };
  assert.equal(syncQuestions(applied, run, NOW).questions[1].appliedAt !== null, true, "the block is older than the answer");
  run.stories["ST-001"].blocked.at = "2026-12-16T12:00:00.000Z";
  const reopened = syncQuestions(applied, run, NOW).questions[1];
  assert.deepEqual([reopened.id, reopened.appliedAt, reopened.answer, reopened.earlier], ["Q-002", null, null, ["A"]]);
});

test("the orchestrator's own question: accept only without a merge blocker, and nothing to accept without a finding", () => {
  const ask = (over) => syncQuestions({ version: 1, run: "r", questions: [] }, { stories: { "ST-001": blocked("still-open", over) } }, NOW).questions.at(-1);
  assert.deepEqual(ask({ reviews: reviews() }).options.map((o) => o.effect), ["round", "accept"]);
  assert.deepEqual(ask({ reviews: reviews({ findings: [{ ...finding, mergeBlocker: "privacy" }] }) }).options.map((o) => o.effect), ["round", "replan"]);
  const overChecks = syncQuestions({ version: 1, run: "r", questions: [] }, { stories: { "ST-001": blocked("fix-rounds", { stalled: { kind: "conflict", files: ["a.ts"] } }) } }, NOW).questions[0];
  assert.match(overChecks.question, /conflicts in a\.ts/);
  assert.deepEqual(overChecks.options.map((o) => o.effect), ["round", "replan"]);
});

test("the document keeps what was typed, lists the blocking ones first and the applied ones without a place to type", () => {
  const q = (id, over) => ({ id, story: "ST-001", source: "builder", blocking: false, kind: "domain", question: `q ${id}`, evidence: "e", options: [{ key: "A", answer: "a", consequence: "c" }], recommended: "A", answer: null, askedAt: NOW, appliedAt: null, ...over });
  const store = { version: 1, run: "r", questions: [q("Q-001"), q("Q-002", { blocking: true }), q("Q-003", { appliedAt: NOW, answer: "ok" })] };
  const text = renderQuestions(store, { stories: {} }, new Map([["Q-001", "talk later"]]), NOW);
  assert.ok(text.indexOf("### Q-002") < text.indexOf("### Q-001"));
  assert.match(text, /open: 1\ntalk: 1\napplied: 1\n/);
  assert.match(text, /\*\*Answer:\*\* talk later\n/);
  assert.match(text, /## Applied\n\n- Q-003 · story `ST-001` – q Q-003 → ok\n/);
  assert.deepEqual([...doc.parseAnswers(text).answers.keys()].sort(), ["Q-001", "Q-002"]);
});

test("OPEN_QUESTIONS.md: rows replace the placeholder, a pipe is escaped, the same row is not added twice", () => {
  const template = "# Open questions\n\nText.\n\n| Story/artifact | Question | Since | Answer |\n|---|---|---|---|\n| – | – | – | – |\n";
  const rows = [{ story: "ST-001", question: "a | b?", askedAt: NOW, answer: "yes\nindeed" }];
  const once = withRows(template, rows);
  assert.equal(once, "# Open questions\n\nText.\n\n| Story/artifact | Question | Since | Answer |\n|---|---|---|---|\n| ST-001 | a \\| b? | 2026-12-16 | yes indeed |\n");
  assert.equal(withRows(once, rows), once);
  assert.match(withRows("", rows), /^# Open questions\n\n\| Story\/artifact [^]*\| ST-001 \|/);
  assert.match(withRows("# Nothing yet\n", rows), /# Nothing yet\n\n\| Story\/artifact/);
});

test("answered, accepted and replanned: what the limit kinds allow", () => {
  const answers = [{ id: "Q-001", question: "q", answer: "a" }];
  const open = blocked("still-open", { reviews: reviews(), pendingReviewers: ["code-reviewer"] });
  const again = transition(open, { type: "answered", answers, fresh: false }, LIMITS, NOW);
  assert.deepEqual([again.phase, again.fixRounds, again.order.then.kind], ["implementing", 2, "findings"]);

  const accepted = transition(open, { type: "accepted" }, LIMITS, NOW);
  assert.deepEqual([accepted.phase, accepted.pendingReviewers, accepted.blocked], ["merging", [], null]);
  const merge = blocked("still-open", { reviews: reviews({ findings: [{ ...finding, mergeBlocker: "security" }] }) });
  assert.throws(() => transition(merge, { type: "accepted" }, LIMITS, NOW), /merge blocker is never accepted/);
  assert.throws(() => transition(blocked("question"), { type: "accepted" }, LIMITS, NOW), /no finding to accept/);

  const planned = transition(open, { type: "replanned", detail: "back" }, LIMITS, NOW);
  assert.deepEqual([planned.phase, planned.blocked.kind, planned.blocked.detail], ["blocked", "spec", "back"]);
});

test("a round stopped by the limit over a conflict goes to merging again, and the answer goes with the conflict order", () => {
  const stalled = blocked("fix-rounds", { stalled: { kind: "conflict", files: ["a.ts"] } });
  const back = transition(stalled, { type: "answered", answers: [{ id: "Q-001", question: "q", answer: "keep both" }], fresh: false }, LIMITS, NOW);
  assert.deepEqual([back.phase, back.fixRounds, back.extraRound], ["merging", 1, true]);
  const conflict = transition(back, { type: "merge-conflict", files: ["a.ts"] }, LIMITS, NOW);
  assert.deepEqual([conflict.phase, conflict.fixRounds, conflict.extraRound], ["implementing", 2, undefined], "one round past the limit");
  assert.match(detailPart(conflict.order), /## Answers\n[^]*keep both[^]*## Merge conflict/);
  const next = transition({ ...conflict, phase: "merging" }, { type: "merge-conflict", files: ["a.ts"] }, LIMITS, NOW);
  assert.equal(next.blocked.kind, "fix-rounds", "exactly one");
});

test("the store: the question file is written under the lock, validated, and a broken one is left alone", () => {
  const root = mkdtempSync(join(tmpdir(), "kataster-questions-"));
  const store = openStore(root, "r1");
  assert.equal(store.readQuestions(), null);
  store.updateQuestions((s) => s);
  assert.deepEqual(store.readQuestions(), { version: 1, run: "r1", questions: [] });
  assert.throws(() => store.updateQuestions((s) => ({ ...s, questions: [{ id: "Q-001" }] })), /invalid question store/);
  assert.deepEqual(store.readQuestions().questions, []);
  assert.ok(runStateErrors({}).length, "unchanged for the run state");
});
