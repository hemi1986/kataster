import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { countFixNow, countStillOpen } from "../.claude/lib/review-findings.ts";
import { countTagged } from "../.claude/lib/merge-blockers.ts";
import { decideReview } from "../.claude/orchestrator/decide.ts";
import { newStory } from "../.claude/orchestrator/machine.ts";
import { fixDiffPart, FIX_DIFF_NOTE, MAX_DIFF, previousPart, reviewPrompt } from "../.claude/orchestrator/prompts.ts";
import { nextRound, recordReview, renderReview, reviewFiles, reviewPath, writeReviews } from "../.claude/orchestrator/reviews.ts";
import { REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import { finding, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";

const STORY = { id: "ST-001", title: "extract helper" };
const AT = "2026-12-15T10:00:00.000Z";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const limits = { maxStories: 10, maxFixRounds: 3, maxFailures: 3 };

const story = (over = {}) => ({
  ...newStory({ id: "ST-001", title: "extract helper", type: "chore", status: "ready", lane: "full", aggregate: null, touches: [], openDeps: [] }),
  phase: "reviewing",
  ...over,
});
const step = (name, n) => ({ step: name, n, round: 0, harness: "opencode", session: null, model: null, startedAt: AT, ms: 1, usage: null, result: "ok" });
const rec = (agent, round, output, s = story()) => recordReview(s, agent, reviewed(output), { round, at: AT, commit: SHA });

// --------------------------------------------------------------------------
// Records
// --------------------------------------------------------------------------
test("recordReview: IDs run on per reviewer and story, CR for the code reviewer and AT for the acceptance tester", () => {
  const first = rec("code-reviewer", 1, { verdict: "fix", findings: [finding(), finding({ severity: "minor" })] });
  assert.deepEqual(first.findings.map((f) => f.id), ["CR-1", "CR-2"]);
  assert.ok(first.findings.every((f) => f.agent === "code-reviewer" && f.stillOpen === false));
  assert.equal(first.commit, SHA);
  assert.equal(first.round, 1);
  assert.equal(first.summary, "Nothing to fix.");

  const acceptance = rec("acceptance-tester", 1, { verdict: "fix", findings: [finding()] }, story({ reviews: [first] }));
  assert.deepEqual(acceptance.findings.map((f) => f.id), ["AT-1"], "its own counter");

  const second = rec("code-reviewer", 2, { findings: [finding({ severity: "minor" })] }, story({ reviews: [first, acceptance] }));
  assert.deepEqual(second.findings.map((f) => f.id), ["CR-3"], "numbers are not reused after a round");
});

test("recordReview: a finding named still-open comes back with its ID and the mark, the fixed one does not", () => {
  const first = rec("code-reviewer", 1, { verdict: "fix", findings: [finding({ severity: "blocker", mergeBlocker: "security" }), finding({ file: "src/other.ts" })] });
  const again = rec(
    "code-reviewer",
    2,
    { verdict: "fix", previous: [{ id: "CR-1", state: "still-open" }, { id: "CR-2", state: "fixed" }], findings: [finding({ file: "src/new.ts" })] },
    story({ reviews: [first] }),
  );
  assert.deepEqual(again.findings.map((f) => [f.id, f.stillOpen, f.file]), [["CR-1", true, "src/helper.ts"], ["CR-3", false, "src/new.ts"]]);
  assert.equal(again.findings[0].mergeBlocker, "security", "the old finding as it was");
  // The decision the machine takes on it: a surviving merge blocker hands the story to the user.
  const decided = decideReview(story({ reviews: [first, again] }), limits);
  assert.equal(decided.next, "block");
  assert.equal(decided.kind, "still-open");
});

test("nextRound: the first review is round 1, a second reviewer shares it, the first review after a builder pass starts the next", () => {
  assert.equal(nextRound({ reviews: [], steps: [step("implement", 1)] }), 1);
  const r1 = rec("code-reviewer", 1, {});
  assert.equal(nextRound({ reviews: [r1], steps: [step("implement", 1), step("gates", 2), step("code-reviewer", 3)] }), 1, "same phase, the next reviewer");
  assert.equal(nextRound({ reviews: [r1], steps: [step("implement", 1), step("code-reviewer", 3), step("implement", 4)] }), 2, "a builder pass in between");
  assert.equal(nextRound({ reviews: [r1], steps: [step("implement", 1), step("code-reviewer", 3), step("gates", 4), step("merge", 5)] }), 1, "gates and merges are no builder pass");
});

test("nextRound: a review the run stopped in the middle of is no review – the builder pass before it still counts", () => {
  const stopped = (name, n) => ({ ...step(name, n), result: "stopped: harness-unavailable" });
  const r1 = rec("code-reviewer", 1, {});
  assert.equal(nextRound({ reviews: [r1], steps: [step("code-reviewer", 2), step("implement", 3), stopped("code-reviewer", 4)] }), 2);
  const a1 = rec("acceptance-tester", 1, {});
  const r2 = rec("code-reviewer", 2, {}, story({ reviews: [r1, a1] }));
  const steps = [step("code-reviewer", 2), step("acceptance-tester", 3), step("implement", 4), step("code-reviewer", 5), stopped("acceptance-tester", 6)];
  assert.equal(nextRound({ reviews: [r1, a1, r2], steps }), 2, "the second reviewer of round 2 shares it");
});

// --------------------------------------------------------------------------
// Rendering: the readers of the file count what the JSON says
// --------------------------------------------------------------------------
const NASTY = [
  finding({ severity: "blocker", mergeBlocker: "authorization", area: "orders | access", finding: "The order list shows other users' orders.\nSecond line." }),
  finding({ severity: "blocker", mergeBlocker: null, finding: "An untagged blocker that says merge-blocker: security in its text." }),
  finding({ severity: "major", finding: "Minor details are wrong here, and this is still open in the old design." }),
  finding({ severity: "minor", fixNow: true, finding: "minor naming in the helper" }),
  finding({ severity: "minor", fixNow: false, finding: "Another minor, fix now would be too much." }),
  finding({ severity: "minor", fixNow: true, finding: "Third, with a | pipe" }),
];

test("renderReview: countTagged, countFixNow and countStillOpen count in the file what is in the JSON", () => {
  const first = rec("code-reviewer", 1, { verdict: "fix", findings: NASTY });
  const re = rec(
    "code-reviewer",
    2,
    { verdict: "fix", previous: [{ id: "CR-1", state: "still-open" }, { id: "CR-4", state: "still-open" }, { id: "CR-5", state: "fixed" }], findings: [finding({ severity: "minor", fixNow: true })] },
    story({ reviews: [first] }),
  );
  for (const record of [first, re]) {
    const text = renderReview(record, STORY, "staffellauf/2026-12-15");
    const tagged = record.findings.filter((f) => f.mergeBlocker !== null).length;
    const fixNow = record.findings.filter((f) => f.severity === "minor" && f.fixNow).length;
    // `countStillOpen` leaves out a minor nobody was to fix – the file and the JSON agree on that too.
    const stillOpen = record.findings.filter((f) => f.stillOpen && !(f.severity === "minor" && !f.fixNow)).length;
    assert.equal(countTagged(text), tagged, text);
    assert.equal(countFixNow(text), fixNow, text);
    assert.equal(countStillOpen(text), stillOpen, text);
  }
  assert.equal(countStillOpen(renderReview(re, STORY, "main")), 2);
});

test("renderReview: the table of the agents, a heading per reviewer, the verdict in the agents' words", () => {
  const record = rec("code-reviewer", 1, { verdict: "fix", summary: "One security finding.", findings: [finding({ severity: "blocker", mergeBlocker: "security", area: "login" })] });
  const text = renderReview(record, STORY, "staffellauf/2026-12-15");
  assert.match(text, /^# Code review – ST-001: extract helper\nBase: staffellauf\/2026-12-15 · Round: 1 · Reviewed commit: 0123456789ab · Date: 2026-12-15\n/);
  assert.match(text, /\| # \| Severity \| Area \| File:line \| Finding \| Source \(ADR, rule, glossary, smell\) \| Suggested direction \|\n\|---\|/);
  assert.match(text, /\| CR-1 \| blocker \| merge-blocker: security – login \| src\/helper\.ts:3 \| The name says nothing\./);
  assert.match(text, /\nVerdict: fix blockers first\n\nOne security finding\.\n$/);

  const pass = renderReview(rec("code-reviewer", 1, {}), STORY, "main");
  assert.match(pass, /No open finding\.\n\nVerdict: ready to merge\n/);

  const ok = renderReview(rec("acceptance-tester", 1, {}), STORY, "main");
  assert.match(ok, /^# Acceptance – ST-001: extract helper\n/);
  assert.match(ok, /Verdict: accepted\n/);
  assert.match(renderReview(rec("acceptance-tester", 1, { findings: [finding({ severity: "minor" })] }), STORY, "main"), /Verdict: accepted with remarks\n/);
  assert.match(renderReview(rec("acceptance-tester", 1, { verdict: "fix", findings: [finding()] }), STORY, "main"), /Verdict: not accepted\n/);
});

test("renderReview: a question is a list item, never a table row, and keeps its options", () => {
  const record = rec("code-reviewer", 1, { verdict: "block", questions: [question()] });
  const text = renderReview(record, STORY, "main");
  assert.match(text, /## Questions\n\n- \(domain\) Which rounding\? – evidence: The story does not say\.\n {2}- A \(recommended\): Round up – Customers pay more\n {2}- B: Round down/);
  assert.ok(!text.split("\n").some((l) => l.startsWith("|") && /Which rounding/.test(l)));
});

test("reviewFiles: the latest review of each reviewer, one file each, at the path of the agents", () => {
  const a = rec("code-reviewer", 1, { findings: [finding()] });
  const b = rec("acceptance-tester", 1, {});
  const c = rec("code-reviewer", 2, {});
  const files = reviewFiles({ ...STORY, reviews: [a, b, c] }, "main");
  assert.deepEqual(files.map((f) => f.path), ["docs/reviews/ST-001-code-review.md", "docs/reviews/ST-001-acceptance.md"]);
  assert.match(files[0].text, /Round: 2/);
  assert.equal(reviewPath("ST-001", "acceptance-tester"), "docs/reviews/ST-001-acceptance.md");
  assert.deepEqual(reviewFiles({ ...STORY, reviews: [] }, "main"), []);
});

// --------------------------------------------------------------------------
// Writing and committing
// --------------------------------------------------------------------------
const sh = (dir, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-reviews-"));
  sh(dir, "init", "-q", "-b", "main");
  // `writeReviews` commits with the repository's own identity; a CI machine has none.
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  writeFileSync(join(dir, "a.txt"), "a\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  return dir;
}

test("writeReviews: writes the files, commits them as one commit, and a second call changes nothing", () => {
  const dir = repo();
  const s = { ...STORY, reviews: [rec("code-reviewer", 1, { findings: [finding()] }), rec("acceptance-tester", 1, {})] };
  const first = writeReviews(dir, s, { base: "main", commit: true, message: "ST-001: review round 1" });
  assert.deepEqual(first, { ok: true, changed: ["docs/reviews/ST-001-code-review.md", "docs/reviews/ST-001-acceptance.md"] });
  assert.equal(sh(dir, "log", "--format=%s", "-1"), "ST-001: review round 1");
  assert.equal(sh(dir, "status", "--porcelain"), "");
  assert.equal(sh(dir, "rev-list", "--count", "HEAD"), "2");

  const again = writeReviews(dir, s, { base: "main", commit: true, message: "ST-001: review round 1" });
  assert.deepEqual(again, { ok: true, changed: [] });
  assert.equal(sh(dir, "rev-list", "--count", "HEAD"), "2", "no empty commit");

  // A file someone changed is put right and committed again.
  writeFileSync(join(dir, "docs/reviews/ST-001-code-review.md"), "mine\n");
  sh(dir, "commit", "-q", "-am", "builder touches the review");
  const fixed = writeReviews(dir, s, { base: "main", commit: true, message: "ST-001: review round 1" });
  assert.deepEqual(fixed.changed, ["docs/reviews/ST-001-code-review.md"]);
  assert.match(readFileSync(join(dir, "docs/reviews/ST-001-code-review.md"), "utf8"), /^# Code review/);
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

test("writeReviews: with commit false the files are written and nothing is committed", () => {
  const dir = repo();
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, ".gitignore"), "docs/reviews/\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "ignore reviews");
  const s = { ...STORY, reviews: [rec("code-reviewer", 1, {})] };
  const r = writeReviews(dir, s, { base: "main", commit: false, message: "x" });
  assert.deepEqual(r, { ok: true, changed: ["docs/reviews/ST-001-code-review.md"] });
  assert.ok(existsSync(join(dir, "docs/reviews/ST-001-code-review.md")));
  assert.equal(sh(dir, "rev-list", "--count", "HEAD"), "2");
  assert.equal(sh(dir, "status", "--porcelain"), "");
});

test("writeReviews: a failure is a value with the reason, not an exception", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-reviews-"));
  const s = { ...STORY, reviews: [rec("code-reviewer", 1, {})] };
  const r = writeReviews(dir, s, { base: "main", commit: true, message: "x" });
  assert.equal(r.ok, false);
  assert.match(r.detail, /git add/);
});

// --------------------------------------------------------------------------
// The re-review prompt
// --------------------------------------------------------------------------
const facts = (over = {}) => ({
  id: "ST-001", title: "extract helper", base: "staffellauf/2026-12-15", rules: "RULES", contextPack: "PACK", touched: [], untested: [],
  log: "abc ST-001: start", status: "", diff: { kind: "full", text: "diff --git a/x b/x\n+whole" }, ...over,
});
const OUT = { harness: "claude", schema: REVIEW_SCHEMA };
const old = { id: "CR-1", agent: "code-reviewer", stillOpen: false, ...finding({ severity: "blocker", mergeBlocker: "security" }) };

test("fixDiffPart: the note word for word, the diff in a fence; nothing for an empty, a missing or a too long diff", () => {
  const part = fixDiffPart("diff --git a/x b/x\n+fix");
  assert.match(part, /^## Changes since your last review\n\nThis is where to look first, not the limit of the review: the whole diff above is still under review, and a new finding outside these changes counts like any other\.\n\n```diff\n/);
  assert.ok(part.includes(FIX_DIFF_NOTE));
  assert.equal(fixDiffPart(undefined), "");
  assert.equal(fixDiffPart("  \n"), "");
  assert.equal(fixDiffPart("x".repeat(MAX_DIFF + 1)), "");
});

test("reviewPrompt: a re-review has the whole diff and, after the old findings, the changes since; a first review has no such part", () => {
  const re = reviewPrompt("code-reviewer", facts({ fixDiff: "diff --git a/y b/y\n+only the fix" }), { ...OUT, previous: [{ finding: old, says: { action: "fixed", note: "escaped" } }] });
  const heads = [...re.matchAll(/^## (.+)$/gm)].map((m) => m[1]).filter((h) => !/^(Rules|Context pack)$/.test(h));
  assert.deepEqual(heads, ["Task", "State of the branch", "Diff against staffellauf/2026-12-15", "Earlier findings", "Changes since your last review", "Output"]);
  assert.match(re, /\+whole/, "the whole diff stays");
  assert.match(re, /\+only the fix/);
  assert.ok(re.indexOf("Earlier findings") < re.indexOf("Changes since your last review"), "behind the old findings");

  const first = reviewPrompt("code-reviewer", facts({ fixDiff: "diff --git a/y b/y\n+x" }), { ...OUT, previous: [] });
  assert.doesNotMatch(first, /Changes since your last review/, "no old findings, no fix diff – even when one is handed in");
  assert.match(first, /\+whole/);

  const without = reviewPrompt("code-reviewer", facts(), { ...OUT, previous: [{ finding: old, says: null }] });
  assert.doesNotMatch(without, /Changes since your last review/);
  assert.ok(previousPart([{ finding: old, says: null }]).includes("Earlier findings"));
});

test("the output part says a finding of the earlier review is not repeated in findings", () => {
  const p = reviewPrompt("code-reviewer", facts(), { ...OUT, previous: [] });
  assert.match(p, /`findings`: only what is new in this review – a finding of the earlier review is named in `previous`, never repeated here/);
});

// --------------------------------------------------------------------------
// The agent files
// --------------------------------------------------------------------------
test("the four reviewer agent files end with the same short Structured output section", () => {
  const read = (path) => readFileSync(join(dirname(new URL(import.meta.url).pathname), "..", path), "utf8");
  for (const name of ["code-reviewer", "acceptance-tester"]) {
    const sections = ["claude", "opencode"].map((harness) => {
      const text = read(`.${harness}/agents/${name}.md`);
      const at = text.indexOf("## Structured output");
      assert.ok(at > 0, `${harness}/${name}: no Structured output section`);
      assert.ok(at > text.lastIndexOf("Reply to the main session"), "it comes last");
      const body = text.slice(at).trimEnd().split("\n");
      assert.ok(body.length <= 8, `${harness}/${name}: ${body.length} lines`);
      return body.join("\n");
    });
    assert.equal(sections[0], sections[1], `${name}: the same text in both harnesses`);
    assert.match(sections[0], /no\*\* file under `docs\/reviews\/`/);
  }
  assert.match(read(".claude/agents/acceptance-tester.md"), /A gap is a `major` finding, a remark a `minor` one/);
});
