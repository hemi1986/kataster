import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { finishRun } from "../.claude/orchestrator/finish.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: what the finish does with the configuration, and what the summary is made of (redaction, length, facts of the log)
// --------------------------------------------------------------------------
const URL = "https://github.example/shop/pull/12";
const ZW = "​";
const remoteBranch = (bare) => git(bare, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]);
const deps = (p, r, over = {}) => ({ root: p.dir, store: r.store, config: p.config, profile: p.profile, signal: new AbortController().signal, now: () => new Date(), say: () => {}, stop: null, ...over });
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("what the start said about pushing is what the finish does – a later configuration does not change it; a state without it follows the configuration", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  p.config.finish.push = false; // `--no-push`
  const r = await launch(p, [builds()]);
  assert.deepEqual(r.state.finish, { push: false, pullRequest: true }, "fixed when the run started");
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.finish.pushed, false);
  assert.equal(remoteBranch(bare).ok, false);
  assert.deepEqual(gh.calls(), []);
  assert.match(readFileSync(join(r.store.dir, "summary.md"), "utf8"), /Not pushed: pushing is switched off \(`finish\.push` in `\.claude\/project\.json`, or `--no-push`\)\. The branch is local\./);

  // A later call (what `resume` does, T13) with the configuration switched on: the run's own setting wins.
  p.config.finish.push = true;
  const later = await finishRun(deps(p, r));
  assert.equal(later.ok, true);
  assert.equal(later.report.pushed, false);
  assert.equal(remoteBranch(bare).ok, false, "no push although the configuration says so now");

  // A run.json from before T11 has no `finish`: the configuration applies.
  r.store.update((st) => {
    delete st.finish;
    return st;
  });
  const old = await finishRun(deps(p, r));
  assert.equal(old.ok, true, JSON.stringify(old));
  assert.equal(old.report.pushed, true);
  assert.equal(old.report.pr, URL);
  assert.equal(remoteBranch(bare).ok, true);
});

test("the pull request gets a shortened text above 60 000 characters, summary.md stays whole", async () => {
  const p = project();
  withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  const decisions = Array.from({ length: 800 }, (_, i) => ({ question: `Question number ${i} about the page size?`, decision: `Use ${i} rows`, why: `The list of case ${i} is long enough to need it` }));
  const r = await launch(p, [builds({ decisions })]);
  assert.equal(r.result.status, "finished");
  const whole = readFileSync(join(r.store.dir, "summary.md"), "utf8");
  const create = gh.calls().find((c) => c.args[1] === "create");
  assert.ok(whole.length > 60_000, String(whole.length));
  assert.match(whole, /Question number 799 about the page size\?/, "the file is whole");
  assert.ok(create.body.length <= 60_000, String(create.body.length));
  assert.match(create.body, /_The summary is longer than GitHub takes in a pull request and is cut here\. The whole text is in `\.claude\/state\/orchestrator\/2026-12-15\/summary\.md`/);
  assert.doesNotMatch(create.body, /Question number 799/);
  assert.ok(whole.startsWith(create.body.split("\n\n_The summary")[0]), "a part of the text, cut at a line");
  assert.equal(create.args[create.args.indexOf("--body-file") + 1].endsWith("pr-body.md"), true, "the cut text has a file of its own");
});

test("the summary is redacted and its model text defused; the base's flaky tests come from the log; Jira gets its hint", async () => {
  const p = project();
  withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  process.env.KATASTER_TEST_TOKEN = "tok_a1b2c3d4e5f6g7h8i9";
  const worktree = join(p.worktrees, "st-001");
  try {
    const r = await launch(p, [builds({
      decisions: [{ question: "Where does it live?", decision: `in ${p.dir}/src`, why: `seen from ${worktree} with ${process.env.KATASTER_TEST_TOKEN}; ask @octocat, see #5, mail bob@example.test` }],
    })]);
    assert.equal(r.result.status, "finished", JSON.stringify(r.result.stop));
    const created = gh.calls().find((c) => c.args[1] === "create").body;

    // the base's flaky tests are in the log of the run, not in a variable: a second finish reads them
    r.store.log({ type: "base-verify", ok: true, ms: 1, flaky: ["test/base.test.mjs"] });
    gh.set({ open: [{ url: URL, number: 12 }] });
    // (A project that really uses Jira links its stories first; the hint is a matter of the profile only.)
    const jira = { ...p.profile, backlog: { ...p.profile.backlog, provider: "jira" } };
    assert.equal((await finishRun(deps(p, r, { profile: jira }))).ok, true);
    const text = readFileSync(join(r.store.dir, "summary.md"), "utf8");
    assert.match(text, /## Flaky tests\n\n- test\/base\.test\.mjs \(base check\)/);
    assert.match(text, /## Tracker\n\nThe tracker is Jira: the run wrote no status there\. Run `\/backlog push`/);

    for (const out of [created, text]) {
      assert.doesNotMatch(out, new RegExp(escape(p.dir)), "the main checkout's path");
      assert.doesNotMatch(out, new RegExp(escape(p.scratch)), "no absolute path of the run");
      assert.doesNotMatch(out, /\.shop-worktrees/, "the worktree folder");
      assert.doesNotMatch(out, /tok_a1b2c3d4/, "a secret of the environment");
      assert.match(out, new RegExp(`ask @${ZW}octocat, see #${ZW}5, mail <email>`), "mentions and issues defused, the address redacted");
      assert.doesNotMatch(out, /bob@example\.test/, "the address is gone");
    }
  } finally {
    delete process.env.KATASTER_TEST_TOKEN;
  }
});
