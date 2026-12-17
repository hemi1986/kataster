import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../.claude/orchestrator/git.ts";
import { commit } from "./fixtures/orchestrator/fake-harness.mjs";
import { BRANCH, baseLog, builds, checkout, launch, project, run, sh, subjects, write } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T08b: the base is verified before the first story
// --------------------------------------------------------------------------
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
  assert.ok(r.lines.some((l) => l === "no story was started; fix main and start `kataster staffellauf` again"), r.lines.join("\n"));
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
  assert.match(r.stdout, /no story was started; fix main and start `kataster staffellauf` again/);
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
  // One line from the story's gates, one from the final check of the integration branch (it has no `seen` either).
  assert.deepEqual(logged.map((l) => [l.file, l.branch]), [["test/a.test.mjs", "st-001-extract-helper"], ["test/a.test.mjs", r.branch]]);
  assert.match(sh(p.dir, "show", "--name-only", "--format=", `${r.branch}~1`), /flaky\.jsonl/, "the done commit holds the story's line");
  assert.deepEqual(subjects(p.dir, r.branch).slice(0, 2), [`${r.state.run}: log the flaky tests of the final check`, "ST-001: done"]);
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
  // The story's gates and the final check each found it once; both lines are in the main checkout, none is committed.
  assert.equal(readFileSync(join(p.dir, "docs/stories/metrics/flaky.jsonl"), "utf8").trim().split("\n").length, 2);
  assert.equal(sh(p.dir, "status", "--porcelain"), "", "the main checkout shows nothing: git ignores the log");
});
