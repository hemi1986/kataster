import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mergeStory } from "../.claude/orchestrator/merge.ts";
import { commit, failure, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, builds, launch, project, sh, subjects } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// Reviews (T09)
// --------------------------------------------------------------------------
const readFile = (r, path) => readFileSync(join(r.integration, path), "utf8");
const reviewCommits = (dir, ref) => subjects(dir, ref).filter((l) => /review round/.test(l));

test("a story of the light lane is reviewed by the code reviewer alone; the review file is committed on the story branch and merged", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, [builds(), (request) => {
    assert.equal(request.agent, "code-reviewer");
    assert.equal(request.session, null, "a review starts a new session");
    assert.match(request.prompt, /Review story ST-001 – extract helper as the code reviewer/);
    assert.match(request.prompt, /\+export const helper/, "the diff");
    assert.doesNotMatch(request.prompt, /Changes since your last review/, "a first review has no fix diff");
    return ok(reviewed({ summary: "Looks right." }), { session: "ses_r" });
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.equal(story.lane, "light");
  assert.deepEqual(story.steps.map((s) => s.step).filter((s) => s !== "gates"), ["implement", "code-reviewer", "merge"]);
  assert.equal(story.reviews.length, 1);
  assert.equal(story.reviews[0].round, 1);
  assert.match(story.reviews[0].commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(subjects(p.dir, BRANCH).slice(0, 5), ["ST-001: done", "Merge ST-001: extract helper", "ST-001: review round 1", "ST-001: tick the criteria", "ST-001: extract the helper"]);
  assert.match(readFile(r, "docs/reviews/ST-001-code-review.md"), /^# Code review – ST-001: extract helper\n[^]*Verdict: ready to merge\n\nLooks right\.\n$/);
  assert.ok(!existsSync(join(r.integration, "docs/reviews/ST-001-acceptance.md")), "the light lane has no acceptance tester");
  assert.equal(r.adapter.left, 0);
});

test("a fast story starts no reviewer", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.deepEqual(r.adapter.calls.map((c) => c.agent), ["story-builder"]);
  assert.deepEqual(r.state.stories["ST-001"].reviews, []);
  assert.deepEqual(reviewCommits(p.dir, BRANCH), []);
});

test("a builder that reports a risk raises the lane: both reviewers run, one after the other, each in a new session", async () => {
  const p = project();
  const r = await launch(p, [
    builds({ riskFound: "the helper is used by the payment path" }),
    () => ok(reviewed({ summary: "Code is fine." }), { session: "ses_cr" }),
    (request) => {
      assert.equal(request.agent, "acceptance-tester");
      assert.equal(request.session, null);
      return ok(reviewed({ summary: "Accepted." }), { session: "ses_at" });
    },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.lane, "full");
  assert.equal(story.laneRaised, "the helper is used by the payment path");
  assert.equal(story.phase, "done");
  assert.deepEqual(story.reviews.map((x) => [x.agent, x.round]), [["code-reviewer", 1], ["acceptance-tester", 1]], "one round, two reviewers");
  assert.deepEqual(reviewCommits(p.dir, BRANCH), ["ST-001: review round 1"], "one commit for the round");
  assert.ok(existsSync(join(r.integration, "docs/reviews/ST-001-code-review.md")));
  assert.match(readFile(r, "docs/reviews/ST-001-acceptance.md"), /^# Acceptance – ST-001/);
});

test("a pass with a merge blocker is a fix round; the re-review gets the old finding, the whole diff and the changes since", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const blocker = finding({ severity: "blocker", mergeBlocker: "security", file: "src/helper.ts", line: 1, finding: "The helper trusts its input." });
  const r = await launch(p, [
    builds(),
    () => ok(reviewed({ verdict: "pass", summary: "Fine, apart from one thing.", findings: [blocker] }), { session: "ses_r1" }),
    (request) => {
      assert.equal(request.agent, "story-builder");
      assert.equal(request.session, "ses_b", "the builder's session goes on");
      assert.match(request.prompt, /Fix story ST-001 – extract helper: a review found the findings below/);
      assert.match(request.prompt, /\*\*CR-1\*\* \(blocker · merge-blocker: security\) `src\/helper\.ts:1` – The helper trusts its input\./);
      commit(request.cwd, "src/helper.ts", "export const helper = (x: number) => (Number.isFinite(x) ? x : 0);\n", "ST-001: validate the input");
      return ok(implemented({
        resolved: [{ id: "CR-1", action: "fixed", note: "rejects what is not a number" }],
        criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }],
      }), { session: "ses_b" });
    },
    (request) => {
      assert.equal(request.agent, "code-reviewer");
      assert.equal(request.session, null, "a re-review is a new session as well");
      assert.match(request.prompt, /Re-review story ST-001/);
      assert.match(request.prompt, /The builder says: fixed – rejects what is not a number/);
      assert.match(request.prompt, /## Changes since your last review/);
      assert.match(request.prompt, /This is where to look first, not the limit of the review/);
      const [whole, since] = request.prompt.split("## Changes since your last review");
      assert.match(whole, /diff --git a\/src\/helper\.ts b\/src\/helper\.ts\nnew file mode/, "the whole diff is still there: the file as the story made it");
      assert.match(since, /-export const helper = \(\) => 1;\n\+export const helper = \(x: number\)/, "the changes since the last review");
      assert.doesNotMatch(since, /export const order/, "only what changed");
      return ok(reviewed({ summary: "Fixed.", previous: [{ id: "CR-1", state: "fixed" }] }), { session: "ses_r2" });
    },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done", story.blocked?.detail);
  assert.equal(story.fixRounds, 1);
  assert.deepEqual(story.reviews.map((x) => [x.agent, x.round, x.verdict]), [["code-reviewer", 1, "pass"], ["code-reviewer", 2, "pass"]]);
  assert.equal(story.reviews[0].findings[0].id, "CR-1");
  assert.deepEqual(story.steps.map((s) => s.step).filter((s) => s !== "gates"), ["implement", "code-reviewer", "implement", "code-reviewer", "merge"]);
  assert.deepEqual(reviewCommits(p.dir, BRANCH), ["ST-001: review round 2", "ST-001: review round 1"]);
  assert.match(readFile(r, "docs/reviews/ST-001-code-review.md"), /Round: 2/);
  assert.equal(r.adapter.left, 0);
});

test("a finding that survives its fix pass hands the story to the user: blocked still-open, the worktree stays", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const blocker = finding({ severity: "blocker", mergeBlocker: "privacy" });
  const r = await launch(p, [
    builds(),
    () => ok(reviewed({ verdict: "fix", findings: [blocker] })),
    (request) => {
      commit(request.cwd, "src/more.ts", "export const more = 1;\n", "ST-001: more");
      return ok(implemented({ resolved: [{ id: "CR-1", action: "fixed", note: "tried" }], criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_b" });
    },
    () => ok(reviewed({ verdict: "fix", previous: [{ id: "CR-1", state: "still-open" }] })),
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "still-open");
  assert.match(story.blocked.detail, /CR-1 \(src\/helper\.ts:3\) still open/);
  assert.equal(story.reviews[1].findings[0].stillOpen, true);
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"], "nothing reached the integration branch");
  assert.ok(existsSync(join(p.worktrees, "st-001")));
  const file = readFileSync(join(p.worktrees, "st-001", "docs/reviews/ST-001-code-review.md"), "utf8");
  assert.match(file, /blocker · still open/);
});

test("a reviewer that blocks the story is a blocked story with its question; review files are written for it", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, [builds(), () => ok(reviewed({ verdict: "block", summary: "Cannot be solved as written.", questions: [question({ kind: "domain" })] }))]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "review-block");
  assert.match(readFileSync(join(p.worktrees, "st-001", "docs/reviews/ST-001-code-review.md"), "utf8"), /## Questions\n\n- \(domain\) Which rounding\?/);
});

test("the merge renders the review files again from the run's state and commits what differs", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, [builds(), () => ok(reviewed({ summary: "Looks right." }))]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  // The run removed the worktree; a fresh one on the story branch stands in for a story in `merging` whose review file
  // somebody changed.
  const story = { ...r.state.stories["ST-001"], phase: "merging" };
  const wt = join(p.worktrees, "st-001");
  sh(p.dir, "worktree", "add", "-q", wt, "st-001-extract-helper");
  writeFileSync(join(wt, "docs/reviews/ST-001-code-review.md"), "the builder wrote this\n");
  sh(wt, "commit", "-q", "-am", "somebody edits the review");
  const out = await mergeStory({
    run: r.state, story, worktree: wt, criteria: [], env: {}, gateTimeoutMs: 60_000, gateLog: join(p.scratch, "g.log"), e2e: false, ownVerify: join(p.scratch, "own-verify.json"), noTracker: false,
    commitReviews: true, baseFlaky: [], root: p.dir, signal: new AbortController().signal,
  });
  assert.notEqual(out.outcome.kind, "failed", JSON.stringify(out.outcome));
  assert.match(readFileSync(join(wt, "docs/reviews/ST-001-code-review.md"), "utf8"), /^# Code review – ST-001/);
  assert.equal(sh(wt, "log", "--format=%s", "-1", "--", "docs/reviews/ST-001-code-review.md"), "ST-001: review round 1");
});

test("a reviewer that fails twice blocks the story with step-failed, and a retry looks at the story with the same reviewers again", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, [builds(), () => failure("crash", "a"), () => failure("crash", "b")]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "step-failed");
  assert.deepEqual(story.pendingReviewers, ["code-reviewer"]);
  assert.deepEqual(story.reviews, []);
});
