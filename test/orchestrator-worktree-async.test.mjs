import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareWorktree, prepareWorktreeAsync } from "../.claude/orchestrator/worktree.ts";
import { worktrees } from "./fixtures/orchestrator/worktrees.mjs";
import { buildsStory, gatedHarness, parallelProject } from "./fixtures/orchestrator/parallel.mjs";
import { launch } from "./fixtures/orchestrator/project.mjs";

// --------------------------------------------------------------------------
// T16: the setup of a story is an asynchronous child process – it says what the blocking one says, and it holds nobody up
// --------------------------------------------------------------------------
const cfg = (p, worktree = {}, limits = {}) => ({ ...p.config, worktree: { ...p.config.worktree, ...worktree }, limits: { ...p.config.limits, ...limits } });

test("prepareWorktreeAsync says the same as prepareWorktree: the output of a failing command, a timeout, an untracked file, a missing copy", async () => {
  const { p, start } = worktrees(1);
  const w = start();
  const both = async (config) => [
    prepareWorktree({ root: p.dir, worktree: w.worktree, config, profile: p.profile }),
    await prepareWorktreeAsync({ root: p.dir, worktree: w.worktree, config, profile: p.profile }),
  ];
  const [bad, badAsync] = await both(cfg(p, { setup: ["node -e \"console.error('boom'); process.exit(3)\"", "node -e \"process.exit(0)\""] }));
  assert.deepEqual(badAsync, bad);
  assert.match(bad.detail, /failed \(exit 3\): .*boom/s);

  const [slow, slowAsync] = await both(cfg(p, { setup: ["node -e \"console.log('begun'); setTimeout(() => {}, 20000)\""] }, { gateTimeoutMinutes: 0.02 }));
  assert.equal(slow.ok, false);
  assert.equal(slowAsync.ok, false);
  assert.match(slow.detail, /failed \(spawnSync \/bin\/sh ETIMEDOUT\)/);
  assert.match(slowAsync.detail, /failed \(spawnSync \/bin\/sh ETIMEDOUT\): begun/);

  const [left, leftAsync] = await both(cfg(p, { setup: ["node -e \"require('fs').writeFileSync('.probe', 'x')\""] }));
  assert.equal(left.ok, false);
  assert.deepEqual(leftAsync, left);
  assert.match(left.detail, /not clean after setup: \.probe/);

  const missing = await prepareWorktreeAsync({ root: p.dir, worktree: w.worktree, config: cfg(p, { copy: ["nope.txt"] }), profile: p.profile });
  assert.match(missing.detail, /worktree\.copy: 'nope\.txt' does not exist/);
  rmSync(join(w.worktree, ".probe"));
  assert.deepEqual(await prepareWorktreeAsync({ root: p.dir, worktree: w.worktree, config: cfg(p, { setup: [] }), profile: p.profile }), { ok: true });
});

test("two stories are set up at the same time: each setup waits for the other to have begun, which a blocking setup could never see", async () => {
  const shared = mkdtempSync(join(tmpdir(), "kataster-handshake-"));
  mkdirSync(shared, { recursive: true });
  // Only a story's worktree takes part (`st-…`): the integration worktree runs the setup too, and would wait for nobody.
  const handshake = `import { readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
if (basename(process.cwd()).startsWith("st-")) {
  writeFileSync(join(${JSON.stringify(shared)}, basename(process.cwd())), "");
  const give = Date.now() + 20000;
  while (readdirSync(${JSON.stringify(shared)}).length < 2) {
    if (Date.now() > give) { console.error("the other setup never began"); process.exit(1); }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
`;
  const p = parallelProject([["ST-001", "one", {}], ["ST-002", "two", {}]], { files: { "scripts/handshake.mjs": handshake }, setup: ["node scripts/handshake.mjs"] });
  const r = await launch(p, null, { adapter: gatedHarness(buildsStory(p.slugs)), overrides: { parallel: 2 } });
  assert.deepEqual(Object.values(r.state.stories).map((s) => s.phase), ["done", "done"], r.lines.join("\n"));
});
