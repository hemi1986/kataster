import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { implemented } from "./fixtures/orchestrator/fake-harness.mjs";
import { listRuns } from "../.claude/orchestrator/store.ts";
import { fakeOpencode, project } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13: Ctrl+C on `kataster staffellauf`, as a terminal sends it: to the whole process group, the `kataster` command included
// --------------------------------------------------------------------------
const cli = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "bin", "kataster.mjs");
const until = async (condition, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return condition();
};

/** `kataster staffellauf` in a process group of its own, on a fake OpenCode server with `scenario`. */
function start(scenario) {
  const p = project();
  const log = join(p.scratch, "opencode.jsonl");
  const env = { ...process.env, PATH: `${fakeOpencode(p.scratch)}${delimiter}${process.env.PATH}`, FAKE_OPENCODE_SCENARIO: JSON.stringify(scenario), FAKE_OPENCODE_LOG: log };
  delete env.CLAUDECODE;
  delete env.OPENCODE;
  const child = spawn(process.execPath, [cli, "run"], { cwd: p.dir, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const out = { stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8").on("data", (d) => (out.stdout += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (out.stderr += d));
  const ended = new Promise((done) => child.on("close", (code, signal) => done({ code, signal })));
  const ctrlC = () => process.kill(-child.pid, "SIGINT");
  /** The step is running: the server has been asked for an answer. */
  const prompted = async () => assert.ok(await until(() => existsSync(log) && /\/prompt"/.test(readFileSync(log, "utf8"))), `no prompt: ${out.stdout}${out.stderr}`);
  const state = () => listRuns(p.dir)[0];
  const driver = join(p.dir, ".claude/state/orchestrator/driver.json");
  return { p, child, out, ended, ctrlC, prompted, state, driver, log };
}

describe("Ctrl+C through the command line", { concurrency: true }, () => {
  test("once: the command waits, the step ends and its event is applied, the run stops and names `resume`", async () => {
    const r = start({ steps: [{ delayMs: 1500, messages: [{ text: JSON.stringify(implemented()) }] }] });
    await r.prompted();
    r.ctrlC();
    assert.deepEqual(await r.ended, { code: 3, signal: null }, `${r.out.stdout}${r.out.stderr}`);
    assert.match(r.out.stderr, /interrupted – finishing the step in hand/);
    assert.match(r.out.stdout, /Go on with `kataster staffellauf resume \d{4}-\d\d-\d\d`\./);
    const state = r.state();
    assert.deepEqual([state.status, state.stop.reason, state.stories["ST-001"].phase], ["stopped", "interrupted", "verifying"]);
    assert.equal(existsSync(r.driver), false);
  });

  test("twice: the step is stopped, the state is written and the run ends normally", async () => {
    const r = start({ steps: [{ hang: true }] });
    await r.prompted();
    r.ctrlC();
    assert.ok(await until(() => /finishing the step in hand/.test(r.out.stderr)));
    r.ctrlC();
    assert.deepEqual(await r.ended, { code: 3, signal: null }, `${r.out.stdout}${r.out.stderr}`);
    const state = r.state();
    assert.deepEqual([state.status, state.stop.reason, state.stories["ST-001"].phase], ["stopped", "interrupted", "implementing"]);
    assert.equal(existsSync(r.driver), false);
  });

  test("a third time quits at once", async () => {
    const r = start({ ignoreTerm: true, steps: [{ hang: true }] });
    await r.prompted();
    r.ctrlC();
    assert.ok(await until(() => /finishing the step in hand/.test(r.out.stderr)));
    r.ctrlC();
    assert.ok(await until(() => /stopping the step in hand/.test(r.out.stderr)));
    r.ctrlC();
    assert.deepEqual(await r.ended, { code: 130, signal: null }, `${r.out.stdout}${r.out.stderr}`);
    // Every fake server logs `{ pid, grandchild }` when it starts; the first line is the preflight's and is gone long
    // before, so look at all of them – the one of the step must be gone too.
    const started = readFileSync(r.log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.grandchild);
    const pids = started.flatMap((e) => [e.pid, e.grandchild]);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const gone = await until(() => pids.every((pid) => !alive(pid)), 5_000);
    if (!gone) for (const e of started) { try { process.kill(-e.pid, "SIGKILL"); } catch { /* gone */ } }
    assert.ok(started.length >= 2, `expected a server for the preflight and one for the step: ${JSON.stringify(started)}`);
    assert.ok(gone, `still running after the third Ctrl+C: ${pids.filter(alive).join(", ")}`);
  });
});
