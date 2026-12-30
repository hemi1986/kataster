import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import {
  clip, criteriaProblems, EXCERPT_MAX, isProtected, resetFlakyLog, runGates, runVerify, specText, splitTestRef, verifyExcerpt,
} from "../.claude/orchestrator/gates.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { newStory } from "../.claude/orchestrator/machine.ts";
import {
  createIntegration, createStoryWorktree, markStarted, prepareWorktree,
} from "../.claude/orchestrator/worktree.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const VERIFY = ".claude/skills/implement/scripts/verify.ts";

const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
const run = (dir, ...args) => {
  const r = git(dir, ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args]);
  assert.ok(r.ok, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

// --------------------------------------------------------------------------
// The project: stories of each type, a stub `verify.ts` that speaks the `--json` contract of the plan (T03)
// --------------------------------------------------------------------------
const story = (id, type) =>
  [
    "---",
    `id: ${id}`,
    `title: story ${id}`,
    `type: ${type}`,
    "priority: should",
    "status: ready",
    "risk: low",
    ...(type === "domain" ? ["aggregate: AGG-Order", "command: CMD-PlaceOrder"] : []),
    "---",
    "",
    type === "domain" ? "## Story" : "## Task",
    "Keep the order module tidy.",
    "",
    "## Acceptance Criteria",
    "",
    type === "domain"
      ? "```gherkin\nScenario: Order is placed\n  Given a cart\n  When the customer orders\n  Then an order exists\n\nScenario: Empty cart is refused\n  Given an empty cart\n  When the customer orders\n  Then it is refused\n```\n"
      : "- [ ] The helper is extracted\n- [ ] The notes are updated\n",
  ].join("\n");

const STUB_VERIFY = `
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
const out = process.argv[process.argv.indexOf("--json") + 1];
const mode = process.env.STUB_VERIFY ?? "green";
const write = (doc) => writeFileSync(out, JSON.stringify({ at: "now", commit: "x", ...doc }));
const big = (c) => c.repeat(20000) + "END-" + c;
console.log("stub verify " + mode + " " + process.argv.slice(2).join(" "));
if (process.env.STUB_ARGS) appendFileSync(process.env.STUB_ARGS, process.argv.slice(2).join(" ") + "\\n");
if (mode === "green") write({ ok: true, steps: [{ name: "lint", ok: true }, { name: "test", ok: true }] });
else if (mode === "flaky") {
  // What the real verify.ts does for a test that was red in the suite and green on its own: a line in the shared log.
  mkdirSync("docs/stories/metrics", { recursive: true });
  appendFileSync("docs/stories/metrics/flaky.jsonl", JSON.stringify({ at: "now", file: "test/a.test.mjs", branch: null, commit: null }) + "\\n");
  write({ ok: true, flaky: ["test/a.test.mjs"], steps: [{ name: "test", ok: true }] });
} else if (mode === "advisory") write({ ok: true, steps: [{ name: "language", ok: false, advisory: true, output: "warn" }] });
else if (mode === "red") {
  write({ ok: false, steps: [{ name: "lint", ok: true }, { name: "test", ok: false, output: "FAIL src/a.test.mjs\\n  expected 1 got 2" }, { name: "typecheck", ok: false, output: "error TS2322" }] });
  process.exit(1);
} else if (mode === "big") {
  console.log(big("a") + big("b"));
  write({ ok: false, steps: [{ name: "test", ok: false, output: big("a") }, { name: "lint", ok: false, output: big("b") }] });
  process.exit(1);
} else if (mode === "nofile") {
  console.log("crashed before writing");
  process.exit(1);
} else if (mode === "mismatch") {
  write({ ok: true, steps: [] });
  process.exit(1);
} else if (mode === "hang") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(process.env.STUB_PIDS, process.pid + " " + child.pid + "\\n");
  setInterval(() => {}, 1000);
}
`;

const POOL = { chore: [], domain: [], task: [], "tech-task": [] };
const BASES = { chore: 101, domain: 301, task: 401, "tech-task": 501 };

const scratch = mkdtempSync(join(tmpdir(), "kataster-gates-"));
const dir = join(scratch, "shop");
mkdirSync(dir);
write(dir, "package.json", JSON.stringify({ name: "shop" }));
write(dir, "src/order.ts", "export const order = 1;\n");
write(dir, "CONTEXT.md", "# Terms\n");
write(dir, "docs/terms.md", "# More terms\n");
write(dir, "docs/stories/BACKLOG.md", "# Backlog\nbase\n");
for (const [type, first] of Object.entries(BASES)) {
  for (let i = 0; i < (type === "chore" ? 40 : 12); i += 1) {
    const id = `ST-${first + i}`;
    write(dir, `docs/stories/${id}-${type}-${i}.md`, story(id, type));
    POOL[type].push(id);
  }
}
const ARCHIVED = "docs/stories/done/ST-900-old-work.md";
write(dir, ARCHIVED, story("ST-900", "chore").replace("status: ready", "status: done").replaceAll("- [ ]", "- [x]"));
const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
const profileFile = join(dir, ".claude", "project.json");
const profile = JSON.parse(readFileSync(profileFile, "utf8"));
profile.glossary = ["CONTEXT.md", "docs/terms.md"];
writeFileSync(profileFile, `${JSON.stringify(profile, null, 2)}\n`);
write(dir, VERIFY, STUB_VERIFY);
mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
run(dir, "init", "-q", "-b", "main");
run(dir, "config", "user.email", "t@example.test");
run(dir, "config", "user.name", "T");
run(dir, "add", "-A");
run(dir, "commit", "-q", "-m", "base");

const config = { ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG), worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, setup: [] } };
const integration = createIntegration({ root: dir, config, profile, now: NOW });
assert.ok(integration.ok, integration.detail);
const runInfo = { run: integration.run, integrationBranch: integration.branch, integrationWorktree: integration.worktree };

/** A story of the type, started the way the orchestrator starts one: a worktree, prepared, `ST-NNN: start`. */
function start(type) {
  const id = POOL[type].shift();
  assert.ok(id, `no ${type} story left in the fixture`);
  const w = createStoryWorktree({ root: dir, run: runInfo, story: { id, branch: id.toLowerCase() } });
  assert.ok(w.ok, w.detail);
  assert.ok(prepareWorktree({ root: dir, worktree: w.worktree, config, profile }).ok);
  if (type === "domain") {
    // A domain story needs a context, an aggregate and events before `story-status.ts` accepts it; the gates do not care.
    const file = run(w.worktree, "ls-files", "docs/stories").split("\n").find((f) => f.includes(`${id}-`));
    writeFileSync(join(w.worktree, file), readFileSync(join(w.worktree, file), "utf8").replace("status: ready", "status: in-progress"));
    run(w.worktree, "commit", "-q", "-m", `${id}: start`, "--", file);
  } else {
    const m = markStarted(w.worktree, id);
    assert.ok(m.ok, m.detail);
  }
  const run0 = newStory({ id, title: `story ${id}`, type, status: "ready", lane: type === "domain" ? "full" : "fast", aggregate: null, touches: [], openDeps: [] });
  return { id, type, worktree: w.worktree, story: run0 };
}

/** The builder's work: files written and committed. */
function commit(w, files, message = `${w.id}: work`) {
  for (const [path, content] of Object.entries(files)) write(w.worktree, path, content);
  run(w.worktree, "add", "-A");
  run(w.worktree, "commit", "-q", "-m", message);
}

const storyPath = (w) => `docs/stories/${readdir(w)}`;
const readdir = (w) => run(w.worktree, "ls-files", "docs/stories").split("\n").find((f) => f.includes(`${w.id}-`)).replace("docs/stories/", "");
/** Ticks every box of the story file. */
const tickAll = (w) => {
  const file = join(w.worktree, storyPath(w));
  writeFileSync(file, readFileSync(file, "utf8").replaceAll("- [ ]", "- [x]"));
};

let logs = 0;
const gates = (w, over = {}) =>
  runGates({
    story: w.story,
    worktree: w.worktree,
    base: integration.branch,
    criteria: [],
    env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "green" },
    timeoutMs: 60_000,
    logFile: join(scratch, "logs", `${w.id}-${(logs += 1)}.log`),
    signal: new AbortController().signal,
    reuse: false,
    ownVerify: join(scratch, "own", `${w.id}.json`),
    ...over,
  });
const names = (r) => r.results.map((g) => `${g.name}:${g.ok ? "ok" : "red"}`);
const evidence = [
  { criterion: "The helper is extracted", kind: "file", ref: "src/helper.ts" },
  { criterion: "The notes are updated", kind: "file", ref: "notes.md" },
];

/** A chore whose work is done and committed: both boxes ticked, both files changed. */
function finished(type = "chore") {
  const w = start(type);
  tickAll(w);
  commit(w, { "src/helper.ts": "export const helper = 1;\n", "notes.md": "notes\n" });
  return w;
}

// --------------------------------------------------------------------------
// Order and the whole run
// --------------------------------------------------------------------------
test("gates: all five run in their fixed order, green, and the report names the commit and the log", async () => {
  const w = finished();
  const r = await gates(w, { criteria: evidence });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:ok", "criteria:ok", "verify:ok"]);
  assert.equal(r.ok, true);
  assert.equal(r.commit, run(w.worktree, "rev-parse", "HEAD"));
  assert.deepEqual(r.unproven, []);
  assert.ok(existsSync(r.logFile));
  const log = readFileSync(r.logFile, "utf8");
  for (const name of ["protected-paths", "committed", "spec-unchanged", "criteria", "verify"]) assert.match(log, new RegExp(`## ${name}`));
  assert.match(log, /stub verify green/, "the full output of verify is in the log");
  assert.ok(r.durationMs >= 0 && !Number.isNaN(Date.parse(r.at)));
});

test("gates: no gate runs after the first red one", async () => {
  const w = start("chore"); // nothing committed: gate 2 is red, gates 3 to 5 would be too
  const r = await gates(w, { env: { STUB_VERIFY: "red" } });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:red"]);
  assert.equal(r.ok, false);
});

test("gates: --e2e only when `gates.e2e` says so, and no --reuse after a builder pass", async () => {
  const w = finished();
  const args = join(scratch, "args.txt");
  await gates(w, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_ARGS: args } });
  await gates(w, { criteria: evidence, e2e: true, env: { KATASTER_ORCHESTRATED: "1", STUB_ARGS: args } });
  const [plain, e2e] = readFileSync(args, "utf8").trim().split("\n");
  assert.match(plain, /^--json \S+$/);
  assert.match(e2e, /^--e2e --json \S+$/);
});

// --------------------------------------------------------------------------
// Gate 1 – protected-paths
// --------------------------------------------------------------------------
test("protected-paths: every protected path is red, committed or not", async () => {
  const w = start("chore");
  commit(w, {
    ".claude/hooks/extra.ts": "export {};\n",
    ".opencode/note.md": "x\n",
    "docs/adr/0001-x.md": "x\n",
    "AGENTS.md": "x\n",
    "CLAUDE.md": "x\n",
    "docs/stories/OPEN_QUESTIONS.md": "x\n",
    "CONTEXT.md": "# changed\n",
    "docs/terms.md": "# changed\n",
    "src/fine.ts": "export {};\n",
  });
  const r = await gates(w);
  assert.deepEqual(names(r), ["protected-paths:red"]);
  const excerpt = r.results[0].excerpt;
  for (const p of [".claude/hooks/extra.ts", ".opencode/note.md", "docs/adr/0001-x.md", "AGENTS.md", "CLAUDE.md", "docs/stories/OPEN_QUESTIONS.md", "CONTEXT.md", "docs/terms.md"]) {
    assert.ok(excerpt.includes(`- ${p}`), `${p} is named`);
  }
  assert.ok(!excerpt.includes("src/fine.ts"));

  // Not committed: the working tree counts as well.
  const loose = start("chore");
  write(loose.worktree, "docs/adr/0002-y.md", "y\n");
  const r2 = await gates(loose);
  assert.deepEqual(names(r2), ["protected-paths:red"]);
  assert.match(r2.results[0].excerpt, /docs\/adr\/0002-y\.md/);
});

test("protected-paths: the glossary is the base's `glossary` of the project, not a fixed file", () => {
  assert.equal(isProtected("CONTEXT.md", ["CONTEXT.md"]), true);
  assert.equal(isProtected("docs/terms.md", ["CONTEXT.md"]), false);
  assert.equal(isProtected("docs/glossary/a.md", ["docs/glossary/"]), true);
  assert.equal(isProtected("docs/glossary/a.md", ["docs/glossary"]), true);
  assert.equal(isProtected("docs/glossaryx.md", ["docs/glossary"]), false);
  assert.equal(isProtected(".claude/state/x.json", []), true);
  assert.equal(isProtected("docs/reviews/ST-001-code-review.md", []), false, "reviews are the orchestrator's own commits");
  assert.equal(isProtected("docs/stories/metrics/ST-001.json", []), false);
});

test("protected-paths: a changed verify.ts is never executed", async () => {
  const w = finished();
  const marker = join(scratch, "verify-ran.txt");
  commit(w, { [VERIFY]: `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.MARKER, "ran");\n` });
  const r = await gates(w, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", MARKER: marker } });
  assert.deepEqual(names(r), ["protected-paths:red"]);
  assert.ok(!existsSync(marker), "the changed verify.ts did not run");
});

test("protected-paths: after a merge of the integration branch only the story's own changes count", async () => {
  const w = finished();
  // The integration branch moves on and touches a protected file; merged into the story it must not count against it.
  write(integration.worktree, "AGENTS.md", "changed by the project\n");
  run(integration.worktree, "add", "-A");
  run(integration.worktree, "commit", "-q", "-m", "integration moves");
  run(w.worktree, "merge", "-q", "--no-edit", integration.branch);
  const r = await gates(w, { criteria: evidence });
  assert.equal(r.results[0].name, "protected-paths");
  assert.equal(r.results[0].ok, true, r.results[0].excerpt);
  run(integration.worktree, "reset", "-q", "--hard", "HEAD~1"); // the next tests start from the same base
});

// --------------------------------------------------------------------------
// Gate 2 – committed
// --------------------------------------------------------------------------
test("committed: an unclean tree is red and names the files; collected metrics do not count", async () => {
  const w = finished();
  write(w.worktree, "src/loose.ts", "export {};\n");
  const r = await gates(w, { criteria: evidence });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:red"]);
  assert.match(r.results[1].excerpt, /src\/loose\.ts/);

  const clean = finished();
  write(clean.worktree, "docs/stories/metrics/flaky.jsonl", "{}\n");
  const ok = await gates(clean, { criteria: evidence });
  assert.equal(ok.ok, true, JSON.stringify(ok.results));
});

test("committed: the orchestrator's own commits are no work of the builder", async () => {
  const w = start("chore");
  const r = await gates(w);
  assert.equal(r.results[1].name, "committed");
  assert.equal(r.results[1].ok, false);
  assert.match(r.results[1].summary, /no commit of the builder/);
});

test("committed: BACKLOG.md and DONE.md changed by a hook are put back to the base and committed", async () => {
  const w = finished();
  commit(w, { "docs/stories/BACKLOG.md": "# Backlog\nrendered by a hook\n", "docs/stories/DONE.md": "# Done\nnew file\n" });
  const r = await gates(w, { criteria: evidence });
  assert.equal(r.ok, true, JSON.stringify(r.results));
  assert.equal(run(w.worktree, "log", "-1", "--format=%s"), `${w.id}: restore the generated backlog`);
  const base = run(w.worktree, "merge-base", integration.branch, "HEAD");
  assert.equal(run(w.worktree, "diff", "--name-only", base, "HEAD", "--", "docs/stories/BACKLOG.md", "docs/stories/DONE.md"), "");
  assert.ok(!existsSync(join(w.worktree, "docs/stories/DONE.md")), "a file the base does not have is removed");

  // A generated file the base does not have and that is not even added.
  const untracked = finished();
  write(untracked.worktree, "docs/stories/DONE.md", "# Done\nloose\n");
  const r1 = await gates(untracked, { criteria: evidence });
  assert.equal(r1.ok, true, JSON.stringify(r1.results));
  assert.ok(!existsSync(join(untracked.worktree, "docs/stories/DONE.md")));

  // Uncommitted as well, and nothing else is touched.
  const loose = finished();
  write(loose.worktree, "docs/stories/BACKLOG.md", "# Backlog\nrendered, not committed\n");
  const r2 = await gates(loose, { criteria: evidence });
  assert.equal(r2.ok, true, JSON.stringify(r2.results));
  assert.ok(existsSync(join(loose.worktree, "src/helper.ts")));
});

// --------------------------------------------------------------------------
// Gate 3 – spec-unchanged
// --------------------------------------------------------------------------
test("spec-unchanged: ticks and `status:` pass; a changed word does not, and other story files stay", async () => {
  const ok = finished();
  const file = join(ok.worktree, storyPath(ok));
  writeFileSync(file, readFileSync(file, "utf8").replace("status: in-progress", "status: done"));
  run(ok.worktree, "commit", "-q", "-am", "status");
  assert.equal((await gates(ok, { criteria: evidence })).ok, true);

  const edited = finished();
  const f2 = join(edited.worktree, storyPath(edited));
  writeFileSync(f2, readFileSync(f2, "utf8").replace("The helper is extracted", "The helper is extracted and tested"));
  run(edited.worktree, "commit", "-q", "-am", "reword");
  const r = await gates(edited, { criteria: evidence });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:red"]);
  assert.match(r.results[2].excerpt, /\+- \[x\] The helper is extracted and tested/);

  const other = finished();
  const o = POOL.chore[0];
  const otherPath = run(other.worktree, "ls-files", "docs/stories").split("\n").find((p) => p.includes(`${o}-`));
  commit(other, { [otherPath]: readFileSync(join(other.worktree, otherPath), "utf8").replace("status: ready", "status: done") });
  const r2 = await gates(other, { criteria: evidence });
  assert.equal(r2.results[2].name, "spec-unchanged");
  assert.equal(r2.results[2].ok, false);
  assert.match(r2.results[2].summary, new RegExp(`another story file changed: ${otherPath}`));

  const removed = finished();
  run(removed.worktree, "rm", "-q", storyPath(removed));
  run(removed.worktree, "commit", "-q", "-m", "remove");
  const r3 = await gates(removed, { criteria: evidence });
  assert.match(r3.results[2].summary, /deleted or renamed/);
});

test("specText: only the boxes and the status line are left out", () => {
  const a = "---\nid: ST-1\nstatus: ready\n---\n- [ ] one\n  * [X] two\nstatus: kept in the body\n";
  const b = "---\nid: ST-1\nstatus: done\n---\n- [x] one\n  * [ ] two\nstatus: kept in the body\n";
  assert.equal(specText(a), specText(b));
  assert.notEqual(specText(a), specText(b.replace("two", "three")));
  assert.notEqual(specText(a), specText(b.replace("id: ST-1", "id: ST-2")));
  assert.equal(specText("a\r\nb"), specText("a\nb"));
});

test("spec-unchanged: an archived story of docs/stories/done/ is another story – changed, deleted, moved or new, the gate is red", async () => {
  const reds = {
    "changed": (w) => write(w.worktree, ARCHIVED, `${readFileSync(join(w.worktree, ARCHIVED), "utf8")}\nOne more line.\n`),
    "only a tick": (w) => write(w.worktree, ARCHIVED, readFileSync(join(w.worktree, ARCHIVED), "utf8").replace("- [x]", "- [ ]")),
    "deleted": (w) => run(w.worktree, "rm", "-q", ARCHIVED),
    "moved back": (w) => run(w.worktree, "mv", ARCHIVED, "docs/stories/ST-900-old-work.md"),
    "new": (w) => write(w.worktree, "docs/stories/done/ST-901-new.md", story("ST-901", "chore")),
  };
  for (const [what, change] of Object.entries(reds)) {
    const w = start("chore");
    tickAll(w);
    change(w);
    commit(w, { "src/helper.ts": "export {};\n" });
    const r = await gates(w, { criteria: evidence });
    assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:red"], what);
    assert.match(r.results[2].summary, /another story file changed: docs\/stories\/(done\/)?ST-90[01]-/, what);
  }
});

test("spec-unchanged: a builder cannot archive its own story, nor leave a copy of it in the folder", async () => {
  const moved = start("chore");
  tickAll(moved);
  mkdirSync(join(moved.worktree, "docs/stories/done"), { recursive: true });
  run(moved.worktree, "add", "-A");
  run(moved.worktree, "mv", storyPath(moved), `docs/stories/done/${readdir(moved)}`);
  commit(moved, { "src/helper.ts": "export {};\n" });
  const r = await gates(moved, { criteria: evidence });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:red"]);
  assert.match(r.results[2].summary, /was deleted or renamed/);

  const copied = start("chore");
  tickAll(copied);
  commit(copied, { [`docs/stories/done/${readdir(copied)}`]: "a copy\n", "src/helper.ts": "export {};\n" });
  const r2 = await gates(copied, { criteria: evidence });
  assert.match(r2.results[2].summary, /another story file changed: docs\/stories\/done\//);
});

// --------------------------------------------------------------------------
// Gate 4 – criteria
// --------------------------------------------------------------------------
test("criteria: a checklist is proven by a test, a file of the diff or – for chore and task – a note", async () => {
  const w = start("chore");
  tickAll(w);
  commit(w, { "src/helper.ts": "export {};\n", "src/helper.test.mjs": "test('the helper is extracted and works', () => {});\n" });
  const mixed = [
    { criterion: "The helper is extracted", kind: "test", ref: "src/helper.test.mjs#the helper is extracted and works" },
    { criterion: "the notes are   updated", kind: "note", ref: "no code, the notes live in the wiki" },
  ];
  const r = await gates(w, { criteria: mixed });
  assert.equal(r.ok, true, JSON.stringify(r.results));
  assert.deepEqual(r.unproven, ["The notes are updated"]);
  assert.match(r.results[3].summary, /2 criteria proven, 1 only by a note/);

  const task = start("task");
  tickAll(task);
  commit(task, { "src/helper.ts": "export {};\n" });
  const t = await gates(task, { criteria: [evidence[0], { criterion: "The notes are updated", kind: "note", ref: "wiki" }] });
  assert.equal(t.ok, true, JSON.stringify(t.results));
  assert.deepEqual(t.unproven, ["The notes are updated"]);
});

test("criteria: a note proves nothing for a tech-task", async () => {
  const w = start("tech-task");
  tickAll(w);
  commit(w, { "src/helper.ts": "export {};\n" });
  const r = await gates(w, { criteria: [evidence[0], { criterion: "The notes are updated", kind: "note", ref: "wiki" }] });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:ok", "criteria:red"]);
  assert.match(r.results[3].excerpt, /a note proves a criterion only for chore and task, not for type "tech-task"/);
});

test("criteria: an invented test title, a foreign file, a missing or unticked criterion are each named", async () => {
  const w = start("chore");
  commit(w, { "src/helper.ts": "export {};\n", "src/helper.test.mjs": "test('real title', () => {});\n" }); // not ticked
  const r = await gates(w, {
    criteria: [
      { criterion: "The helper is extracted", kind: "test", ref: "src/helper.test.mjs#invented title" },
      { criterion: "Something else entirely", kind: "file", ref: "src/helper.ts" },
    ],
  });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:ok", "criteria:red"]);
  const text = r.results[3].excerpt;
  assert.match(text, /criterion is not ticked: "The helper is extracted"/);
  assert.match(text, /criterion is not ticked: "The notes are updated"/);
  assert.match(text, /has no test titled "invented title"/);
  assert.match(text, /criterion without evidence .*: "The notes are updated"/);

  const ticked = start("chore");
  tickAll(ticked);
  commit(ticked, { "src/helper.ts": "export {};\n" });
  const bad = await gates(ticked, {
    criteria: [
      { criterion: "The helper is extracted", kind: "file", ref: "src/never-touched.ts" },
      { criterion: "The notes are updated", kind: "test", ref: "src/order.ts#order" }, // not a test file
    ],
  });
  assert.match(bad.results[3].excerpt, /"src\/never-touched\.ts" is not changed by this story/);
  assert.match(bad.results[3].excerpt, /"src\/order\.ts" is not a test file of the project/);
});

test("criteria: a scenario without its test is red and names the exact test title", async () => {
  const w = start("domain");
  commit(w, { "src/order.test.mjs": `test('${w.id}: Order is placed', () => {});\n` });
  const r = await gates(w);
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:ok", "criteria:red"]);
  assert.equal(r.results[3].excerpt, `- scenario without a test – a test must be titled exactly "${w.id}: Empty cart is refused"`);

  commit(w, { "src/empty.test.mjs": `test('${w.id}: Empty cart is refused', () => {});\n` });
  const ok = await gates(w);
  assert.equal(ok.ok, true, JSON.stringify(ok.results));
});

test("criteriaProblems: facts in, problems out", () => {
  const facts = (over = {}) => ({
    type: "chore",
    probe: { checklist: [{ done: true, text: "One" }], coverage: { covered: [], missing: [] }, testFiles: ["a.test.mjs"] },
    evidence: [{ criterion: "one", kind: "test", ref: "a.test.mjs#my test" }],
    changed: new Set(["src/x.ts"]),
    readTest: (file) => (file === "a.test.mjs" ? "it('My   Test', () => {})" : null),
    ...over,
  });
  assert.deepEqual(criteriaProblems("ST-1", facts()), { problems: [], unproven: [] });
  // A second, valid piece of evidence is enough when the first one is not.
  const second = facts({ evidence: [{ criterion: "One", kind: "file", ref: "nope.ts" }, { criterion: "One", kind: "file", ref: "./src/x.ts" }] });
  assert.deepEqual(criteriaProblems("ST-1", second), { problems: [], unproven: [] });
  assert.match(criteriaProblems("ST-1", facts({ readTest: () => null })).problems[0], /cannot be read/);
  assert.match(criteriaProblems("ST-1", facts({ evidence: [{ criterion: "One", kind: "test", ref: "no-hash" }] })).problems[0], /is not "path#title"/);
  // Scenarios matter for the types `isDomain` names only.
  const missing = { checklist: [], coverage: { covered: [], missing: ["Lonely"] }, testFiles: [] };
  assert.equal(criteriaProblems("ST-1", facts({ type: "chore", probe: missing, evidence: [] })).problems.length, 0);
  assert.equal(criteriaProblems("ST-1", facts({ type: "story", probe: missing, evidence: [] })).problems.length, 1);
  assert.deepEqual(splitTestRef("a/b.test.mjs#x # y"), { file: "a/b.test.mjs", title: "x # y" });
  assert.equal(splitTestRef("#title"), null);
  assert.equal(splitTestRef("file#"), null);
});

// --------------------------------------------------------------------------
// Gate 5 – verify
// --------------------------------------------------------------------------
test("verify: red steps with the end of their output, advisory steps and skipped ones do not count", async () => {
  const w = finished();
  const r = await gates(w, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "red" } });
  assert.deepEqual(names(r), ["protected-paths:ok", "committed:ok", "spec-unchanged:ok", "criteria:ok", "verify:red"]);
  assert.equal(r.results[4].summary, "test, typecheck red");
  assert.equal(r.results[4].excerpt, "── test ──\nFAIL src/a.test.mjs\n  expected 1 got 2\n── typecheck ──\nerror TS2322");

  const advisory = finished();
  const ok = await gates(advisory, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "advisory" } });
  assert.equal(ok.ok, true, JSON.stringify(ok.results));
});

test("verify: the excerpt of two long outputs is at most 12 000 characters and shares the room", async () => {
  const w = finished();
  const r = await gates(w, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "big" } });
  const excerpt = r.results[4].excerpt;
  assert.ok(excerpt.length <= EXCERPT_MAX, `${excerpt.length}`);
  assert.ok(excerpt.includes("END-a") && excerpt.includes("END-b"), "the end of each output is kept");
  assert.ok(excerpt.includes("── test ──") && excerpt.includes("── lint ──"));
  const [first, second] = excerpt.split("── lint ──");
  assert.ok(Math.abs(first.length - second.length) < 100, "an equal share each");
  assert.ok(readFileSync(r.logFile, "utf8").length > 40_000, "the log has all of it");
});

test("verify: no result file, or an exit code that contradicts it, is red", async () => {
  const none = finished();
  const r = await gates(none, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "nofile" } });
  assert.equal(r.results[4].summary, "verify.ts wrote no result (exit 1)");
  assert.match(r.results[4].excerpt, /crashed before writing/);

  const odd = finished();
  const r2 = await gates(odd, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "mismatch" } });
  assert.equal(r2.ok, false);
  assert.match(r2.results[4].summary, /exited 1 although its result is green/);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitDead = async (pids) => {
  for (let i = 0; i < 40 && pids.some(alive); i += 1) await new Promise((r) => setTimeout(r, 100));
  return pids.filter(alive);
};

test("verify: a timeout ends the process and everything it started, and is red with its reason", async () => {
  const w = finished();
  const pids = join(scratch, "pids-timeout.txt");
  const r = await gates(w, { criteria: evidence, timeoutMs: 1500, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "hang", STUB_PIDS: pids } });
  assert.deepEqual(names(r).slice(3), ["criteria:ok", "verify:red"]);
  assert.match(r.results[4].summary, /^timeout after 0\.03 min$/);
  const started = readFileSync(pids, "utf8").trim().split(/\s+/).map(Number);
  assert.equal(started.length, 2, "the stub and its child were there");
  assert.deepEqual(await waitDead(started), [], "no process is left");
});

test("verify: an abort ends the process group as well", async () => {
  const w = finished();
  const pids = join(scratch, "pids-abort.txt");
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 1500);
  const r = await gates(w, { criteria: evidence, signal: controller.signal, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "hang", STUB_PIDS: pids } });
  assert.equal(r.results[4].summary, "aborted");
  assert.deepEqual(await waitDead(readFileSync(pids, "utf8").trim().split(/\s+/).map(Number)), []);
});

test("verifyExcerpt and clip: the end of the text, one cut mark, never over the limit", () => {
  assert.equal(clip("abc", 10), "abc");
  assert.equal(clip("abcdefghij", 5), "…ghij");
  assert.equal(verifyExcerpt([]), "");
  const many = verifyExcerpt(Array.from({ length: 7 }, (_, i) => ({ name: `step${i}`, output: `${"x".repeat(5000)}tail${i}` })));
  assert.ok(many.length <= EXCERPT_MAX);
  for (let i = 0; i < 7; i += 1) assert.ok(many.includes(`tail${i}`), `step${i} keeps its end`);
});

test("gates never throw: a worktree that is not a repository is a red gate", async () => {
  const nowhere = join(scratch, "not-a-repo");
  mkdirSync(nowhere);
  const w = { id: "ST-900", worktree: nowhere, story: newStory({ id: "ST-900", title: "x", type: "chore", status: "ready", lane: "fast", aggregate: null, touches: [], openDeps: [] }) };
  const r = await gates(w);
  assert.equal(r.ok, false);
  assert.equal(r.results.at(-1).ok, false);
  assert.equal(r.results[0].name, "protected-paths");
});

// --------------------------------------------------------------------------
// The flaky log (T08b): never on a story branch
// --------------------------------------------------------------------------
test("a flaky test: the report names the file, and the shared log is not left in the worktree", async () => {
  const w = finished();
  const r = await gates(w, { criteria: evidence, env: { KATASTER_ORCHESTRATED: "1", STUB_VERIFY: "flaky" } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.flaky, ["test/a.test.mjs"]);
  assert.ok(!existsSync(join(w.worktree, "docs/stories/metrics/flaky.jsonl")), "verify.ts wrote it, the gates took it away");
  assert.equal(run(w.worktree, "status", "--porcelain"), "");
  assert.deepEqual((await gates(w, { criteria: evidence })).flaky, [], "a green run without a flaky file has none");
});

test("a flaky log the builder committed is taken off the branch again, with the generated files", async () => {
  const w = finished();
  commit(w, { "docs/stories/metrics/flaky.jsonl": '{"at":"x","file":"test/z.test.mjs","branch":null,"commit":null}\n' }, `${w.id}: oops`);
  const base = run(w.worktree, "merge-base", integration.branch, "HEAD");
  assert.match(run(w.worktree, "diff", "--name-only", base, "HEAD"), /flaky\.jsonl/);
  const r = await gates(w, { criteria: evidence });
  assert.equal(r.ok, true, JSON.stringify(r.results));
  assert.doesNotMatch(run(w.worktree, "diff", "--name-only", base, "HEAD"), /flaky\.jsonl/);
  assert.match(run(w.worktree, "log", "-1", "--format=%s"), /restore the generated backlog/);
});

test("runVerify: the one function of gate 5 and of the check of the base – green with flaky files, red with an excerpt", async () => {
  const w = finished();
  const logFile = join(scratch, "logs", "run-verify.log");
  const options = { worktree: w.worktree, e2e: false, timeoutMs: 60_000, logFile, signal: new AbortController().signal };
  const flaky = await runVerify({ ...options, env: { STUB_VERIFY: "flaky" } });
  assert.equal(flaky.result.ok, true);
  assert.deepEqual(flaky.flaky, ["test/a.test.mjs"]);
  const red = await runVerify({ ...options, env: { STUB_VERIFY: "red" } });
  assert.equal(red.result.ok, false);
  assert.equal(red.result.summary, "test, typecheck red");
  assert.match(red.result.excerpt, /expected 1 got 2/);
  assert.deepEqual(red.flaky, []);
  assert.match(readFileSync(logFile, "utf8"), /stub verify red/);
  resetFlakyLog(w.worktree);
  assert.equal(run(w.worktree, "status", "--porcelain"), "");
});
