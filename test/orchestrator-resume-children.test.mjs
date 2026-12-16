import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "../.claude/orchestrator/gates.ts";
import { createClaudeAdapter } from "../.claude/orchestrator/harness/claude.ts";
import { createOpenCodeAdapter } from "../.claude/orchestrator/harness/opencode.ts";
import { processStart, readChildren, takeDriver } from "../.claude/orchestrator/store.ts";
import { driverProcess, stateOf } from "./fixtures/orchestrator/killed.mjs";
import { claudeFixture, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13: the detached processes of a driver – written down while they run, ended by the next driver
// --------------------------------------------------------------------------
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (condition, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return condition();
};
const scratch = () => mkdtempSync(join(tmpdir(), "kataster-children-"));
const records = (root, list) => {
  const file = join(root, ".claude/state/orchestrator/children.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list));
};

/** As the project's test command: in the story's worktree it kills the driver once and goes on running. */
const HANG = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const { KATASTER_TEST_PID: driver, KATASTER_TEST_SCRATCH: scratch } = process.env;
if (driver && process.cwd().endsWith("st-001") && !existsSync(scratch + "/hung")) {
  const written = () => { try { return JSON.parse(readFileSync(scratch + "/shop/.claude/state/orchestrator/children.json", "utf8")).length > 0; } catch { return false; } };
  while (!written()) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  writeFileSync(scratch + "/hung", String(process.pid));
  process.kill(Number(driver), "SIGKILL");
  setInterval(() => {}, 1000);
}
`;

test("a gate that outlives a killed driver is ended by `resume`, which says so", async () => {
  const p = project({ stories: [["ST-001", "extract-helper", {}]], commands: { test: "node scripts/hang.mjs" }, files: { "scripts/hang.mjs": HANG } });
  const env = { KATASTER_TEST_SCRATCH: p.scratch };
  const cut = await driverProcess(p, { mode: "run", exportPid: true }, { env });
  assert.ok(cut.killed, JSON.stringify(cut));
  const hung = Number(readFileSync(join(p.scratch, "hung"), "utf8"));
  assert.ok(alive(hung), "the gate goes on without its driver");
  assert.equal(readChildren(p.dir).length, 1);
  const resumed = await driverProcess(p, { mode: "resume" }, { env });
  assert.ok(resumed.out?.ok, JSON.stringify(resumed));
  assert.match(resumed.out.orphans, /ended 1 process group an earlier driver had left running/);
  assert.ok(await until(() => !alive(hung)), `pid ${hung} is still running`);
  assert.equal(stateOf(p).stories["ST-001"].phase, "done");
  assert.deepEqual(readChildren(p.dir), []);
});

const linux = process.platform === "linux";
const bootId = () => readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
const startTicks = (pid) => readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\)/s, "").trim().split(/\s+/)[19];

test("on Linux the start time is the boot and the ticks since it: no correction of the clock moves it", { skip: !linux && "no /proc" }, async () => {
  // The kernel takes the process name from the file: blanks and parentheses in it must not shift the fields.
  const odd = join(scratch(), "a) 1 (b c");
  copyFileSync("/bin/sleep", odd);
  chmodSync(odd, 0o755);
  const child = spawn(odd, ["30"], { stdio: "ignore" });
  try {
    assert.ok(await until(() => readFileSync(`/proc/${child.pid}/stat`, "utf8").includes("(a) 1 (b c)")));
    assert.equal(processStart(child.pid), `${bootId()} ${startTicks(child.pid)}`);
    assert.match(processStart(process.pid), /^[0-9a-f-]{36} \d+$/);
  } finally {
    child.kill("SIGKILL");
  }
  assert.equal(processStart(2 ** 30), null);
});

test("a recorded pid that has another start time now is a stranger: it is not touched, the record goes", async () => {
  const root = scratch();
  const stranger = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  try {
    const rebooted = linux ? [`00000000-0000-0000-0000-000000000000 ${startTicks(stranger.pid)}`] : [];
    for (const start of ["Mon Jan  1 00:00:00 2001", null, ...rebooted]) {
      records(root, [{ pid: stranger.pid, start }, { pid: 1, start: null }, { pid: 0, start: null }]);
      const taken = takeDriver(root, { now: () => new Date() });
      taken.release();
      assert.equal(taken.orphans, null);
      assert.ok(alive(stranger.pid));
      assert.equal(readFileSync(join(root, ".claude/state/orchestrator/children.json"), "utf8").trim(), "[]");
    }
  } finally {
    process.kill(-stranger.pid, "SIGKILL");
  }
});

test("runCommand, the Claude adapter and the OpenCode adapter each record what they start and take it out again", async () => {
  const root = scratch();
  const taken = takeDriver(root, { now: () => new Date() });
  try {
    const gate = runCommand("sleep", ["0.3"], { cwd: root, timeoutMs: 10_000, signal: new AbortController().signal });
    assert.equal(readChildren(root).length, 1);
    const [recorded] = readChildren(root);
    assert.equal(recorded.start, processStart(recorded.pid));
    await gate;
    assert.deepEqual(readChildren(root), []);

    const claude = createClaudeAdapter({ bin: claudeFixture, closeGraceMs: 300 });
    const state = join(root, "claude");
    await claude.open(root, { FAKE_CLAUDE_SCENARIO: JSON.stringify({ calls: [{ hang: true }] }), FAKE_CLAUDE_DIR: state });
    const abort = new AbortController();
    const running = claude.run({ step: "implement", story: "ST-001", cwd: root, agent: "story-builder", prompt: "build it", schema: { type: "object" }, model: null, session: null, env: {}, timeoutMs: 30_000, budgetUsd: null, signal: abort.signal });
    assert.ok(await until(() => readChildren(root).length === 1), "the claude call is recorded");
    abort.abort();
    await running;
    await claude.close();
    assert.deepEqual(readChildren(root), []);

    const fixture = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures", "orchestrator", "opencode-server.mjs");
    const opencode = createOpenCodeAdapter({ bin: process.execPath, args: [fixture], closeGraceMs: 300 });
    await opencode.open(root, { FAKE_OPENCODE_SCENARIO: "{}" });
    assert.equal(readChildren(root).length, 1);
    await opencode.close();
    assert.deepEqual(readChildren(root), []);
  } finally {
    taken.release();
  }
  // Outside a driver nothing is written down.
  const other = scratch();
  await runCommand("true", [], { cwd: other, timeoutMs: 10_000, signal: new AbortController().signal });
  assert.equal(existsSync(join(other, ".claude")), false);
});
