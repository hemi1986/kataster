/**
 * An integration branch and story worktrees made the way the orchestrator makes them, without a run: what the tests of the
 * gates and of the update step of the merge queue need. `stories` is how many stories the project has (ST-001, ST-002, …);
 * each `start()` takes the next one, because a worktree is named after its story.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { newStory } from "../../../.claude/orchestrator/machine.ts";
import { createIntegration, createStoryWorktree, markStarted, prepareWorktree } from "../../../.claude/orchestrator/worktree.ts";
import { NOW, project, sh } from "./project.mjs";

export function worktrees(count = 4, over = {}) {
  const ids = Array.from({ length: count }, (_, i) => `ST-${String(i + 1).padStart(3, "0")}`);
  const p = project({ stories: ids.map((id) => [id, `story-${id.toLowerCase()}`, {}]), ...over });
  const integration = createIntegration({ root: p.dir, config: p.config, profile: p.profile, now: NOW });
  assert.ok(integration.ok, integration.detail);
  const runInfo = { run: integration.run, integrationBranch: integration.branch, integrationWorktree: integration.worktree };
  const pool = [...ids];

  /** The next story, in its worktree, `ST-NNN: start` committed. */
  const start = (storyOver = {}) => {
    const id = pool.shift();
    assert.ok(id, "no story left in the fixture");
    const w = createStoryWorktree({ root: p.dir, run: runInfo, story: { id, branch: id.toLowerCase() } });
    assert.ok(w.ok, w.detail);
    assert.ok(prepareWorktree({ root: p.dir, worktree: w.worktree, config: p.config, profile: p.profile }).ok);
    assert.ok(markStarted(w.worktree, id).ok);
    const story = { ...newStory({ id, title: `story ${id}`, type: "chore", status: "ready", lane: "fast", aggregate: null, feature: null, touches: [], openDeps: [] }), branch: id.toLowerCase(), worktree: w.worktree, ...storyOver };
    return { id, worktree: w.worktree, story };
  };
  return { p, integration, runInfo, start };
}

/** Writes a file and commits it in `dir` (a worktree or the integration worktree). */
export function commitAt(dir, path, content, message) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
  sh(dir, "add", "--", path);
  sh(dir, "commit", "-q", "-m", message);
}
