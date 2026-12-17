import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { copyOfProject, driverProcess, endState, stateOf, subjectsOf, uncut } from "./fixtures/orchestrator/killed.mjs";
import { git } from "../.claude/orchestrator/git.ts";
import { hook } from "./fixtures/orchestrator/remote.mjs";
import { BRANCH, sh } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13: a SIGKILL where no write of the store marks the place – inside the merge, or with a conflict standing
// --------------------------------------------------------------------------
/** A hook that kills the driver (its pid is in KATASTER_TEST_PID) once, when `when` holds. */
const kills = (p, name, when, before = "") =>
  hook(p, name, `[ -n "$KATASTER_TEST_PID" ] || exit 0\n[ -e "${p.scratch}/killed" ] && exit 0\n${when} || exit 0\ntouch "${p.scratch}/killed"\n${before}\nkill -9 "$KATASTER_TEST_PID"\nexit 1`);
const IN_INTEGRATION = 'case "$PWD" in */integration) true ;; *) false ;; esac';

/** The run of `p` with the driver's pid in the environment of everything it starts. */
const hookedRun = (p, mode = "run") => driverProcess(p, { mode, exportPid: true });

async function cutInsideTheMerge(install) {
  const { end } = await uncut();
  const p = copyOfProject();
  install(p);
  const cut = await hookedRun(p);
  assert.ok(cut.killed, JSON.stringify(cut));
  assert.equal(stateOf(p).stories["ST-001"].phase, "merging");
  assert.ok(subjectsOf(p).includes("Merge ST-001: extract helper"), "the merge had happened");
  const resumed = await driverProcess(p, { mode: "resume" });
  assert.ok(resumed.out?.ok, JSON.stringify(resumed));
  return { p, end };
}

// Side by side: each case has a project of its own and spends its time waiting for processes.
describe("a cut inside the merge", { concurrency: true }, () => {
  test("cut right after `git merge`: resume finds the merge, does the books once and does not merge again", async () => {
    const { p, end } = await cutInsideTheMerge((p) => kills(p, "post-merge", IN_INTEGRATION));
    assert.deepEqual(endState(p), end);
  });

  test("cut half way through the bookkeeping: what was written is stashed and written again, one `ST-001: done`", async () => {
    const { p, end } = await cutInsideTheMerge((p) => kills(p, "commit-msg", 'grep -q "^ST-001: done" "$1"'));
    assert.deepEqual(endState(p), end);
    assert.match(sh(join(p.worktrees, "integration"), "stash", "list"), /kataster 2026-12-15 resume: integration worktree/);
  });

  test("cut half way through the bookkeeping: the metrics of the story are there once", async () => {
    const { p } = await cutInsideTheMerge((p) => kills(p, "commit-msg", 'grep -q "^ST-001: done" "$1"'));
    const file = JSON.parse(sh(p.dir, "show", `${BRANCH}:docs/stories/metrics/ST-001.json`));
    assert.deepEqual(file.entries.map((e) => e.phase), ["implementierung", "review-code-reviewer", "fixes", "review-code-reviewer"]);
    assert.equal(new Set(file.entries.map((e) => e.key)).size, file.entries.length);
    assert.equal(new Set(file.steps.map((s) => `${s.run}|${s.n}`)).size, file.steps.length);
    assert.equal(file.steps.filter((s) => s.step === "merge").length, 1);
  });

  test("cut after the `ST-001: done` commit: resume applies only the event", async () => {
    const { p, end } = await cutInsideTheMerge((p) => kills(p, "post-commit", 'git log -1 --format=%s | grep -q "^ST-001: done"'));
    assert.deepEqual(endState(p), end);
  });

  test("cut after a merge whose tree differs from the branch: still integration-red after resume, nothing is booked", async () => {
    const { p } = await cutInsideTheMerge((p) => kills(p, "post-merge", IN_INTEGRATION, "rm -f \"$GIT_DIR/MERGE_HEAD\"\necho '// slipped in' >> src/order.ts\ngit add src/order.ts\ngit commit -q --amend --no-edit"));
    const state = stateOf(p);
    assert.equal(state.status, "stopped");
    assert.equal(state.stop.reason, "integration-red");
    assert.match(state.stop.detail, /differs from the branch/);
    assert.equal(state.stories["ST-001"].phase, "merging");
    assert.equal(subjectsOf(p).filter((s) => s === "ST-001: done").length, 0);
  });

  test("cut with the conflict standing while the story is still `merging`: resume aborts it, meets it again and the builder solves it", async () => {
    const p = copyOfProject();
    const cut = await driverProcess(p, { mode: "run", conflict: true, kill: { log: { type: "merge", outcome: "conflict" } } });
    assert.ok(cut.killed, JSON.stringify(cut));
    const worktree = join(p.worktrees, "st-001");
    assert.equal(stateOf(p).stories["ST-001"].phase, "merging");
    assert.ok(sh(worktree, "rev-parse", "-q", "--verify", "MERGE_HEAD"), "the merge stands");
    const resumed = await driverProcess(p, { mode: "resume", conflict: true });
    assert.ok(resumed.out?.ok, JSON.stringify(resumed));
    const state = stateOf(p);
    assert.equal(state.stories["ST-001"].phase, "done", JSON.stringify(state.stories["ST-001"]));
    assert.equal(subjectsOf(p).filter((s) => s === "ST-001: done").length, 1);
    assert.equal(sh(p.dir, "show", `${BRANCH}:src/shared.ts`), "export const shared = 'both';");
  });

  test("a rebase that stands in a story in `merging` is aborted before the story is merged", async () => {
    const p = copyOfProject();
    const cut = await driverProcess(p, { mode: "run", conflict: true, kill: { log: { type: "event", event: "reviewed", phase: "merging" } } });
    assert.ok(cut.killed, JSON.stringify(cut));
    const worktree = join(p.worktrees, "st-001");
    assert.equal(git(worktree, ["rebase", BRANCH]).ok, false, "the rebase stops on the conflict");
    assert.ok(existsSync(resolve(worktree, sh(worktree, "rev-parse", "--git-path", "rebase-merge"))));
    const resumed = await driverProcess(p, { mode: "resume", conflict: true });
    assert.ok(resumed.out?.ok, JSON.stringify(resumed));
    assert.equal(stateOf(p).stories["ST-001"].phase, "done", JSON.stringify(stateOf(p).stories["ST-001"]));
    assert.equal(sh(p.dir, "show", `${BRANCH}:src/shared.ts`), "export const shared = 'both';");
  });
});
