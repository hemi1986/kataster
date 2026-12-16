import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runGates } from "../.claude/orchestrator/gates.ts";
import { sh } from "./fixtures/orchestrator/project.mjs";
import { commitAt, worktrees } from "./fixtures/orchestrator/worktrees.mjs";

// --------------------------------------------------------------------------
// T11b: gate 5 reuses only the orchestrator's own last run (`ownVerify`), never the state file a builder left in the worktree
// --------------------------------------------------------------------------
const STUB = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--json") + 1];
appendFileSync(process.env.STUB_ARGS, process.argv.slice(2).join(" ") + "\\n");
const state = ".claude/state/last-verify.json";
// What the worktree's state file holds when verify.ts starts.
appendFileSync(process.env.STUB_SEEN, (existsSync(state) ? readFileSync(state, "utf8") : "none") + "\\n");
if (process.env.STUB_NOSTATE !== "1") {
  mkdirSync(".claude/state", { recursive: true });
  writeFileSync(state, JSON.stringify({ from: "verify.ts" }));
}
writeFileSync(out, JSON.stringify({ at: "now", commit: "x", ok: true, steps: [{ name: "test", ok: true }] }));
`;
const VERIFY = ".claude/skills/implement/scripts/verify.ts";
const evidence = [
  { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
  { criterion: "The notes are updated", kind: "file", ref: "notes.md" },
];

const { p, integration, start } = worktrees(5);
commitAt(integration.worktree, VERIFY, STUB, "stub verify");
let n = 0;

/** A chore whose work is done and committed – every gate before the verify is green. */
function finished() {
  const w = start();
  const story = readdirSync(w);
  writeFileSync(join(w.worktree, story), readFileSync(join(w.worktree, story), "utf8").replaceAll("- [ ]", "- [x]"));
  mkdirSync(join(w.worktree, "src"), { recursive: true });
  writeFileSync(join(w.worktree, "src/helper.ts"), "export const helper = 1;\n");
  writeFileSync(join(w.worktree, "notes.md"), "notes\n");
  sh(w.worktree, "add", "-A");
  sh(w.worktree, "commit", "-q", "-m", `${w.id}: work`);
  return w;
}
const readdirSync = (w) => sh(w.worktree, "ls-files", "docs/stories").split("\n").find((f) => f.includes(`${w.id}-`));

/** Runs the gates; the stub's records are `args.txt` (one line per run) and `seen.txt` (the state file it found). */
async function gates(w, over = {}, extraEnv = {}) {
  const args = join(p.scratch, `args-${w.id}.txt`);
  const seen = join(p.scratch, `seen-${w.id}.txt`);
  const report = await runGates({
    story: w.story,
    worktree: w.worktree,
    base: integration.branch,
    criteria: evidence,
    env: { KATASTER_ORCHESTRATED: "1", STUB_ARGS: args, STUB_SEEN: seen, ...extraEnv },
    timeoutMs: 60_000,
    logFile: join(p.scratch, "logs", `g-${(n += 1)}.log`),
    signal: new AbortController().signal,
    reuse: false,
    ownVerify: join(p.scratch, "own", `${w.id}.json`),
    ...over,
  });
  const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
  return { report, args: lines(args), seen: lines(seen) };
}
const state = (w) => join(w.worktree, ".claude", "state", "last-verify.json");
const put = (file, content) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

test("reuse: false – verify.ts runs without --reuse, even when the worktree holds a green state of HEAD", async () => {
  const w = finished();
  const head = sh(w.worktree, "rev-parse", "--short", "HEAD");
  put(state(w), JSON.stringify({ ok: true, dirty: false, commit: head, steps: [{ name: "test", ok: true }], from: "builder" }));
  const { report, args, seen } = await gates(w, { reuse: false });
  assert.equal(report.ok, true, JSON.stringify(report.results));
  assert.match(args[0], /^--json \S+$/);
  assert.match(seen[0], /"from":"builder"/, "the builder's file is left alone, not read");
});

test("reuse: true with an own run – a forged state in the worktree is overwritten and --reuse is passed", async () => {
  const w = finished();
  const own = join(p.scratch, "own", `${w.id}.json`);
  put(own, JSON.stringify({ from: "orchestrator" }));
  put(state(w), JSON.stringify({ from: "forged" }));
  const { report, args, seen } = await gates(w, { reuse: true });
  assert.equal(report.ok, true, JSON.stringify(report.results));
  assert.match(args[0], /^--reuse --json \S+$/);
  assert.deepEqual(seen, [JSON.stringify({ from: "orchestrator" })], "verify.ts saw the orchestrator's copy");
});

test("reuse: true without an own run – no --reuse", async () => {
  const w = finished();
  put(state(w), JSON.stringify({ from: "builder" }));
  const { report, args, seen } = await gates(w, { reuse: true });
  assert.equal(report.ok, true, JSON.stringify(report.results));
  assert.match(args[0], /^--json \S+$/);
  assert.match(seen[0], /"from":"builder"/);
});

test("after the run the worktree's state is kept as the own run; no state left means the own run is removed", async () => {
  const w = finished();
  const own = join(p.scratch, "own", `${w.id}.json`);
  assert.equal((await gates(w)).report.ok, true);
  assert.equal(readFileSync(own, "utf8"), JSON.stringify({ from: "verify.ts" }), "the copy is what verify.ts wrote");

  rmSync(state(w), { force: true });
  const gone = await gates(w, {}, { STUB_NOSTATE: "1" });
  assert.equal(gone.report.ok, true);
  assert.equal(existsSync(own), false, "a stale own run does not outlive a run that wrote none");
});

test("a copy that fails makes the verify gate red, it does not throw", async () => {
  const w = finished();
  const blocked = join(p.scratch, "not-a-directory");
  writeFileSync(blocked, "a file");
  const { report } = await gates(w, { ownVerify: join(blocked, "own.json") });
  assert.equal(report.ok, false);
  const verify = report.results.find((r) => r.name === "verify");
  assert.equal(verify.summary, "the verify state could not be kept");
  assert.ok(verify.excerpt);
});

