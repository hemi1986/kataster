import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../.claude/orchestrator/store.ts";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { RUN, builds, launch, project, run, sh, storyFile, write } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// The command
// --------------------------------------------------------------------------
test("kataster run refuses inside a harness session, with one explaining line, and starts nothing", () => {
  const p = project();
  for (const variable of ["CLAUDECODE", "OPENCODE"]) {
    for (const args of [[], ["--harness", "claude"]]) {
      const r = run(p, args, { [variable]: "1" });
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, /start it in a terminal of your own, not inside a Claude Code or OpenCode session/);
    }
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
  // ST-003 waits for ST-001 today, but the rehearsal plays ST-001 first: it is in the order, and nothing is left.
  assert.match(r.stdout, /3\. ST-003 {2}use helper/);
  assert.doesNotMatch(r.stdout, /waits for|Not built by this run/);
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
});

test("kataster run --harness claude is no longer refused: the checks are the Claude adapter's, and nothing is started", () => {
  const p = project();
  const config = join(p.scratch, "claude-config");
  mkdirSync(config);
  // The repository is not trusted yet: the adapter says what to do.
  const untrusted = run(p, ["--check", "--harness", "claude"], { CLAUDE_CONFIG_DIR: config });
  assert.equal(untrusted.status, 1, `${untrusted.stdout}${untrusted.stderr}`);
  assert.match(untrusted.stderr, /error: start `claude` once in .* and accept the trust dialog/);
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ projects: { [p.dir]: { hasTrustDialogAccepted: true } } }));
  const r = run(p, ["--check", "--harness", "claude"], { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /Checks passed – nothing was started/);
  assert.doesNotMatch(r.stderr, /error:/, "the agents the installer ships list StructuredOutput");
  assert.ok(!existsSync(join(p.dir, ".claude", "state", "orchestrator")));
  assert.equal(sh(p.dir, "branch", "--list", "marathon/*"), "");
});

test("orchestrator.harness in the profile picks the adapter, and --harness wins over it", () => {
  const p = project();
  writeFileSync(join(p.dir, ".claude", "project.json"), JSON.stringify({ ...p.profile, orchestrator: { harness: "claude", worktree: { setup: [] } } }));
  sh(p.dir, "commit", "-q", "-am", "harness claude");
  const config = join(p.scratch, "claude-config");
  mkdirSync(config);
  const claude = run(p, ["--check"], { CLAUDE_CONFIG_DIR: config });
  assert.equal(claude.status, 1, `${claude.stdout}${claude.stderr}`);
  assert.match(claude.stderr, /accept the trust dialog/);
  const opencode = run(p, ["--check", "--harness", "opencode"], { CLAUDE_CONFIG_DIR: config });
  assert.equal(opencode.status, 0, `${opencode.stdout}${opencode.stderr}`);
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
