import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { filesWithMarkers, runGates, runVerify } from "../.claude/orchestrator/gates.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { sh, write } from "./fixtures/orchestrator/project.mjs";
import { commitAt, worktrees } from "./fixtures/orchestrator/worktrees.mjs";

// --------------------------------------------------------------------------
// T11: the gates in the middle of a merge, and conflict markers that were committed
// --------------------------------------------------------------------------
const { p, integration, start } = worktrees();
let n = 0;

const gates = (w, over = {}) =>
  runGates({
    story: w.story,
    worktree: w.worktree,
    base: integration.branch,
    criteria: [],
    env: { KATASTER_ORCHESTRATED: "1" },
    timeoutMs: 60_000,
    logFile: join(p.scratch, "logs", `g-${(n += 1)}.log`),
    signal: new AbortController().signal,
    reuse: false,
    ownVerify: join(p.scratch, "own", `${w.id}.json`),
    ...over,
  });
const names = (r) => r.results.map((g) => `${g.name}:${g.ok ? "ok" : "red"}`);

/** Both sides change `src/shared.ts` – the story branch, then the integration branch – and the merge is started in the worktree. */
function conflicting(w, tag) {
  commitAt(w.worktree, "src/shared.ts", `export const shared = '${tag}-story';\n`, `${w.id}: change shared`);
  commitAt(integration.worktree, "src/shared.ts", `export const shared = '${tag}-integration';\n`, `integration changes shared ${tag}`);
  const merged = git(w.worktree, ["merge", "--no-commit", "--no-ff", integration.branch]);
  assert.equal(merged.ok, false, "the merge conflicts");
}

test("a merge that is not finished: red with the one result `committed`, nothing else runs, the open files are named", async () => {
  const w = start();
  conflicting(w, "open");
  const before = sh(w.worktree, "rev-parse", "HEAD");
  const r = await gates(w);
  assert.equal(r.ok, false);
  assert.deepEqual(names(r), ["committed:red"]);
  assert.equal(r.results[0].summary, "the merge is not finished");
  assert.match(r.results[0].excerpt, /still open:\n- src\/shared\.ts/);
  assert.match(r.results[0].excerpt, /resolve them, stage them by name and finish with `git commit --no-edit`/i);
  assert.match(r.results[0].excerpt, /Do not abort the merge/);
  assert.equal(sh(w.worktree, "rev-parse", "HEAD"), before, "nothing was committed on the way (no restore of the generated backlog)");
  assert.ok(git(w.worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok, "the merge still stands");
});

test("a merge whose files were all resolved to the builder's side and not committed: git status is empty and the gate is still red", async () => {
  const w = start();
  conflicting(w, "own");
  sh(w.worktree, "checkout", "--ours", "src/shared.ts");
  sh(w.worktree, "add", "--", "src/shared.ts");
  assert.equal(sh(w.worktree, "status", "--porcelain"), "", "the tree looks clean");
  const r = await gates(w);
  assert.equal(r.ok, false);
  assert.deepEqual(names(r), ["committed:red"]);
  assert.equal(r.results[0].summary, "the merge is not finished");
  assert.match(r.results[0].excerpt, /No file is left open, but the merge is not committed/);
  // `git commit -- <file>` cannot do it during a merge – that is why the text says `git commit --no-edit`.
  assert.equal(git(w.worktree, ["commit", "-m", "x", "--", "src/shared.ts"]).ok, false);
  sh(w.worktree, "commit", "--no-edit", "-q");
  const after = await gates(w);
  assert.equal(after.results[0].name, "protected-paths");
  assert.ok(after.results.find((g) => g.name === "committed")?.ok, JSON.stringify(after.results));
});

const MARKED = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> main\n";

test("after a conflict round (`mergedIn`) a changed text file with both a start and an end marker line makes `committed` red", async () => {
  const w = start();
  commitAt(w.worktree, "docs/guide.md", MARKED, `${w.id}: guide`);
  const merged = { ...w, story: { ...w.story, mergedIn: true } };
  const r = await gates(merged);
  assert.equal(r.ok, false);
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:red"]);
  assert.match(r.results[1].summary, /1 file still holds conflict markers/);
  assert.match(r.results[1].excerpt, /- docs\/guide\.md/);
  assert.deepEqual(names(await gates(w)).slice(0, 2), ["protected-paths:ok", "committed:ok"], "without `mergedIn` nobody looks");
});

test("filesWithMarkers: needs both lines at the start of a line; `=======` alone, one marker, a binary file and a deleted file do not count", () => {
  const w = start();
  const dir = w.worktree;
  write(dir, "a.md", "Title\n=======\ntext\n");
  write(dir, "b.txt", "<<<<<<< HEAD\nonly the start\n");
  write(dir, "c.txt", "text <<<<<<< HEAD and >>>>>>> main inside a line\n");
  write(dir, "d.txt", MARKED);
  writeFileSync(join(dir, "e.bin"), Buffer.concat([Buffer.from(MARKED), Buffer.from([0, 1, 2])]));
  write(dir, "f.txt", "<<<<<<<HEAD\n>>>>>>>main\n");
  assert.deepEqual(filesWithMarkers(dir, ["a.md", "b.txt", "c.txt", "d.txt", "e.bin", "f.txt", "gone.txt"]), ["d.txt"]);
});

test("runVerify: `reuse: false` (the final check of the finish) leaves --reuse out; the default keeps it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-reuse-"));
  const script = join(dir, ".claude", "skills", "implement", "scripts", "verify.ts");
  mkdirSync(join(script, ".."), { recursive: true });
  writeFileSync(script, `import { appendFileSync, writeFileSync } from "node:fs";
appendFileSync(${JSON.stringify(join(dir, "args.txt"))}, process.argv.slice(2).join(" ") + "\\n");
writeFileSync(process.argv[process.argv.indexOf("--json") + 1], JSON.stringify({ at: "now", commit: "x", ok: true, steps: [{ name: "test", ok: true }] }));
`);
  const options = { worktree: dir, e2e: false, env: {}, timeoutMs: 60_000, logFile: join(dir, "verify.log"), signal: new AbortController().signal };
  assert.equal((await runVerify(options)).result.ok, true);
  assert.equal((await runVerify({ ...options, reuse: false })).result.ok, true);
  const [reused, fresh] = readFileSync(join(dir, "args.txt"), "utf8").trim().split("\n");
  assert.match(reused, /^--reuse --json \S+$/);
  assert.match(fresh, /^--json \S+$/);
});
