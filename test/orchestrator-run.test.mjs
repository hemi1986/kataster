import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { drive, readProfile, startRun, stepEnv } from "../.claude/orchestrator/driver.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { mergeStory } from "../.claude/orchestrator/merge.ts";
import { openStore } from "../.claude/orchestrator/store.ts";
import { commit, createFakeHarness, failure, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");
const opencodeFixture = resolve(here, "fixtures", "orchestrator", "opencode-server.mjs");
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const RUN = "2026-12-15";
const BRANCH = `marathon/${RUN}`;

// --------------------------------------------------------------------------
// The project: stories of the fast lane, a check the builder has to satisfy, a real verify.ts
// --------------------------------------------------------------------------
const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
const sh = (dir, ...args) => {
  const r = git(dir, ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args]);
  assert.ok(r.ok, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

const storyFile = (id, slug, { risk = "low", dependsOn = [] } = {}) =>
  [
    "---", `id: ${id}`, `title: ${slug.replace(/-/g, " ")}`, "type: chore", "priority: should", "status: ready", `risk: ${risk}`,
    ...(dependsOn.length ? [`depends_on: [${dependsOn.join(", ")}]`] : []),
    "---", "", "## Task", "Keep the order module tidy.", "", "## Acceptance Criteria", "", "- [ ] The helper is extracted", "- [ ] The notes are updated", "",
  ].join("\n");

/**
 * A check that is red until `ok.txt` exists – what a failing test is for the gates. `check: true` is red only once the
 * story's work (`src/helper.ts`) is there, so the base is green; `check: "base"` is red on the base as well.
 */
const CHECK = (always) => `import { existsSync } from "node:fs";\nif (${always ? "" : 'existsSync("src/helper.ts") && '}!existsSync("ok.txt")) { console.error("check: ok.txt is missing"); process.exit(1); }\n`;

function project({ stories = [["ST-001", "extract-helper", {}]], check = false, limits = {}, commands = null, files = {}, setup = [] } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-run-"));
  const dir = join(scratch, "shop");
  mkdirSync(dir);
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, "src/shared.ts", "export const shared = 1;\n");
  if (check) write(dir, "scripts/check.mjs", CHECK(check === "base"));
  for (const [path, content] of Object.entries(files)) write(dir, path, content);
  for (const [id, slug, opts] of stories) write(dir, `docs/stories/${id}-${slug}.md`, storyFile(id, slug, opts));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  const file = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  if (check) profile.commands = { ...profile.commands, test: "node scripts/check.mjs" };
  if (commands) profile.commands = { ...profile.commands, ...commands };
  // `setup: null` leaves the block out: the worktrees then run `commands.install`.
  if (setup !== null) profile.orchestrator = { worktree: { setup } };
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
  write(dir, ".gitignore", `${readFileSync(join(dir, ".gitignore"), "utf8")}\nseen\nnode_modules/\n`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  const loaded = readProfile(dir);
  const config = {
    ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG),
    worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, setup },
  };
  config.limits = { ...config.limits, ...limits };
  return { scratch, dir, profile: loaded, config, worktrees: join(scratch, ".shop-worktrees", RUN) };
}

/** What the main checkout looks like: where HEAD is, what is staged, what is changed, what is on disk. */
const checkout = (dir) => ({
  head: sh(dir, "rev-parse", "HEAD"),
  branch: sh(dir, "symbolic-ref", "HEAD"),
  index: sh(dir, "ls-files", "-s"),
  status: sh(dir, "status", "--porcelain"),
  story: readFileSync(join(dir, "docs/stories/ST-001-extract-helper.md"), "utf8"),
});

/** Starts a run like `main.ts` does and drives it with the fake harness. */
async function launch(p, script, { only = null, signal = new AbortController().signal, overrides } = {}) {
  const started = startRun({ root: p.dir, config: p.config, profile: p.profile, now: NOW, only, overrides });
  assert.ok(started.ok, started.detail);
  const store = openStore(p.dir, started.state.run);
  store.create(started.state);
  const adapter = createFakeHarness(script);
  const lines = [];
  let t = NOW.getTime();
  const result = await drive(started.state, { adapter, store, config: p.config, root: p.dir, now: () => new Date((t += 1000)), signal, say: (l) => lines.push(l) });
  return { result, store, adapter, lines, state: store.read(), integration: started.state.integrationWorktree, branch: started.state.integrationBranch };
}

/** A builder that does the story: a source file, then the boxes ticked, each its own commit. */
const builds = (over = {}, { extra = [] } = {}) => (request) => {
  commit(request.cwd, "src/helper.ts", "export const helper = () => 1;\n", "ST-001: extract the helper");
  for (const [path, content] of extra) commit(request.cwd, path, content, `ST-001: ${path}`);
  const file = join(request.cwd, "docs/stories/ST-001-extract-helper.md");
  commit(request.cwd, "docs/stories/ST-001-extract-helper.md", readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), "ST-001: tick the criteria");
  return ok(implemented({
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
      { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
    ],
    ...over,
  }), { session: "ses_b" });
};

const subjects = (dir, ref) => sh(dir, "log", "--topo-order", "--format=%s", ref).split("\n");

// --------------------------------------------------------------------------
// One story from `ready` to `done`
// --------------------------------------------------------------------------
test("a story of the fast lane goes from ready to done on the integration branch, and the main checkout stays as it was", async () => {
  const p = project();
  const before = checkout(p.dir);
  const r = await launch(p, [builds()], { only: ["ST-001"] });

  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.match(story.mergeCommit, /^[0-9a-f]{40}$/);
  assert.deepEqual(story.steps.map((s) => s.step).filter((s) => s !== "gates"), ["implement", "merge"]);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.equal(r.adapter.left, 0);

  // The commits: start, the builder's, the merge, done.
  assert.deepEqual(subjects(p.dir, BRANCH), [
    "ST-001: done", "Merge ST-001: extract helper", "ST-001: tick the criteria", "ST-001: extract the helper", "ST-001: start", "base",
  ]);
  // The integration branch has the story done, rendered into the backlog files.
  const integration = r.integration;
  assert.match(readFileSync(join(integration, "docs/stories/ST-001-extract-helper.md"), "utf8"), /^status: done$/m);
  assert.match(readFileSync(join(integration, "docs/stories/DONE.md"), "utf8"), /ST-001/);
  assert.ok(existsSync(join(integration, "src/helper.ts")));
  // The story's worktree is gone, its branch stays.
  assert.ok(!existsSync(join(p.worktrees, "st-001")));
  assert.ok(git(p.dir, ["rev-parse", "--verify", "--quiet", "refs/heads/st-001-extract-helper"]).ok);
  assert.deepEqual(checkout(p.dir), before, "the main checkout – HEAD, index, files – is untouched");
  assert.equal(sh(p.dir, "branch", "--show-current"), "main");
  // The state is on disk, with the step files.
  assert.ok(existsSync(join(r.store.dir, "steps", "st-001-01-implement.json")));
  assert.equal(JSON.parse(readFileSync(join(r.store.dir, "run.json"), "utf8")).status, "finished");
  assert.match(readFileSync(join(r.store.dir, "log.jsonl"), "utf8"), /"type":"run-end"/);
  assert.ok(r.lines.includes("ST-001: done"));
});

test("the builder gets the environment of an orchestrated step and an unchanged story file apart from its ticks", async () => {
  const p = project();
  const r = await launch(p, [builds()]);
  const request = r.adapter.calls[0];
  assert.equal(request.agent, "story-builder");
  assert.deepEqual(request.env, { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: RUN, KATASTER_STORY: "ST-001", KATASTER_SLOT: "0" });
  assert.deepEqual(request.env, stepEnv(RUN, "ST-001", 0));
  assert.equal(request.cwd, join(p.worktrees, "st-001"));
  assert.match(request.prompt, /ST-001: Extract helper|ST-001 – extract helper/);
});

// --------------------------------------------------------------------------
// A red gate: the next round sees the excerpt
// --------------------------------------------------------------------------
test("a red gate sends the builder back with the gate's output, the second round is green and merges", async () => {
  const p = project({ check: true });
  const r = await launch(p, [
    builds(),
    (request) => {
      assert.match(request.prompt, /ok\.txt is missing/, "the excerpt of the red gate is in the prompt");
      assert.match(request.prompt, /Fix story ST-001/);
      assert.equal(request.session, "ses_b", "the builder's session goes on");
      commit(request.cwd, "ok.txt", "yes\n", "ST-001: add the file the check wants");
      return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_b" });
    },
  ]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.equal(story.fixRounds, 1);
  assert.deepEqual(story.steps.map((s) => `${s.step}:${s.result}`).filter((s) => !s.startsWith("gates:ok")), ["implement:ready", "gates:red: verify", "implement:ready", "merge:merged"]);
  assert.ok(existsSync(join(r.integration, "ok.txt")));
  assert.ok(existsSync(join(r.store.dir, "gates", "st-001-02.log")), "the gate log of the red run is kept");
});

test("maxFixRounds red rounds block the story, and a blocked story does not stop the run", async () => {
  const p = project({ check: true, limits: { maxFixRounds: 1 } });
  const r = await launch(p, [builds(), (request) => {
    commit(request.cwd, "src/more.ts", "export {};\n", "ST-001: more");
    return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_b" });
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "fix-rounds");
  assert.equal(story.fixRounds, 1);
  assert.equal(r.state.consecutiveBlocked, 1);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"], "nothing of the story reached the integration branch");
  assert.ok(existsSync(join(p.worktrees, "st-001")), "the worktree of a blocked story stays for the user");
});

// --------------------------------------------------------------------------
// What the builder says
// --------------------------------------------------------------------------
test("a builder that is blocked by a question blocks the story and keeps the question", async () => {
  const p = project();
  const r = await launch(p, [() => ok(implemented({ result: "blocked", summary: "The rounding is not specified.", criteria: [], questions: [question()] }))]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "question");
  assert.ok(story.notes.some((n) => n.includes("Which rounding?")));
});

test("output that is not valid twice blocks the story with invalid-output", async () => {
  const p = project();
  const r = await launch(p, [() => ok({ result: "ready" }), () => ok({ result: "ready" })]);
  assert.equal(r.state.stories["ST-001"].blocked.kind, "invalid-output");
  assert.equal(r.adapter.calls.length, 2, "exactly one retry");
});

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
    run: r.state, story, worktree: wt, criteria: [], env: {}, gateTimeoutMs: 60_000, gateLog: join(p.scratch, "g.log"), e2e: false, noTracker: false,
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

// --------------------------------------------------------------------------
// The merge: conflict, a dirty integration worktree, order of dependent stories
// --------------------------------------------------------------------------
test("a conflict with the integration branch blocks the story with step-failed and leaves its branch as it was", async () => {
  const p = project();
  let integration = "";
  const r = await launch(p, [(request) => {
    integration = openStore(p.dir, RUN).read().integrationWorktree;
    commit(integration, "src/shared.ts", "export const shared = 'integration';\n", "integration moves on");
    return builds({}, { extra: [["src/shared.ts", "export const shared = 'story';\n"]] })(request);
  }]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "step-failed");
  assert.match(story.blocked.detail, /merge conflict with marathon\/2026-12-15 in: src\/shared\.ts/);
  const where = join(p.worktrees, "st-001");
  assert.equal(sh(where, "status", "--porcelain"), "", "the aborted rebase left a clean tree");
  assert.equal(sh(where, "branch", "--show-current"), "st-001-extract-helper");
  assert.ok(!existsSync(join(where, ".git", "rebase-merge")));
  assert.equal(subjects(p.dir, BRANCH)[0], "integration moves on");
});

test("a story branch that is behind the integration branch is rebased, gated again and merged", async () => {
  const p = project();
  const r = await launch(p, [(request) => {
    const integration = openStore(p.dir, RUN).read().integrationWorktree;
    commit(integration, "src/other.ts", "export const other = 1;\n", "integration moves on");
    return builds()(request);
  }]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.deepEqual(subjects(p.dir, BRANCH).slice(0, 2), ["ST-001: done", "Merge ST-001: extract helper"]);
  assert.ok(existsSync(join(r.integration, "src/other.ts")));
  assert.ok(existsSync(join(r.integration, "src/helper.ts")));
});

test("a dirty integration worktree stops the run with integration-red, nothing is repaired", async () => {
  const p = project();
  const r = await launch(p, [(request) => {
    writeFileSync(join(openStore(p.dir, RUN).read().integrationWorktree, "stray.txt"), "left behind\n");
    return builds()(request);
  }]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "integration-red");
  assert.match(r.result.stop.detail, /not clean before the merge: stray\.txt/);
  assert.equal(r.state.stories["ST-001"].phase, "merging", "the story stays where it was");
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"]);
});

test("the second story starts after the first is done, when it depends on it", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "use-helper", { dependsOn: ["ST-001"] }]] });
  const second = (request) => {
    commit(request.cwd, "src/use.ts", "export {};\n", "ST-002: use the helper");
    const file = join(request.cwd, "docs/stories/ST-002-use-helper.md");
    commit(request.cwd, "docs/stories/ST-002-use-helper.md", readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"), "ST-002: tick the criteria");
    return ok(implemented({ criteria: [{ criterion: "The helper is extracted", kind: "file", ref: "src/use.ts" }, { criterion: "The notes are updated", kind: "note", ref: "n/a" }] }), { session: "ses_c" });
  };
  const r = await launch(p, [builds(), second]);
  assert.deepEqual(Object.keys(r.state.stories), ["ST-001", "ST-002"]);
  assert.equal(r.state.stories["ST-002"].phase, "done");
  assert.equal(r.adapter.calls[1].story, "ST-002");
  assert.ok(existsSync(join(r.integration, "src/helper.ts")), "the second story was cut from the integration branch with the first in it");
});

// --------------------------------------------------------------------------
// Stops
// --------------------------------------------------------------------------
test("a refused login stops the run as harness-unavailable and blocks no story", async () => {
  const p = project();
  const r = await launch(p, [() => failure("auth", "401")]);
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "harness-unavailable");
  assert.equal(r.state.stories["ST-001"].phase, "implementing");
  assert.equal(r.state.stories["ST-001"].blocked, null);
  assert.equal(r.state.consecutiveBlocked, 0);
  assert.equal(r.adapter.closed, 1, "the adapter is closed");
});

test("an interrupt stops the run as interrupted and the story stays in its phase", async () => {
  const p = project();
  const abort = new AbortController();
  const r = await launch(p, [() => { abort.abort(); return failure("aborted", "stopped by the user"); }], { signal: abort.signal });
  assert.equal(r.result.status, "stopped");
  assert.equal(r.result.stop.reason, "interrupted");
  assert.equal(r.state.stories["ST-001"].phase, "implementing");
});

test("--max-stories 1 stops after the first story", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "use-helper", {}]] });
  const r = await launch(p, [builds()], { overrides: { maxStories: 1 } });
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "max-stories");
  assert.deepEqual(Object.keys(r.state.stories), ["ST-001"]);
});

test("a run on a repository without a story to build ends at once with nothing-left", async () => {
  const p = project({ stories: [] });
  const r = await launch(p, []);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.equal(r.adapter.opened, 1);
  assert.equal(r.adapter.closed, 1);
});

test("mergeStory: a story without a branch fails with a reason, it does not throw", async () => {
  const p = project();
  const r = await launch(p, []);
  const run = r.state;
  const fake = { id: "ST-009", title: "x", branch: null, mergedIn: false, reviews: [] };
  const out = await mergeStory({ run, story: fake, worktree: run.integrationWorktree, criteria: [], env: {}, gateTimeoutMs: 1000, gateLog: join(p.scratch, "g.log"), e2e: false, noTracker: false, commitReviews: true, baseFlaky: [], root: p.dir, signal: new AbortController().signal });
  assert.ok(["failed", "gates"].includes(out.outcome.kind), JSON.stringify(out.outcome));
});

// --------------------------------------------------------------------------
// T08b: the base is verified before the first story
// --------------------------------------------------------------------------
const baseLog = (r) => readFileSync(join(r.store.dir, "log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "base-verify");

test("a red base ends the run as finished without a model call; after the repair a new run starts", async () => {
  const p = project({ check: "base" });
  const r = await launch(p, []);
  assert.equal(r.adapter.calls.length, 0, "no model call");
  assert.deepEqual(r.state.stories, {}, "no story started");
  assert.equal(r.result.status, "finished", "there is nothing to resume");
  assert.equal(r.result.stop.reason, "integration-red");
  assert.match(r.result.stop.detail, /^the base is red before the first story: test red$/);
  assert.match(readFileSync(join(r.store.dir, "base-verify.log"), "utf8"), /check: ok\.txt is missing/);
  assert.ok(r.lines.some((l) => /check: ok\.txt is missing/.test(l)), "the end of the excerpt is on the terminal");
  assert.ok(r.lines.includes(`log: ${join(r.store.dir, "base-verify.log")}`));
  assert.ok(r.lines.some((l) => l === "no story was started; fix main and start `kataster run` again"), r.lines.join("\n"));
  assert.ok(!existsSync(r.integration), "the integration worktree is gone");
  assert.ok(git(p.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}`]).ok, "the branch stays");
  assert.match(sh(p.dir, "show", `${r.branch}:docs/stories/ST-001-extract-helper.md`), /^status: ready$/m, "the story is still ready");
  assert.equal(baseLog(r).length, 1);
  assert.equal(baseLog(r)[0].ok, false);

  // The repair is a commit on main; the next run is cut from it, under a new name.
  commit(p.dir, "ok.txt", "yes\n", "repair the base");
  const again = await launch(p, [builds()]);
  assert.equal(again.branch, `${BRANCH}-2`);
  assert.equal(again.state.stories["ST-001"].phase, "done");
  assert.equal(baseLog(again)[0].ok, true);
});

test("the command exits 1 on a red base and has started nothing", () => {
  const p = project({ check: "base" });
  const r = run(p, []);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /the base is red before the first story/);
  assert.match(r.stdout, /no story was started; fix main and start `kataster run` again/);
  assert.match(r.stdout, /finished – integration-red/);
  assert.equal(JSON.parse(run(p, ["status", "--json"]).stdout).status, "finished");
});

test("--check and --dry-run say that they do not verify the base", () => {
  const p = project({ check: true });
  for (const flag of ["--check", "--dry-run"]) {
    const r = run(p, [flag]);
    assert.equal(r.status, 0, `${flag}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /The base is not verified/);
  }
});

test("a run without a startable story verifies nothing", async () => {
  for (const stories of [[], [["ST-001", "extract-helper", { dependsOn: ["ST-009"] }]]]) {
    const p = project({ check: true, stories });
    const r = await launch(p, []);
    assert.equal(r.result.status, "finished");
    assert.equal(r.result.stop.reason, "nothing-left");
    assert.ok(!existsSync(join(r.store.dir, "base-verify.log")), "verify did not run");
    assert.deepEqual(baseLog(r), []);
  }
});

test("a project whose tests work only after the install has a green base: the install runs before the check", async () => {
  const p = project({
    setup: null,
    commands: { install: "node scripts/install.mjs", test: "node scripts/needs-install.mjs" },
    files: {
      "scripts/install.mjs": 'import { mkdirSync, writeFileSync } from "node:fs";\nmkdirSync("node_modules", { recursive: true });\nwriteFileSync("node_modules/ready", "1");\n',
      "scripts/needs-install.mjs": 'import { existsSync } from "node:fs";\nif (!existsSync("node_modules/ready")) { console.error("needs-install: run the install first"); process.exit(1); }\n',
    },
  });
  const r = await launch(p, [builds()]);
  assert.equal(baseLog(r)[0].ok, true, readFileSync(join(r.store.dir, "base-verify.log"), "utf8"));
  assert.equal(r.state.stories["ST-001"].phase, "done", "the story worktree installs too");
});

test("an install that fails is a red base", async () => {
  const p = project({ setup: null, commands: { install: 'node -e "process.exit(3)"' } });
  const r = await launch(p, []);
  assert.equal(r.adapter.calls.length, 0);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "integration-red");
  assert.match(r.result.stop.detail, /the base is red before the first story: the setup of the base failed – setup 'node -e .*' failed \(exit 3\)/);
  assert.deepEqual(r.state.stories, {});
});

// --------------------------------------------------------------------------
// T08b: the flaky log is the integration branch's
// --------------------------------------------------------------------------
const FLAKY_FILES = {
  "test/a.test.mjs": "// a test file\n",
  "scripts/one.mjs": "console.log('ran', process.argv[2]);\n",
};
const flakyCommands = { test: "node scripts/suite.mjs", testFile: "node scripts/one.mjs {file}" };
const FAIL_ONCE = "console.log('✗ FAIL test/a.test.mjs');\nwriteFileSync('seen', '1');\nprocess.exit(1);\n";

test("a flaky test of a story: the story is done, the worktree gone, one line on the integration branch, none on the story branch", async () => {
  const p = project({
    commands: flakyCommands,
    files: {
      ...FLAKY_FILES,
      // Red once in a worktree that has the story's work, green on its own: the base never wobbles.
      "scripts/suite.mjs": `import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync('src/helper.ts') || existsSync('seen')) process.exit(0);\n${FAIL_ONCE}`,
    },
  });
  const before = checkout(p.dir);
  const r = await launch(p, [builds()]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.phase, "done");
  assert.ok(story.notes.includes("flaky: test/a.test.mjs"));
  assert.ok(!existsSync(join(p.worktrees, "st-001")), "the worktree is removed – the shared log did not hold it");
  const logged = readFileSync(join(r.integration, "docs/stories/metrics/flaky.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(logged.length, 1);
  assert.equal(logged[0].file, "test/a.test.mjs");
  assert.equal(logged[0].branch, "st-001-extract-helper");
  assert.match(sh(p.dir, "show", "--name-only", "--format=", r.branch), /flaky\.jsonl/, "the done commit holds it");
  assert.doesNotMatch(sh(p.dir, "log", "--name-only", "--format=", "main..st-001-extract-helper"), /flaky\.jsonl/, "no commit of the story branch does");
  assert.deepEqual(checkout(p.dir), before, "the main checkout is untouched");
});

test("a flaky test of the base is logged with the first merge, with the integration branch and the base commit", async () => {
  const p = project({
    commands: flakyCommands,
    files: { ...FLAKY_FILES, "scripts/suite.mjs": `import { existsSync, writeFileSync } from 'node:fs';\nif (existsSync('seen')) process.exit(0);\n${FAIL_ONCE}` },
  });
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.deepEqual(baseLog(r)[0].flaky, ["test/a.test.mjs"]);
  const logged = readFileSync(join(r.integration, "docs/stories/metrics/flaky.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(logged.map((l) => l.branch).sort(), [r.branch, "st-001-extract-helper"].sort());
  assert.equal(logged.find((l) => l.branch === r.branch).commit, r.state.baseCommit);
  assert.match(sh(p.dir, "show", "--name-only", "--format=", r.branch), /flaky\.jsonl/);
});

test("a flaky log that git ignores goes to the main checkout and nothing is committed for it", async () => {
  const p = project({
    commands: flakyCommands,
    files: { ...FLAKY_FILES, "scripts/suite.mjs": `import { existsSync, writeFileSync } from 'node:fs';\nif (!existsSync('src/helper.ts') || existsSync('seen')) process.exit(0);\n${FAIL_ONCE}` },
  });
  write(p.dir, ".gitignore", `${readFileSync(join(p.dir, ".gitignore"), "utf8")}\ndocs/stories/metrics/\n`);
  sh(p.dir, "commit", "-q", "-am", "keep the metrics local");
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done");
  assert.doesNotMatch(sh(p.dir, "show", "--name-only", "--format=", r.branch), /flaky\.jsonl/);
  assert.equal(readFileSync(join(p.dir, "docs/stories/metrics/flaky.jsonl"), "utf8").trim().split("\n").length, 1);
  assert.equal(sh(p.dir, "status", "--porcelain"), "", "the main checkout shows nothing: git ignores the log");
});

// --------------------------------------------------------------------------
// The command
// --------------------------------------------------------------------------
/** An `opencode` on the PATH that is the fake server of the adapter tests. */
function fakeOpencode(scratch) {
  const bin = join(scratch, "bin");
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "opencode");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${opencodeFixture}" "$@"\n`);
  chmodSync(file, 0o755);
  return bin;
}

function run(p, args, env = {}) {
  // A test must not be stopped by the session that runs it (E5); the ones that mean it set the variable themselves.
  const base = { ...process.env, PATH: `${fakeOpencode(p.scratch)}${delimiter}${process.env.PATH}` };
  delete base.CLAUDECODE;
  delete base.OPENCODE;
  Object.assign(base, env);
  return spawnSync(process.execPath, [cli, "run", ...args], { cwd: p.dir, encoding: "utf8", env: base });
}

test("kataster run refuses inside a harness session, with one explaining line, and starts nothing", () => {
  const p = project();
  for (const variable of ["CLAUDECODE", "OPENCODE"]) {
    const r = run(p, [], { [variable]: "1" });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /start it in a terminal of your own, not inside a Claude Code or OpenCode session/);
  }
  assert.ok(!existsSync(join(p.dir, ".claude", "state", "orchestrator")));
  assert.equal(sh(p.dir, "branch", "--list", "marathon/*"), "");
});

test("kataster run --check runs the checks without a model and without a run", () => {
  const p = project();
  const r = run(p, ["--check"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /Checks passed – nothing was started/);
  assert.ok(!existsSync(join(p.dir, ".claude", "state", "orchestrator")));
  assert.equal(sh(p.dir, "branch", "--list", "marathon/*"), "");
});

test("kataster run --check reports what keeps a run from starting", () => {
  const p = project();
  writeFileSync(join(p.dir, ".claude", "project.json"), JSON.stringify({ ...p.profile, orchestrator: { limits: { maxFixRounds: "three" } } }));
  sh(p.dir, "commit", "-q", "-am", "bad config");
  const r = run(p, ["--check"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /error: .*orchestrator\.limits\.maxFixRounds/);
  const marathon = project();
  mkdirSync(join(marathon.dir, ".claude", "state"), { recursive: true });
  writeFileSync(join(marathon.dir, ".claude", "state", "marathon.json"), JSON.stringify({ run: "2026-12-01", status: "running" }));
  const m = run(marathon, ["--check"]);
  assert.equal(m.status, 1);
  assert.match(m.stderr, /the story marathon 2026-12-01 is running/);
});

test("kataster run --check warns about uncommitted stories and a missing check command", () => {
  const p = project();
  write(p.dir, "docs/stories/ST-009-new-thing.md", storyFile("ST-009", "new-thing"));
  const r = run(p, ["--check"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /warning: uncommitted files in docs\/stories\//);
  assert.match(r.stderr, /warning: no lint, typecheck or test command is configured/);
});

test("kataster run --dry-run lists the order and the lane of every story", () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", { risk: "medium" }], ["ST-003", "use-helper", { dependsOn: ["ST-001"] }]] });
  const r = run(p, ["--dry-run"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /1\. ST-001 {2}extract helper {2}\[chore, lane fast\]/);
  assert.match(r.stdout, /ST-002 {2}check stock {2}\[chore, lane light\]/);
  assert.doesNotMatch(r.stdout, /skipped|needs reviews/);
  assert.match(r.stdout, /ST-003 .*waits for ST-001/);
  assert.equal(sh(p.dir, "branch", "--list", "marathon/*"), "", "a dry run creates nothing");
});

test("kataster run: wrong use is exit 2 with the usage; what comes later says so", () => {
  const p = project();
  for (const args of [["--parallel", "2"], ["--stories", "nope"], ["--max-stories", "0"], ["--harness", "gemini"], ["--budget-usd", "-1"], ["--bogus"], ["frobnicate"]]) {
    const r = run(p, args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /Usage:|comes with T/);
  }
  for (const word of ["resume", "answers", "retry"]) {
    const r = run(p, [word]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /comes with T1?\d/);
  }
  assert.equal(run(p, ["--harness", "claude"]).status, 2);
});

test("kataster run status: no run, then the latest run as a table and as JSON", async () => {
  const p = project();
  assert.match(run(p, ["status"]).stdout, /No orchestrator run here yet/);
  await launch(p, [builds()]);
  const table = run(p, ["status"]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Run 2026-12-15 on marathon\/2026-12-15 – finished/);
  assert.match(table.stdout, /Story\s+Phase\s+Rounds\s+Time\s+Tokens\s+Reason/);
  assert.match(table.stdout, /ST-001\s+done\s+0/);
  const json = JSON.parse(run(p, ["status", "--json"]).stdout);
  assert.equal(json.run, RUN);
  assert.equal(json.status, "finished");
  assert.equal(json.stories[0].story, "ST-001");
  assert.equal(json.stories[0].phase, "done");
});

test("the marathon and the adopt run refuse to start while an orchestrator run is running", async () => {
  const p = project();
  await launch(p, [() => failure("auth", "401")]);
  assert.equal(openStore(p.dir, RUN).read().status, "stopped");
  // A stopped run does not hold the checkout; a running one does.
  openStore(p.dir, RUN).update((s) => ({ ...s, status: "running" }));
  const marathon = spawnSync(process.execPath, [join(p.dir, ".claude/skills/marathon/scripts/marathon-state.ts"), "start-run"], { cwd: p.dir, encoding: "utf8" });
  assert.equal(marathon.status, 1, `${marathon.stdout}${marathon.stderr}`);
  assert.match(`${marathon.stdout}${marathon.stderr}`, /The orchestrator run 2026-12-15 is running/);
  const adopt = spawnSync(process.execPath, [join(p.dir, ".claude/skills/adopt/scripts/adopt-state.ts"), "start-run"], { cwd: p.dir, encoding: "utf8" });
  assert.equal(adopt.status, 1, `${adopt.stdout}${adopt.stderr}`);
  assert.match(`${adopt.stdout}${adopt.stderr}`, /The orchestrator run 2026-12-15 is running/);
  openStore(p.dir, RUN).update((s) => ({ ...s, status: "stopped" }));
  const free = spawnSync(process.execPath, [join(p.dir, ".claude/skills/marathon/scripts/marathon-state.ts"), "start-run"], { cwd: p.dir, encoding: "utf8" });
  assert.doesNotMatch(`${free.stdout}${free.stderr}`, /orchestrator run/);
});
