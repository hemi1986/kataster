import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { fakeGh, withOrigin } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, builds, launch, project, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T11: the finish – a last check, the summary, the push, the pull request. A bare repository is origin, gh is a stand-in.
// --------------------------------------------------------------------------
const URL = "https://github.example/shop/pull/12";
/** A check that is green in a story's worktree and in the base and red on the integration branch once the story is merged. */
const RED_AT_THE_END = `import { existsSync } from "node:fs";\nimport { basename } from "node:path";\nif (basename(process.cwd()) === "integration" && existsSync("src/helper.ts")) { console.error("final check: boom"); process.exit(1); }\n`;
const summaryOf = (r) => readFileSync(join(r.store.dir, "summary.md"), "utf8");
const originTip = (bare) => git(bare, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]);

test("a run that merged a story ends in a pushed branch and a pull request whose text is the summary", async () => {
  const p = project();
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  const mainBefore = sh(bare, "rev-parse", "refs/heads/main");
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.pr, URL);
  assert.equal(r.state.pr, URL, "the URL is in the state");
  assert.equal(r.result.finish.pushed, true);
  assert.equal(r.result.finish.verify, "green");

  assert.equal(originTip(bare).stdout.trim(), sh(p.dir, "rev-parse", BRANCH), "the integration branch is on origin");
  assert.equal(sh(bare, "rev-parse", "refs/heads/main"), mainBefore, "the default branch is not touched");
  assert.equal(sh(p.dir, "config", `branch.${BRANCH}.remote`), "origin", "-u: the branch tracks its remote");

  const [list, create, ...more] = gh.calls();
  assert.equal(more.length, 0);
  assert.deepEqual(list.args, ["pr", "list", "--head", BRANCH, "--state", "open", "--json", "url,number,isDraft"]);
  assert.equal(create.args.slice(0, 2).join(" "), "pr create");
  const flag = (name) => create.args[create.args.indexOf(name) + 1];
  assert.equal(flag("--base"), "main", "the default branch, not origin/main");
  assert.equal(flag("--head"), BRANCH);
  assert.equal(flag("--title"), "Staffellauf 2026-12-15: 1 story");
  assert.ok(!create.args.includes("--draft"));
  assert.equal(create.prompt, "1");
  assert.equal(realpathSync(create.cwd), realpathSync(r.integration));
  assert.equal(create.body, summaryOf(r), "the text of the pull request is the summary");
  assert.match(create.body, /^# Staffellauf 2026-12-15\n/);
  assert.match(create.body, /- ST-001 – extract helper/);

  assert.ok(existsSync(join(r.store.dir, "final-verify.log")), "the log of the last check");
  assert.ok(existsSync(r.integration), "the integration worktree stays");
  assert.ok(r.lines.some((l) => l.startsWith("summary: ")));
});

test("an open pull request of the branch is edited, not opened a second time", async () => {
  const p = project();
  withOrigin(p);
  const gh = fakeGh(p, { open: [{ url: "https://github.example/shop/pull/7", number: 7 }] });
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.pr, "https://github.example/shop/pull/7");
  const calls = gh.calls();
  assert.deepEqual(calls.map((c) => c.args.slice(0, 2).join(" ")), ["pr list", "pr edit"]);
  assert.deepEqual(calls[1].args.slice(0, 3), ["pr", "edit", "7"]);
  assert.equal(calls[1].body, summaryOf(r));
  assert.ok(!calls.some((c) => c.args.includes("view")), "gh pr view finds closed pull requests too");
});

test("a red final check: the run is finished, the pull request is a draft and the first line of the summary says so", async () => {
  const p = project({ commands: { test: "node scripts/check.mjs" }, files: { "scripts/check.mjs": RED_AT_THE_END } });
  const bare = withOrigin(p);
  const gh = fakeGh(p, { createUrl: URL });
  const r = await launch(p, [builds()]);
  assert.equal(r.state.stories["ST-001"].phase, "done", "the story's own gates were green");
  assert.equal(r.result.status, "finished", "red does not stop the run");
  assert.equal(r.result.stop?.reason ?? null, "nothing-left");
  assert.equal(r.result.finish.verify, "red");
  const create = gh.calls().find((c) => c.args[1] === "create");
  assert.ok(create.args.includes("--draft"));
  assert.match(summaryOf(r).split("\n")[0], /^\*\*The final check of `staffellauf\/2026-12-15` is red/);
  assert.match(readFileSync(join(r.store.dir, "final-verify.log"), "utf8"), /final check: boom/);
  assert.ok(r.lines.some((l) => /the final check is red/.test(l)));
  assert.ok(originTip(bare).ok, "the branch is pushed all the same");
});

test("without a remote `origin`: nothing is pushed, no pull request, one line in the summary and on the terminal – and no error", async () => {
  const p = project();
  const gh = fakeGh(p, {});
  const r = await launch(p, [builds()]);
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.pr, null);
  assert.equal(r.result.finish.pushed, false);
  assert.match(r.result.finish.note, /no remote origin/);
  assert.deepEqual(gh.calls(), []);
  assert.match(summaryOf(r), /Not pushed: this repository has no remote `origin`\. The branch is local\./);
  assert.equal(r.result.finish.verify, "green", "the last check runs all the same");
});
