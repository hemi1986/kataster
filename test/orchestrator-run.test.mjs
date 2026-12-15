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
import { commit, createFakeHarness, failure, implemented, ok, question } from "./fixtures/orchestrator/fake-harness.mjs";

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

/** A check that is red until `ok.txt` exists – what a failing test is for the gates. */
const CHECK = 'import { existsSync } from "node:fs";\nif (!existsSync("ok.txt")) { console.error("check: ok.txt is missing"); process.exit(1); }\n';

function project({ stories = [["ST-001", "extract-helper", {}]], check = false, limits = {} } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-run-"));
  const dir = join(scratch, "shop");
  mkdirSync(dir);
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, "src/shared.ts", "export const shared = 1;\n");
  if (check) write(dir, "scripts/check.mjs", CHECK);
  for (const [id, slug, opts] of stories) write(dir, `docs/stories/${id}-${slug}.md`, storyFile(id, slug, opts));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  if (check) {
    const file = join(dir, ".claude", "project.json");
    const profile = JSON.parse(readFileSync(file, "utf8"));
    profile.commands = { ...profile.commands, test: "node scripts/check.mjs" };
    writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`);
  }
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  const profile = readProfile(dir);
  const config = {
    ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG),
    worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, setup: [] },
  };
  config.limits = { ...config.limits, ...limits };
  return { scratch, dir, profile, config, worktrees: join(scratch, ".shop-worktrees", RUN) };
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
  return { result, store, adapter, lines, state: store.read(), integration: started.state.integrationWorktree };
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
// Lanes this version does not build
// --------------------------------------------------------------------------
test("a story of the light or the full lane is skipped with a line, and no step is started for it", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const r = await launch(p, []);
  assert.ok(r.lines.some((l) => /ST-001: skipped – lane light: needs reviews \(T09\)/.test(l)), r.lines.join("\n"));
  assert.deepEqual(r.state.stories, {});
  assert.equal(r.result.status, "finished");
  assert.equal(r.result.stop.reason, "nothing-left");
  assert.equal(r.adapter.calls.length, 0);
});

test("a builder that reports a risk raises the lane, and the story waits for the reviews of T09 as blocked", async () => {
  const p = project();
  const r = await launch(p, [builds({ riskFound: "the helper is used by the payment path" })]);
  const story = r.state.stories["ST-001"];
  assert.equal(story.lane, "full");
  assert.equal(story.phase, "blocked");
  assert.equal(story.blocked.kind, "step-failed");
  assert.match(story.blocked.detail, /needs reviews \(T09\)/);
  assert.deepEqual(subjects(p.dir, BRANCH), ["base"]);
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
  const fake = { id: "ST-009", title: "x", branch: null, mergedIn: false };
  const out = await mergeStory({ run, story: fake, worktree: run.integrationWorktree, criteria: [], env: {}, gateTimeoutMs: 1000, gateLog: join(p.scratch, "g.log"), e2e: false, noTracker: false, signal: new AbortController().signal });
  assert.ok(["failed", "gates"].includes(out.outcome.kind), JSON.stringify(out.outcome));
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

test("kataster run --dry-run lists the order, the lane and what is not built yet", () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}], ["ST-002", "check-stock", { risk: "medium" }], ["ST-003", "use-helper", { dependsOn: ["ST-001"] }]] });
  const r = run(p, ["--dry-run"]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /1\. ST-001 {2}extract helper {2}\[chore, lane fast\]/);
  assert.match(r.stdout, /ST-002 .*lane light.*skipped.*needs reviews \(T09\)/);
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
