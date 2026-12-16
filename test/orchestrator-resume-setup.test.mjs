import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { copyOfProject, driverProcess, stateOf, subjectsOf } from "./fixtures/orchestrator/killed.mjs";
import { hook } from "./fixtures/orchestrator/remote.mjs";
import { project, sh, write } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T13: a SIGKILL during a story's setup, and right after a story was blocked
// --------------------------------------------------------------------------
/** A hook that kills the driver (its pid is in KATASTER_TEST_PID) once, when `when` holds. */
const kills = (p, name, when) =>
  hook(p, name, `[ -n "$KATASTER_TEST_PID" ] || exit 0\n[ -e "${p.scratch}/killed" ] && exit 0\n${when} || exit 0\ntouch "${p.scratch}/killed"\nkill -9 "$KATASTER_TEST_PID"\nexit 1`);

/** The run of `p` with the driver's pid in the environment of everything it starts. */
const hookedRun = (p, mode = "run") => driverProcess(p, { mode, exportPid: true });

/** A setup command that, in the story's worktree, leaves a file and kills the driver – `times` times. */
function cutOffSetup(p, times) {
  const script = join(p.scratch, "setup.sh");
  writeFileSync(script, `#!/bin/sh\ncase "$PWD" in */st-001) ;; *) exit 0 ;; esac\n[ "$(cat "${p.scratch}/cuts" 2>/dev/null | wc -l)" -lt ${times} ] || exit 0\necho cut >> "${p.scratch}/cuts"\necho half > half-installed.txt\nkill -9 "$KATASTER_TEST_PID"\n`);
  chmodSync(script, 0o755);
  p.config = { ...p.config, worktree: { ...p.config.worktree, setup: [script] } };
}

// Side by side: each case has a project of its own and spends its time waiting for processes.
describe("a cut during setup or after a block", { concurrency: true }, () => {
  test("a setup that is cut off leaves a worktree and a branch the state does not know: both go, twice in a row", async () => {
    const p = copyOfProject();
    cutOffSetup(p, 2);
    for (const mode of ["run", "resume"]) {
      const cut = await hookedRun(p, mode);
      assert.ok(cut.killed, `${mode}: ${JSON.stringify(cut)}`);
      assert.equal(stateOf(p).stories["ST-001"].phase, "planned");
      assert.ok(existsSync(join(p.worktrees, "st-001", "half-installed.txt")));
    }
    const resumed = await hookedRun(p, "resume");
    assert.ok(resumed.out?.ok, JSON.stringify(resumed));
    assert.equal(stateOf(p).stories["ST-001"].phase, "done");
    assert.equal(subjectsOf(p).filter((s) => s === "ST-001: start").length, 1);
    assert.equal(sh(p.dir, "branch", "--list", "kataster/*"), "", "no leftover branch was kept under another name");
  });

  test("a setup cut off after the `start` commit is a leftover as well; a commit of its own in it refuses resume", async () => {
    const p = copyOfProject();
    kills(p, "post-commit", 'git log -1 --format=%s | grep -q "^ST-001: start"');
    assert.ok((await hookedRun(p)).killed);
    const worktree = join(p.worktrees, "st-001");
    write(worktree, "mine.txt", "mine\n");
    sh(worktree, "add", "mine.txt");
    sh(worktree, "commit", "-q", "-m", "work of a person");
    const refused = await driverProcess(p, { mode: "resume" });
    assert.equal(refused.out.ok, false);
    assert.match(refused.out.detail, /ST-001 was not started yet, but .*st-001.* holds commits of its own: work of a person/);
    assert.ok(existsSync(join(worktree, "mine.txt")));
    assert.equal(stateOf(p).status, "running", "nothing is changed");

    sh(worktree, "reset", "-q", "--hard", "HEAD~1");
    const resumed = await driverProcess(p, { mode: "resume" });
    assert.ok(resumed.out?.ok, JSON.stringify(resumed));
    assert.equal(stateOf(p).stories["ST-001"].phase, "done");
  });

  test("cut right after a story was blocked: the block already counts for `max-failures`", async () => {
    const p = project({ stories: [["ST-001", "extract-helper", {}]] });
    const script = join(p.scratch, "setup.sh");
    writeFileSync(script, '#!/bin/sh\ncase "$PWD" in */st-001) exit 1 ;; esac\n');
    chmodSync(script, 0o755);
    p.config.worktree.setup = [script];
    const cut = await driverProcess(p, { mode: "run", kill: { log: { type: "event", event: "setup-failed" } } });
    assert.ok(cut.killed, JSON.stringify(cut));
    const state = stateOf(p);
    assert.equal(state.stories["ST-001"].phase, "blocked");
    assert.equal(state.consecutiveBlocked, 1);
  });
});
