import assert from "node:assert/strict";
import { test } from "node:test";
import { newStory } from "../.claude/orchestrator/machine.ts";
import { PR_BODY_MAX, classifyNote, costCell, duration, firstPass, free, neutralize, prBody, prTitle, questionsOf, renderSummary } from "../.claude/orchestrator/summary.ts";

// --------------------------------------------------------------------------
// T11: the summary is a pure function – the state and a few facts in, Markdown out
// --------------------------------------------------------------------------
const ZW = "​";
const candidate = (id, over = {}) => ({ id, title: `Story ${id}`, type: "chore", status: "ready", lane: "light", aggregate: null, feature: null, touches: [], openDeps: [], ...over });
const story = (id, over = {}) => ({ ...newStory(candidate(id)), ...over });
const done = (id, over = {}) => story(id, { phase: "done", mergeCommit: "0123456789abcdef", ...over });
const step = (kind, over = {}) => ({ step: kind, n: 1, round: 0, harness: "claude", session: null, model: null, startedAt: "2026-12-16T10:00:00.000Z", ms: 60_000, usage: null, result: "ok", ...over });
const usage = (over = {}) => ({ input: 1000, output: 200, cacheRead: 50_000, cacheWrite: 300, costUsd: 0.5, ...over });
const run = (stories, over = {}) => ({
  version: 1, run: "2026-12-16", integrationBranch: "staffellauf/2026-12-16", integrationWorktree: "/w/integration", base: "origin/main", baseCommit: "abc",
  harness: "claude", parallel: 1, limits: {}, status: "running", startedAt: "2026-12-16T10:00:00.000Z", only: null,
  stories: Object.fromEntries(stories.map((s) => [s.id, s])), consecutiveBlocked: 0, stop: null, pr: null, ...over,
});
const facts = (over = {}) => ({ verify: { ok: true, summary: "green" }, baseFlaky: [], finalFlaky: [], delivery: [], tracker: null, stop: null, ...over });
const render = (stories, f = {}, over = {}) => renderSummary(run(stories, over), facts(f));
const headings = (text) => [...text.matchAll(/^## (.*)$/gm)].map((m) => m[1]);

test("empty sections are not there at all; a run with one merged story has the heading, the story and the first-pass line", () => {
  const text = render([done("ST-001")]);
  assert.deepEqual(headings(text), ["Merged stories"]);
  assert.match(text, /^# Staffellauf 2026-12-16\n/);
  assert.match(text, /- ST-001 – Story ST-001 \(merge `0123456789`, light lane\)/);
  assert.match(text, /\nfirst pass: 1 of 1 merged stories\n/);
  assert.match(text, /1 of 1 story merged\./);
  assert.match(text, /The final check of the integration branch .* is green\./);
  assert.doesNotMatch(text, /Questions|Decisions|Flaky|Other notes|Time, tokens/);
});

test("a red final check is said in the first line", () => {
  const text = render([done("ST-001")], { verify: { ok: false, summary: "test red" } });
  assert.match(text.split("\n")[0], /^\*\*The final check of `staffellauf\/2026-12-16` is red \(test red\) – the pull request is a draft/);
  assert.equal(text.split("\n")[2], "# Staffellauf 2026-12-16");
});

test("every note lands in the section its prefix names; what no prefix names is `Other notes` – nothing falls out", () => {
  const notes = [
    "minor CR-3 src/a.ts:7: the name is vague",
    "question noted: which rounding? – round up",
    "criterion proven by a note only: the notes are updated",
    "flaky: test/a.test.mjs",
    "the harness refused: Bash: rm -rf build",
    "open question (domain): which tax rate?",
    "the worktree /w/st-001 stays: not clean",
    "code-reviewer left 2 uncommitted paths (stashed): a.txt, b.txt",
  ];
  const text = render([done("ST-001", { notes })]);
  assert.deepEqual(headings(text), ["Merged stories", "Open questions", "Minors noted", "Questions noted with the reviewer's recommendation", "Criteria proven by a note only", "Flaky tests", "Refused commands – candidates for new allow rules", "Other notes"]);
  assert.match(text, /## Minors noted\n\n- ST-001: CR-3 src\/a\.ts:7: the name is vague/);
  assert.match(text, /- ST-001: which rounding\? – round up/);
  assert.match(text, /- ST-001: the notes are updated/);
  assert.match(text, /- test\/a\.test\.mjs \(ST-001\)/);
  assert.match(text, /- Bash: rm -rf build \(ST-001\)/);
  assert.match(text, /- \*\*ST-001\*\* · domain · builder: which tax rate\?/);
  assert.match(text, /## Other notes\n\n- ST-001: the worktree \/w\/st-001 stays: not clean\n- ST-001: code-reviewer left 2 uncommitted paths/);
  const all = notes.length;
  assert.equal([...text.matchAll(/ST-001: |\(ST-001\)|\*\*ST-001\*\*/g)].length >= all, true, "each note shows up once");
  assert.deepEqual(classifyNote("minor CR-1 x: y"), { kind: "minor", text: "CR-1 x: y" });
  assert.deepEqual(classifyNote("anything else"), { kind: "other", text: "anything else" });
});

test("a refused command that several stories ran stands once, with the stories", () => {
  const text = render([done("ST-001", { notes: ["the harness refused: Bash: make"] }), done("ST-002", { notes: ["the harness refused: Bash: make"] })]);
  assert.equal([...text.matchAll(/Bash: make/g)].length, 1);
  assert.match(text, /- Bash: make \(ST-001, ST-002\)/);
});

const q = (over = {}) => ({ question: "Which rounding?", kind: "domain", evidence: "e", options: [{ key: "A", answer: "up", consequence: "c" }], recommended: "A", ...over });
const review = (agent, round, over = {}) => ({ agent, round, at: "t", commit: "c", verdict: "pass", findings: [], questions: [], ...over });

test("questions: the open ones of blocked stories and the domain and product questions of every review record, merged stories too", () => {
  const stories = [
    done("ST-001", { reviews: [review("code-reviewer", 1, { questions: [q({ question: "Which format has the book number?" })] }), review("code-reviewer", 2)] }),
    story("ST-002", { phase: "blocked", blocked: { kind: "question", detail: "d", from: "implementing", at: "t" }, notes: ["open question (product): may a guest order?"] }),
    done("ST-003", { reviews: [review("acceptance-tester", 1, { questions: [q({ kind: "technical", question: "Use a queue?" })] })] }),
  ];
  const list = questionsOf(run(stories));
  assert.deepEqual(list.map((x) => [x.story, x.kind, x.source, x.blocks]), [["ST-002", "product", "builder", true], ["ST-001", "domain", "code-reviewer", false]]);
  const text = render(stories);
  assert.match(text, /## Open questions\n\n- \*\*ST-002\*\* · product · builder · blocks the story: may a guest order\?\n- \*\*ST-001\*\* · domain · code-reviewer: Which format has the book number\?/);
  assert.doesNotMatch(text, /Use a queue/, "a technical question of a review is no open question");
  assert.doesNotMatch(text, /questions-|\.kataster/, "no path of a document that does not exist yet");
});

test("questions: the same text of the same reviewer – case and spaces aside – is one; another reviewer's is its own", () => {
  const stories = [done("ST-001", { reviews: [
    review("code-reviewer", 1, { questions: [q({ question: "Which  rounding?" })] }),
    review("code-reviewer", 2, { questions: [q({ question: "which rounding?" })] }),
    review("acceptance-tester", 2, { questions: [q({ question: "Which rounding?" })] }),
  ] })];
  assert.deepEqual(questionsOf(run(stories)).map((x) => x.source), ["code-reviewer", "acceptance-tester"]);
});

test("decisions: per story in the order of the passes, with the sentence that the later one counts", () => {
  const text = render([done("ST-001", { decisions: [{ question: "Page size?", decision: "20", why: "default" }, { question: "Page size?", decision: "50", why: "the list is long" }] })]);
  assert.match(text, /## Decisions made with a default\n\nPer story, in the order of the passes\. Where two decisions of a story contradict each other, the later one counts\.\n\n\*\*ST-001 – Story ST-001\*\*\n\n- Page size\? → 20 \(default\)\n- Page size\? → 50 \(the list is long\)\n/);
});

test("interactions: a line for a story that is not done, not in the run, or built before the reporting one; the rest is a number", () => {
  const stories = [
    done("ST-040", { feature: "checkout", interactions: [{ story: "ST-041", effect: "built later, its builder had it" }, { story: "ST-043", effect: "not done" }, { story: "ST-099", effect: "not in this run" }] }),
    done("ST-041", { feature: "checkout", interactions: [{ story: "ST-040", effect: "built before, nobody read it" }] }),
    story("ST-043", { feature: "checkout" }),
  ];
  const text = render(stories);
  assert.match(text, /## Interactions found – take each into the domain model or a feature spec, or drop it\n\n- ST-040 about ST-043: not done\n- ST-040 about ST-099: not in this run\n- ST-041 about ST-040: built before, nobody read it\n\n1 more was about a story built later in this run – its builder had it in the prompt\./);
  assert.doesNotMatch(text, /built later, its builder had it\n/);
  const none = render([done("ST-040", { interactions: [{ story: "ST-041", effect: "x" }] }), done("ST-041")]);
  assert.match(none, /## Interactions found[^\n]*\n\n1 more was about a story built later/);
  assert.deepEqual(headings(render([done("ST-001")])), ["Merged stories"], "without a report the part is not there");
});

test("first pass: a story counts when none of its implement steps has round above 0 – the reset of fixRounds does not matter", () => {
  const stories = [
    done("ST-001", { steps: [step("implement"), step("gates")] }),
    done("ST-002", { fixRounds: 0, steps: [step("implement"), step("implement", { n: 2, round: 1 })] }),
    done("ST-003", { steps: [step("implement"), step("code-reviewer", { round: 2 })] }),
    story("ST-004", { phase: "blocked", blocked: { kind: "question", detail: "d", from: "implementing", at: "t" } }),
  ];
  assert.deepEqual(firstPass(run(stories)), { first: 2, merged: 3 });
  assert.match(render(stories), /first pass: 2 of 3 merged stories/);
});

test("time, tokens and cost: uncached and cached apart, a total, and `no price` – never $0", () => {
  const stories = [
    done("ST-001", { steps: [step("implement", { ms: 90_000, usage: usage() }), step("code-reviewer", { ms: 30_000, usage: usage({ costUsd: 0 }) }), step("gates", { ms: 5000 }), step("merge", { ms: 1000 })] }),
    done("ST-002", { steps: [step("implement", { ms: 3_700_000, usage: usage({ costUsd: null }) })] }),
  ];
  const text = render(stories);
  const table = text.split("## Time, tokens and cost\n\n")[1];
  assert.match(table, /\| Story \| Step \| Passes \| Time \| Uncached tokens \| Cached tokens \| Cost \|/);
  assert.match(table, /\| ST-001 \| implement \| 1 \| 1 min 30 s \| 1,500 \| 50,000 \| \$0\.50 \|/);
  assert.match(table, /\| ST-001 \| code-reviewer \| 1 \| 30 s \| 1,500 \| 50,000 \| no price \|/, "0 with tokens is no price");
  assert.match(table, /\| ST-001 \| gates \| 1 \| 5 s \| 0 \| 0 \| – \|/);
  assert.match(table, /\| ST-002 \| implement \| 1 \| 1 h 01 min \| 1,500 \| 50,000 \| no price \|/);
  assert.match(table, /\| \*\*Total\*\* \| \| 5 \| 1 h 03 min \| 4,500 \| 150,000 \| \$0\.50 \+ 2 steps without a price \|/);
  assert.doesNotMatch(text, /\$0\.00|\$0 /);
  assert.equal(costCell({ costUsd: 0, priced: 0, unpriced: 3 }), "no price");
  assert.equal(costCell({ costUsd: 1.234, priced: 2, unpriced: 0 }), "$1.23");
  assert.equal(costCell({ costUsd: 0, priced: 0, unpriced: 0 }), "–");
  assert.equal(duration(999), "1 s");
  assert.equal(duration(0), "0 s");
});

test("flaky tests: of the stories, of the check of the base and of the final check, each once", () => {
  const text = render([done("ST-001", { notes: ["flaky: test/a.test.mjs"] })], { baseFlaky: ["test/a.test.mjs", "test/b.test.mjs"], finalFlaky: ["test/a.test.mjs"] });
  assert.match(text, /## Flaky tests\n\n- test\/a\.test\.mjs \(base check, ST-001, final check\)\n- test\/b\.test\.mjs \(base check\)/);
});

test("blocked stories: the reason, the branch and – for a wrong spec – the way back", () => {
  const blocked = story("ST-002", { phase: "blocked", branch: "st-002-x", blocked: { kind: "spec", detail: "the rule contradicts D2", from: "implementing", at: "t" } });
  const text = render([done("ST-001"), blocked]);
  assert.match(text, /## Stories not merged\n\n- ST-002 – Story ST-002 – blocked \(spec\): the rule contradicts D2 – branch `st-002-x` – send it back with `\/review-stories`/);
  assert.match(text, /1 of 2 stories merged, 1 not\./);
});

test("the Jira hint is there for Jira and nowhere else; delivery lines and the end of the run are said", () => {
  assert.match(render([done("ST-001")], { tracker: "jira" }), /## Tracker\n\nThe tracker is Jira: the run wrote no status there\. Run `\/backlog push`/);
  assert.doesNotMatch(render([done("ST-001")], { tracker: "github" }), /backlog push/);
  const text = render([done("ST-001")], { delivery: ["Not pushed: this repository has no remote `origin`. The branch is local."], stop: { reason: "max-stories", detail: "the run has started 1 story (limit 1)" } });
  assert.match(text, /Not pushed: this repository has no remote `origin`\./);
  assert.match(text, /The run ended with `max-stories`: the run has started 1 story \(limit 1\)/);
});

test("text of a model: one line, `@name` and `#12` made harmless, an address and a plain `#` left alone", () => {
  assert.equal(free("line one\n  line   two\t\n"), "line one line two");
  assert.equal(neutralize("thanks @octocat, fixes #12 and org/repo#7"), `thanks @${ZW}octocat, fixes #${ZW}12 and org/repo#${ZW}7`);
  assert.equal(neutralize("mail bob@example.com or (@team)"), `mail bob@example.com or (@${ZW}team)`);
  assert.equal(neutralize("# Heading and C# and @"), "# Heading and C# and @");
  const text = render([done("ST-001", { title: "Close #3 for @carol", notes: ["minor CR-1 a.ts:1: ping @dave\nand fix #99"], decisions: [{ question: "q @x", decision: "d #1", why: "w" }] })]);
  assert.doesNotMatch(text, /@[A-Za-z]|#\d/);
  assert.match(text, new RegExp(`ping @${ZW}dave and fix #${ZW}99`));
});

test("the title of the pull request and its body: the whole text up to 60 000 characters, then a part cut at a line with a note", () => {
  assert.equal(prTitle(run([done("ST-001"), done("ST-002"), story("ST-003")])), "Staffellauf 2026-12-16: 2 stories");
  assert.equal(prTitle(run([done("ST-001")])), "Staffellauf 2026-12-16: 1 story");
  assert.deepEqual(prBody("short\n", "x/summary.md"), { body: "short\n", cut: false });
  const long = `${Array.from({ length: 4000 }, (_, i) => `- line ${i} ${"x".repeat(40)}`).join("\n")}\n`;
  assert.ok(long.length > PR_BODY_MAX);
  const { body, cut } = prBody(long, ".claude/state/orchestrator/2026-12-16/summary.md");
  assert.equal(cut, true);
  assert.ok(body.length <= PR_BODY_MAX, String(body.length));
  assert.match(body, /_The summary is longer than GitHub takes in a pull request and is cut here\. The whole text is in `\.claude\/state\/orchestrator\/2026-12-16\/summary\.md`/);
  const kept = body.split("\n\n_The summary")[0];
  assert.ok(long.startsWith(kept), "a prefix of the text");
  assert.ok(long[kept.length] === "\n", "cut at the end of a line");
  assert.equal(prBody("x".repeat(PR_BODY_MAX), "p").cut, false);
});

// --------------------------------------------------------------------------
// Protected changes: what waits, and what the user has to apply
// --------------------------------------------------------------------------
test("Waiting and Proposed changes: after the stories not merged, with the patch under the run's directory; a text of a model is one line", () => {
  const spike = done("ST-001", { proposals: [{ file: "proposals/st-001-03.patch", paths: ["CONTEXT.md", "docs/stories/ST-002-b.md"], at: "2026-12-16T10:00:00.000Z" }] });
  const text = render([spike, story("ST-003", { phase: "blocked", blocked: { kind: "question", detail: "which?", from: "implementing", at: "t" } })], {
    runDir: ".claude/state/orchestrator/2026-12-16",
    waiting: [{ id: "ST-002", title: "Check @stock", why: "held: ST-001 proposes a change to it" }, { id: "ST-004", title: "Use it", why: "waits for ST-003 (blocked: question)" }],
  });
  assert.deepEqual(headings(text), ["Merged stories", "Stories not merged", "Waiting", "Proposed changes – apply them before you merge"]);
  assert.match(text, /## Waiting\n\n- ST-002 – Check @​stock – held: ST-001 proposes a change to it\n- ST-004 – Use it – waits for ST-003 \(blocked: question\)\n/);
  assert.match(text, /- ST-001 – `CONTEXT\.md`, `docs\/stories\/ST-002-b\.md` – patch `\.claude\/state\/orchestrator\/2026-12-16\/proposals\/st-001-03\.patch`/);
  assert.match(text, /git -C <integration worktree> apply --3way --index <patch>/);
  assert.match(text, /commit and push/);
});

test("changed outside `touches` has a section of its own before the other notes; the old prefix stays there", () => {
  const text = render([done("ST-001", { notes: ["changed outside touches: src/shared.ts", "also changed outside touches (src/a/**): src/old.ts"] })]);
  assert.deepEqual(headings(text), ["Merged stories", "Changed outside `touches` – planning only, nothing was held back", "Other notes"]);
  assert.match(text, /nothing was held back\n\n- ST-001: src\/shared\.ts\n/);
  assert.match(text, /## Other notes\n\n- ST-001: also changed outside touches/);
});
