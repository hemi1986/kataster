/**
 * The driver as a process of its own, for the tests of `resume` and `retry`: it can kill itself with SIGKILL after a
 * write of the store, so nothing of it runs afterwards – no `finally`, no release of the claim.
 *
 *   node killed-driver.mjs '<job as JSON>'
 *   job: { dir, config, mode: "run" | "resume" | "retry", story?, kill?, conflict?, exportPid?, budgetUsd? }
 *     kill       { after: n }          after the n-th write of the store
 *                { log: {…} }          after the first log entry that has these fields
 *     conflict   the integration branch changes `src/shared.ts` while the story is under way
 *     exportPid  KATASTER_TEST_PID names this process, for hooks and scripts that kill it
 *
 * On a normal end it prints one JSON line: { ok, detail, status, stop, writes, warnings, orphans }.
 *
 * The harness answers from the state of the worktree, not from a list: after a cut, steps run again.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { drive, readProfile, startRun } from "../../../.claude/orchestrator/driver.ts";
import { resumeRun, retryStory } from "../../../.claude/orchestrator/resume.ts";
import { listRuns, openStore, takeDriver } from "../../../.claude/orchestrator/store.ts";
import { git } from "../../../.claude/orchestrator/git.ts";
import { commit, finding, implemented, ok, reviewed } from "./fake-harness.mjs";

const HELPER = "src/helper.ts";
const SHARED = "src/shared.ts";
const STORY = "docs/stories/ST-001-extract-helper.md";

/** A builder that does what is missing, and a reviewer that wants one thing changed until it is. */
export function worktreeHarness({ conflict = false } = {}) {
  const content = (cwd, path) => (existsSync(join(cwd, path)) ? readFileSync(join(cwd, path), "utf8") : "");
  return {
    name: "opencode",
    async preflight() { return []; },
    async open() {},
    async close() {},
    async run(request) {
      const { cwd, agent, prompt } = request;
      const asked = /\bCR-1\b/.test(prompt);
      const integration = join(dirname(cwd), "integration");
      if (conflict && agent !== "story-builder" && !content(integration, SHARED).includes("integration")) {
        commit(integration, SHARED, "export const shared = 'integration';\n", "integration moves on");
      }
      if (agent !== "story-builder") {
        if (content(cwd, HELPER).includes("=> 2")) return ok(reviewed({ summary: "Good now.", previous: asked ? [{ id: "CR-1", state: "fixed" }] : [] }), { session: "ses_r" });
        return ok(reviewed({ verdict: "fix", summary: "One thing.", findings: [finding({ severity: "blocker", mergeBlocker: "security" })] }), { session: "ses_r" });
      }
      if (conflict) {
        if (git(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) {
          writeFileSync(join(cwd, SHARED), "export const shared = 'both';\n");
          git(cwd, ["add", "--", SHARED]);
          git(cwd, ["commit", "-q", "--no-edit"]);
        } else if (!existsSync(join(cwd, HELPER))) commit(cwd, SHARED, "export const shared = 'story';\n", "ST-001: share it");
      }
      if (!existsSync(join(cwd, HELPER))) commit(cwd, HELPER, "export const helper = () => 1;\n", "ST-001: extract the helper");
      if (content(cwd, STORY).includes("- [ ]")) commit(cwd, STORY, content(cwd, STORY).replaceAll("- [ ]", "- [x]"), "ST-001: tick the criteria");
      if (asked && !content(cwd, HELPER).includes("=> 2")) commit(cwd, HELPER, "export const helper = () => 2;\n", "ST-001: fix CR-1");
      return ok(implemented({
        criteria: [
          { criterion: "The helper is extracted", kind: "file", ref: HELPER },
          { criterion: "The notes are updated", kind: "note", ref: "the story has no notes to update" },
        ],
        resolved: asked ? [{ id: "CR-1", action: "fixed", note: "" }] : [],
      }), { session: "ses_b" });
    },
  };
}

async function main(job) {
  const { dir, config, kill } = job;
  if (job.exportPid) process.env.KATASTER_TEST_PID = String(process.pid);
  const profile = readProfile(dir);
  let t = new Date(2026, 11, 15, job.mode === "run" ? 10 : 11, 0, 0).getTime();
  const now = () => new Date((t += 1000));
  const { orphans } = takeDriver(dir, { now });

  let writes = 0;
  const die = () => process.kill(process.pid, "SIGKILL");
  const counted = (store) => {
    const out = { ...store };
    for (const name of ["create", "update", "updateQuestions", "writeStep", "writeText", "log"]) {
      out[name] = (...args) => {
        const result = store[name](...args);
        writes += 1;
        if (kill?.after === writes) die();
        if (name === "log" && kill?.log && Object.entries(kill.log).every(([k, v]) => args[0][k] === v)) die();
        return result;
      };
    }
    return out;
  };

  let state, store, warnings = [];
  if (job.mode === "run") {
    const started = startRun({ root: dir, config, profile, now: new Date(2026, 11, 15, 10, 0, 0), only: null });
    if (!started.ok) return { ok: false, detail: started.detail };
    state = started.state;
    store = counted(openStore(dir, state.run));
    store.create(state);
  } else {
    const run = listRuns(dir)[0];
    const options = { root: dir, config, profile, now, run, budgetUsd: job.budgetUsd };
    const prepared = job.mode === "retry" ? retryStory({ ...options, story: job.story }) : resumeRun(options);
    if (!prepared.ok) return { ok: false, detail: prepared.detail };
    ({ state, warnings } = prepared);
    store = counted(prepared.store);
  }
  const result = await drive(state, { adapter: worktreeHarness(job), store, config, root: dir, now, signal: new AbortController().signal });
  return { ok: true, status: result.status, stop: result.stop, writes, warnings, orphans };
}

if (process.argv[1]?.endsWith("killed-driver.mjs")) {
  const out = await main(JSON.parse(process.argv[2]));
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
