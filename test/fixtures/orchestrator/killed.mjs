/**
 * What the tests of `resume` after a SIGKILL share: a template project that is copied per case, the driver as a child
 * process (`killed-driver.mjs`) and the end state of a run, to compare with one that was not cut off.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRANCH, project, RUN, sh } from "./project.mjs";

const driver = resolve(fileURLToPath(new URL(".", import.meta.url)), "killed-driver.mjs");

let template = null;
/** A project with one story of the light lane (one reviewer). Making one costs a second, copying it does not. */
export function copyOfProject() {
  template ??= project({ stories: [["ST-001", "extract-helper", { risk: "medium" }]] });
  const scratch = mkdtempSync(join(tmpdir(), "kataster-killed-"));
  cpSync(join(template.scratch, "shop"), join(scratch, "shop"), { recursive: true });
  return { ...template, scratch, dir: join(scratch, "shop"), worktrees: join(scratch, ".shop-worktrees", RUN) };
}

/** Runs the driver as a child. `killed` says it died of its own SIGKILL; else `out` is what it printed. */
export function driverProcess(p, job, { env = {} } = {}) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [driver, JSON.stringify({ dir: p.dir, config: p.config, ...job })], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", failed);
    child.on("close", (code, signal) => {
      if (signal === "SIGKILL") return done({ killed: true, stderr });
      if (code !== 0) return failed(new Error(`the driver ended with ${code ?? signal}: ${stdout}${stderr}`));
      done({ killed: false, out: JSON.parse(stdout.trim().split("\n").at(-1)), stderr });
    });
  });
}

export const stateOf = (p) => JSON.parse(readFileSync(join(p.dir, ".claude/state/orchestrator", RUN, "run.json"), "utf8"));

export const subjectsOf = (p) => sh(p.dir, "log", "--topo-order", "--format=%s", BRANCH).split("\n");

/** What a run left behind, in the parts that must not depend on where it was cut. */
export function endState(p) {
  const state = stateOf(p);
  const subjects = subjectsOf(p);
  return {
    status: state.status,
    stop: state.stop?.reason,
    stories: Object.values(state.stories).map((s) => ({ id: s.id, phase: s.phase, fixRounds: s.fixRounds, mergedIn: s.mergedIn !== false, blockedInARow: state.consecutiveBlocked })),
    subjects,
    merges: sh(p.dir, "rev-list", "--merges", "--count", `${state.baseCommit}..${BRANCH}`),
    done: subjects.filter((s) => s === "ST-001: done").length,
    storyWorktree: existsSync(join(p.worktrees, "st-001")),
    dirty: sh(join(p.worktrees, "integration"), "status", "--porcelain"),
  };
}

let reference = null;
/** The run that is not cut off: its end state and how often it writes the store. */
export function uncut() {
  reference ??= (async () => {
    const p = copyOfProject();
    const run = await driverProcess(p, { mode: "run" });
    assert.ok(run.out?.ok, JSON.stringify(run));
    const end = endState(p);
    assert.equal(end.stories[0].phase, "done", JSON.stringify(stateOf(p)));
    assert.equal(end.stories[0].fixRounds, 1);
    assert.equal(end.merges, "1");
    assert.equal(end.done, 1);
    return { end, writes: run.out.writes };
  })();
  return reference;
}

/** Cuts the run at `kill`, resumes it and compares with the run that was not cut off. */
export async function cutAndResume(kill, { check } = {}) {
  const { end } = await uncut();
  const p = copyOfProject();
  const cut = await driverProcess(p, { mode: "run", kill });
  assert.ok(cut.killed, `not killed at ${JSON.stringify(kill)}: ${JSON.stringify(cut)}`);
  const before = stateOf(p);
  await check?.(p, before);
  if (before.status !== "finished") {
    const resumed = await driverProcess(p, { mode: "resume" });
    assert.ok(resumed.out?.ok, `resume after ${JSON.stringify(kill)}: ${JSON.stringify(resumed)}`);
  }
  assert.deepEqual(endState(p), end, `after a cut at ${JSON.stringify(kill)}`);
  return p;
}

/**
 * A part of the walk over every write of a run: cut there, resume, same end state. The parts are files of their own
 * (Node runs the tests of one file one after the other); together they walk every n.
 */
export async function walk(part, of) {
  const { writes } = await uncut();
  assert.ok(writes > 30, `a run with a fix round writes more than ${writes} times`);
  const cuts = [];
  for (let n = part; n <= writes; n += of) cuts.push(n);
  const failures = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let n = cuts.shift(); n !== undefined; n = cuts.shift()) await cutAndResume({ after: n }).catch((e) => failures.push(`n=${n}: ${e.message}`));
  }));
  assert.deepEqual(failures, []);
}
