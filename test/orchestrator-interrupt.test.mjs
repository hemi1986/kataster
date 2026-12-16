import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { failure } from "./fixtures/orchestrator/fake-harness.mjs";
import { worktreeHarness } from "./fixtures/orchestrator/killed-driver.mjs";
import { builds, launch, project, subjects } from "./fixtures/orchestrator/project.mjs";
import { hook } from "./fixtures/orchestrator/remote.mjs";
import { again } from "./fixtures/orchestrator/resume.mjs";

// --------------------------------------------------------------------------
// T13: Ctrl+C once (`drain`). The terminal sends it to the whole process group, so what runs in `spawnSync` dies with it
// and its handler in the driver runs only later. Here a script or a git hook sends the SIGINT to this process and fails,
// which is the same order of events.
// --------------------------------------------------------------------------
const one = (opts = {}) => project({ stories: [["ST-001", "extract-helper", {}]], ...opts });
const interrupted = (r) => [r.result.status, r.result.stop?.reason];

/** A drain signal that this process's SIGINT sets, as `main.ts` wires it. */
function ctrlC(t) {
  const drain = new AbortController();
  const handler = () => drain.abort();
  process.on("SIGINT", handler);
  process.env.KATASTER_TEST_PID = String(process.pid);
  t.after(() => {
    process.off("SIGINT", handler);
    delete process.env.KATASTER_TEST_PID;
  });
  return drain.signal;
}

/** The shell lines that press Ctrl+C once while `when` holds. */
const pressed = (p, when) => `[ -e "${p.scratch}/pressed" ] && exit 0\n${when} || exit 0\ntouch "${p.scratch}/pressed"\nkill -INT "$KATASTER_TEST_PID"`;

test("Ctrl+C during a step: the step ends, its event is applied, nothing new starts", async (t) => {
  const p = one();
  ctrlC(t);
  const drain = new AbortController();
  const r = await launch(p, [(request) => {
    drain.abort();
    return builds()(request);
  }], { drain: drain.signal });
  assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
  assert.equal(r.state.stories["ST-001"].phase, "verifying");
  assert.deepEqual(r.state.stories["ST-001"].steps.map((s) => s.step), ["implement"]);
  assert.equal(r.adapter.calls.length, 1);
});

test("Ctrl+C during a setup: the story stays `planned`, it is not blocked", async (t) => {
  const p = one();
  const drain = ctrlC(t);
  const script = join(p.scratch, "setup.sh");
  writeFileSync(script, `#!/bin/sh\ncase "$PWD" in */st-001) ;; *) exit 0 ;; esac\n${pressed(p, "true")}\nexit 130\n`);
  chmodSync(script, 0o755);
  p.config.worktree.setup = [script];
  const r = await launch(p, [], { drain });
  assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
  assert.equal(r.state.stories["ST-001"].phase, "planned");
  assert.equal(r.state.consecutiveBlocked, 0);
  const next = await again(p, r, { adapter: worktreeHarness() });
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.state.stories["ST-001"]));
});

test("Ctrl+C that breaks the merge: no event, the story stays `merging` and resume merges it", async (t) => {
  const p = one();
  const drain = ctrlC(t);
  hook(p, "commit-msg", `${pressed(p, 'grep -q "^Merge ST-001" "$1"')}\nexit 1`);
  const r = await launch(p, [builds()], { drain });
  assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
  assert.equal(r.state.stories["ST-001"].phase, "merging");
  assert.equal(r.state.stories["ST-001"].blocked, null);
  const next = await again(p, r);
  assert.equal(next.state.stories["ST-001"].phase, "done", JSON.stringify(next.result));
});

test("Ctrl+C while the merge turns out red: no event now – resume compares again and it is integration-red then", async (t) => {
  const p = one();
  const drain = ctrlC(t);
  hook(p, "post-merge", `case "$PWD" in */integration) ;; *) exit 0 ;; esac\nrm -f "$GIT_DIR/MERGE_HEAD"\necho '// slipped in' >> src/order.ts\ngit add src/order.ts\ngit commit -q --amend --no-edit\nkill -INT "$KATASTER_TEST_PID"`);
  const r = await launch(p, [builds()], { drain });
  assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
  assert.equal(r.state.stories["ST-001"].phase, "merging");
  const next = await again(p, r);
  assert.deepEqual(interrupted(next), ["stopped", "integration-red"]);
  assert.equal(subjects(p.dir, next.state.integrationBranch).includes("ST-001: done"), false);
});

for (const [kind, what] of [["rate-limit", "a rate limit"], ["unavailable", "a provider that is down"]]) {
  test(`Ctrl+C ends the wait for ${what} at once`, { timeout: 30_000 }, async () => {
    const p = one();
    const drain = new AbortController();
    const r = await launch(p, [() => {
      setTimeout(() => drain.abort(), 200);
      return failure(kind, "try later", { retryAfterMs: 30 * 60_000, session: "ses_b" });
    }], { drain: drain.signal });
    assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
    assert.equal(r.state.stories["ST-001"].phase, "implementing");
    assert.equal(r.adapter.calls.length, 1);
  });

  test(`Ctrl+C before ${what} is reported: there is no wait at all`, async () => {
    const p = one();
    const drain = new AbortController();
    const slept = [];
    const r = await launch(p, [() => {
      drain.abort();
      return failure(kind, "try later", { session: "ses_b" });
    }], { drain: drain.signal, sleep: async (ms) => { slept.push(ms); } });
    assert.deepEqual(interrupted(r), ["stopped", "interrupted"]);
    assert.deepEqual([slept, r.adapter.calls.length], [[], 1]);
    assert.equal(r.state.stories["ST-001"].phase, "implementing");
  });
}
