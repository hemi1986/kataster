/** What the tests of `resume` and `retry` in one process share: what `main.ts` does, with a fake harness. */
import { drive, readProfile } from "../../../.claude/orchestrator/driver.ts";
import { resumeRun, retryStory } from "../../../.claude/orchestrator/resume.ts";
import { createFakeHarness } from "./fake-harness.mjs";
import { NOW } from "./project.mjs";

/**
 * `resume` (or `retry` with `story`) on the run of `r`. `script` is what the harness says when the run goes on, or
 * `adapter` in its place. `prepared.ok` false: it was refused and nothing was driven.
 */
export async function again(p, r, { script = [], adapter = createFakeHarness(script), story, budgetUsd, onSay, hours = 1 } = {}) {
  let t = NOW.getTime() + hours * 3_600_000;
  const now = () => new Date((t += 1000));
  const profile = readProfile(p.dir);
  const options = { root: p.dir, config: p.config, profile, now, run: r.store.read(), budgetUsd };
  const prepared = story ? retryStory({ ...options, story }) : resumeRun(options);
  if (!prepared.ok) return { prepared, adapter, store: r.store, state: r.store.read(), lines: [] };
  const lines = [];
  const result = await drive(prepared.state, {
    adapter, store: prepared.store, config: p.config, root: p.dir, now, signal: new AbortController().signal,
    say: (l) => {
      lines.push(l);
      onSay?.(l);
    },
  });
  return { prepared, result, adapter, store: prepared.store, state: prepared.store.read(), lines };
}
