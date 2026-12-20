import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG } from "../.claude/orchestrator/config.ts";
import { git } from "../.claude/orchestrator/git.ts";
import { newStory } from "../.claude/orchestrator/machine.ts";
import {
  chooseDiff, commandsPart, contextPart, detailPart, diffPart, fence, filesPart, implementPrompt, isFullPrompt, loadRules, MAX_DIFF, MAX_FILES,
  continuePrompt, outputPart, previousPart, retryPrompt, reviewPrompt, statePart, taskPart,
} from "../.claude/orchestrator/prompts.ts";
import { IMPLEMENT_SCHEMA, REVIEW_SCHEMA } from "../.claude/orchestrator/schemas.ts";
import {
  backoffMs, checkOutput, gatherFacts, normalizeReview, previousFindings, runStep, semanticErrors,
} from "../.claude/orchestrator/step.ts";
import { openStore } from "../.claude/orchestrator/store.ts";
import { createIntegration, createStoryWorktree, markStarted, prepareWorktree } from "../.claude/orchestrator/worktree.ts";
import { commit, createFakeHarness, failure, finding, implemented, ok, question, reviewed } from "./fixtures/orchestrator/fake-harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");
const NOW = new Date(2026, 11, 15, 10, 0, 0);
const read = (path) => readFileSync(join(root, path), "utf8");

// --------------------------------------------------------------------------
// The project: one chore, started on its branch, a store beside it
// --------------------------------------------------------------------------
const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
const sh = (dir, ...args) => {
  const r = git(dir, ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args]);
  assert.ok(r.ok, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

const storyFile = (id, slug) =>
  [
    "---", `id: ${id}`, `title: ${slug.replace(/-/g, " ")}`, "type: chore", "priority: should", "status: ready", "risk: low", "---", "",
    "## Task", "Keep the order module tidy.", "", "## Acceptance Criteria", "", "- [ ] The helper is extracted", "- [ ] The notes are updated", "",
  ].join("\n");

const cfg = (steps = {}) => ({
  ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG),
  worktree: { ...DEFAULT_ORCHESTRATOR_CONFIG.worktree, setup: [] },
  steps: { ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG.steps), ...steps },
});

function setup({ touches = ["src/**"], limits = {}, harness = "opencode" } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "kataster-step-"));
  const dir = join(scratch, "shop");
  mkdirSync(dir);
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, "docs/stories/ST-001-extract-helper.md", storyFile("ST-001", "extract-helper"));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  // The orchestrator commits with the repository's own identity; a CI machine has none.
  sh(dir, "config", "user.email", "t@example.test");
  sh(dir, "config", "user.name", "T");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  const profile = JSON.parse(readFileSync(join(dir, ".claude", "project.json"), "utf8"));

  const config = cfg();
  const integration = createIntegration({ root: dir, config, profile, now: NOW });
  assert.ok(integration.ok, integration.detail);
  const w = createStoryWorktree({ root: dir, run: { run: integration.run, integrationBranch: integration.branch, integrationWorktree: integration.worktree }, story: { id: "ST-001", branch: "st-001-extract-helper" } });
  assert.ok(w.ok, w.detail);
  assert.ok(prepareWorktree({ root: dir, worktree: w.worktree, config, profile }).ok);
  const started = markStarted(w.worktree, "ST-001");
  assert.ok(started.ok, started.detail);

  const story = {
    ...newStory({ id: "ST-001", title: "extract helper", type: "chore", status: "ready", lane: "fast", aggregate: null, touches, openDeps: [] }),
    phase: "implementing", branch: w.branch, worktree: w.worktree, slot: 2,
  };
  const state = {
    version: 1, run: integration.run, integrationBranch: integration.branch, integrationWorktree: integration.worktree, base: integration.base,
    baseCommit: integration.baseCommit, harness, parallel: 1, limits: { ...config.limits, ...limits }, status: "running",
    startedAt: NOW.toISOString(), only: null, stories: { "ST-001": story }, consecutiveBlocked: 0, stop: null, pr: null,
  };
  const store = openStore(scratch, integration.run);
  store.create(state);
  return { scratch, dir, w, store, config, state, story, wt: w.worktree };
}

/** The dependencies of `runStep`; the clock moves one second per call, `sleep` only records. */
function deps(s, adapter, extra = {}) {
  let t = NOW.getTime();
  const slept = [];
  return {
    slept,
    deps: {
      adapter, store: s.store, config: s.config, now: () => new Date((t += 1000)), signal: new AbortController().signal,
      sleep: async (ms) => { slept.push(ms); }, ...extra,
    },
  };
}
const job = (s, over = {}) => ({ step: "implement", run: s.state, story: s.story, ...over });
const withStory = (s, change) => {
  const story = { ...s.story, ...change };
  return { ...s, story, state: { ...s.state, stories: { "ST-001": story } } };
};
const stepFiles = (s) => {
  const dir = join(s.store.dir, "steps");
  return existsSync(dir) ? spawnSync("ls", [dir], { encoding: "utf8" }).stdout.split("\n").filter(Boolean) : [];
};
const readStep = (file) => JSON.parse(readFileSync(file, "utf8"));

const FINDING = (over = {}) => ({ id: "CR-1", agent: "code-reviewer", stillOpen: false, ...finding(), ...over });

// --------------------------------------------------------------------------
// The agent files
// --------------------------------------------------------------------------
test("story-builder: one agent in both harnesses, short, with the worker's cuts", () => {
  const claude = read(".claude/agents/story-builder.md");
  const opencode = read(".opencode/agents/story-builder.md");
  assert.match(claude, /^model: sonnet$/m);
  assert.match(claude, /^effort: high$/m);
  assert.match(claude, /^disallowedTools: Agent, AskUserQuestion$/m);
  assert.match(opencode, /^mode: subagent$/m);
  const body = (text) => text.split(/\n---\n/).slice(1).join("\n---\n").trim();
  assert.equal(body(claude), body(opencode));
  assert.ok(body(claude).split("\n").length <= 15, "at most 15 lines");
  assert.match(body(claude), /task names everything you need/);
  assert.match(body(claude), /last message is the\s+JSON/);
  // The permissions of the story-worker – but the builder may write the glossary, an ADR and a feature spec: its commit of them
  // is set aside for the user. The reviews stay the orchestrator's.
  const rules = (text) => text.split("\n---")[0].split("permissions:")[1];
  const withoutDocs = rules(read(".opencode/agents/story-worker.md")).replace(/  - action: edit\n    resource: (CONTEXT\.md|docs\/adr\/\*|docs\/features\/\*)\n    effect: deny\n/g, "");
  assert.equal(rules(opencode), withoutDocs);
  assert.match(rules(opencode), /resource: docs\/reviews\/\*/);
  assert.doesNotMatch(claude + opencode, /worker\.ts|story-metrics/);
});

// --------------------------------------------------------------------------
// Pure rules (4.4)
// --------------------------------------------------------------------------
test("normalizeReview: a merge blocker is a blocker, fixNow on a blocker or major is dropped, the input is not changed", () => {
  const input = reviewed({ findings: [finding({ severity: "minor", mergeBlocker: "security", fixNow: true }), finding({ severity: "major", fixNow: true }), finding({ severity: "minor", fixNow: true })] });
  const copy = structuredClone(input);
  const out = normalizeReview(input);
  assert.deepEqual(input, copy);
  assert.deepEqual(out.findings.map((f) => [f.severity, f.fixNow]), [["blocker", false], ["major", false], ["minor", true]]);
  assert.equal(normalizeReview(undefined), undefined);
  assert.equal(normalizeReview("text"), "text");
  assert.deepEqual(normalizeReview({ findings: "no" }), { findings: "no" });
});

test("checkOutput: no JSON, schema errors, then the rules", () => {
  assert.deepEqual(checkOutput("implement", undefined, {}).errors, ["the last message holds no JSON object"]);
  assert.ok(checkOutput("implement", { result: "ready" }, {}).errors.some((e) => /required field/.test(e)));
  assert.deepEqual(checkOutput("implement", implemented(), { order: { kind: "build" } }).errors, []);
  // the normalisation costs no retry: a major with fixNow is fine, and `fix` for a merge blocker marked minor too
  const good = reviewed({ verdict: "fix", findings: [finding({ severity: "minor", mergeBlocker: "injection" })] });
  assert.deepEqual(checkOutput("code-reviewer", good, { previousIds: [] }).errors, []);
  assert.equal(checkOutput("code-reviewer", good, { previousIds: [] }).output.findings[0].severity, "blocker");
});

test("semanticErrors implement: ready needs no question and no open finding; blocked and spec-wrong need a question", () => {
  const order = { kind: "build" };
  assert.deepEqual(semanticErrors("implement", implemented(), { order }), []);
  assert.match(semanticErrors("implement", implemented({ questions: [question()] }), { order })[0], /ready, but questions is not empty/);
  assert.match(semanticErrors("implement", implemented({ resolved: [{ id: "CR-1", action: "open", note: "" }] }), { order })[0], /still open/);
  for (const result of ["blocked", "spec-wrong"]) {
    assert.match(semanticErrors("implement", implemented({ result }), { order })[0], new RegExp(`result is ${result}`));
    assert.deepEqual(semanticErrors("implement", implemented({ result, questions: [question()] }), { order }), []);
  }
});

test("semanticErrors implement: a findings order is answered with exactly its IDs, and a merge blocker is never skipped", () => {
  const order = { kind: "findings", findings: [FINDING({ id: "CR-1" }), FINDING({ id: "CR-2", mergeBlocker: "security", severity: "blocker" })] };
  const r = (id, action = "fixed") => ({ id, action, note: "" });
  assert.deepEqual(semanticErrors("implement", implemented({ resolved: [r("CR-1"), r("CR-2")] }), { order }), []);
  assert.match(semanticErrors("implement", implemented({ resolved: [r("CR-1")] }), { order })[0], /exactly the findings of the task \(CR-1, CR-2\).*names CR-1/);
  assert.match(semanticErrors("implement", implemented({ resolved: [r("CR-1"), r("CR-2"), r("CR-3")] }), { order })[0], /exactly the findings/);
  assert.match(semanticErrors("implement", implemented({ resolved: [r("CR-1"), r("CR-1"), r("CR-2")] }), { order })[0], /exactly the findings/);
  assert.match(semanticErrors("implement", implemented({ resolved: [r("CR-1"), r("CR-2", "skipped")] }), { order }).join("\n"), /CR-2 is a merge blocker \(security\) and is never skipped/);
  // a plain finding may be skipped
  assert.deepEqual(semanticErrors("implement", implemented({ resolved: [r("CR-1", "skipped"), r("CR-2")] }), { order }), []);
  // any other order names no finding
  assert.deepEqual(semanticErrors("implement", implemented({ resolved: [r("CR-1")] }), { order: { kind: "gates", failed: [] } }), []);
});

test("semanticErrors review: previous names the open IDs; fix needs something to fix; block needs a question", () => {
  const ids = (list) => list.map((id) => ({ id, state: "fixed" }));
  assert.deepEqual(semanticErrors("code-reviewer", reviewed(), { previousIds: [] }), []);
  assert.match(semanticErrors("code-reviewer", reviewed({ previous: ids(["CR-1"]) }), { previousIds: [] })[0], /previous must be empty/);
  assert.match(semanticErrors("code-reviewer", reviewed(), { previousIds: ["CR-1"] })[0], /exactly the earlier findings \(CR-1\).*names none/);
  assert.deepEqual(semanticErrors("code-reviewer", reviewed({ previous: ids(["CR-1", "CR-2"]) }), { previousIds: ["CR-2", "CR-1"] }), []);

  const fix = (findings, previous = []) => reviewed({ verdict: "fix", findings, previous });
  assert.match(semanticErrors("code-reviewer", fix([finding({ severity: "minor" })]), { previousIds: [] })[0], /verdict is fix/);
  assert.match(semanticErrors("code-reviewer", fix([]), { previousIds: [] })[0], /verdict is fix/);
  for (const f of [finding({ severity: "blocker" }), finding({ severity: "major" }), finding({ severity: "minor", fixNow: true }), finding({ severity: "minor", mergeBlocker: "privacy" })]) {
    assert.deepEqual(semanticErrors("code-reviewer", fix([f]), { previousIds: [] }), [], JSON.stringify(f));
  }
  assert.deepEqual(semanticErrors("code-reviewer", fix([], [{ id: "CR-1", state: "still-open" }]), { previousIds: ["CR-1"] }), []);

  assert.match(semanticErrors("acceptance-tester", reviewed({ verdict: "block" }), { previousIds: [] })[0], /verdict is block/);
  assert.deepEqual(semanticErrors("acceptance-tester", reviewed({ verdict: "block", questions: [question({ kind: "technical" })] }), { previousIds: [] }), []);
});

test("semanticErrors both: recommended is a key of the options", () => {
  const bad = question({ recommended: "C" });
  assert.match(semanticErrors("implement", implemented({ result: "blocked", questions: [bad] }), { order: { kind: "build" } })[0], /questions\[0\]\.recommended: "C" is not a key of its options \(A, B\)/);
  assert.match(semanticErrors("code-reviewer", reviewed({ verdict: "block", questions: [bad] }), { previousIds: [] })[0], /recommended/);
});

test("previousFindings: what the agent's latest review sent to a fix pass", () => {
  const record = (agent, round, findings) => ({ agent, round, at: "t", verdict: "fix", findings, questions: [] });
  const story = {
    reviews: [
      record("code-reviewer", 1, [FINDING({ id: "CR-1" })]),
      record("acceptance-tester", 1, [FINDING({ id: "AT-1", agent: "acceptance-tester" })]),
      record("code-reviewer", 2, [FINDING({ id: "CR-2", severity: "minor" }), FINDING({ id: "CR-3", severity: "minor", fixNow: true }), FINDING({ id: "CR-4", severity: "minor", mergeBlocker: "privacy" })]),
    ],
  };
  assert.deepEqual(previousFindings(story, "code-reviewer").map((f) => f.id), ["CR-3", "CR-4"]);
  assert.deepEqual(previousFindings(story, "acceptance-tester").map((f) => f.id), ["AT-1"]);
  assert.deepEqual(previousFindings({ reviews: [] }, "code-reviewer"), []);
});

test("backoffMs: 1, 2, 4, 8 minutes", () => {
  assert.deepEqual([0, 1, 2, 3].map(backoffMs), [60_000, 120_000, 240_000, 480_000]);
});

// --------------------------------------------------------------------------
// Prompt parts (5.9)
// --------------------------------------------------------------------------
const facts = (over = {}) => ({
  id: "ST-001", title: "extract helper", base: "staffellauf/2026-12-15", rules: "RULES TEXT", contextPack: "# Context pack – ST-001\n\nPACK",
  touched: ["src/a.ts", "src/b.ts"], untested: ["src/b.ts"], log: "abc123 ST-001: start", status: " M src/a.ts",
  diff: { kind: "full", text: "diff --git a/x b/x\n+line" }, ...over,
});
const OUT = { harness: "claude", schema: IMPLEMENT_SCHEMA };
const PARTS = new Set(["Task", "Rules", "Commands", "Context pack", "Found by other stories of the feature", "Files", "State of the branch", "What the checks found", "Findings to fix", "Merge conflict", "Answers", "Earlier findings", "Changes since your last review", "Output"]);
/** The parts of a prompt in order. Headings inside a fence (the story file in the pack) and those of the pack or the rules are not parts. */
const sections = (prompt) => {
  const out = [];
  let bar = null;
  for (const line of prompt.split("\n")) {
    const f = /^(`{3,})/.exec(line);
    if (f && bar === null) bar = f[1].length;
    else if (f && bar !== null && f[1].length >= bar && line.trim() === f[1]) bar = null;
    if (bar !== null) continue;
    const h = /^## (.+)$/.exec(line);
    if (h && (PARTS.has(h[1]) || h[1].startsWith("Diff against "))) out.push(h[1]);
  }
  return out;
};

test("prompt: build has task, rules, pack, files and output – and no state", () => {
  const p = implementPrompt({ kind: "build" }, facts(), { ...OUT, full: true });
  assert.deepEqual(sections(p), ["Task", "Rules", "Context pack", "Files", "Output"]);
  assert.match(p, /Build story ST-001 – extract helper/);
  assert.match(p, /- src\/a\.ts\n- src\/b\.ts/);
  assert.match(p, /no test yet[^]*- src\/b\.ts/);
});

test("prompt: a builder is told the commands that are set, in the form to run them; a reviewer is not", () => {
  const commands = { test: "npm test", testFile: "npx vitest run {file}", typecheck: "npm run typecheck", lint: "npm run lint" };
  const p = implementPrompt({ kind: "build" }, facts({ commands }), { ...OUT, full: true });
  assert.deepEqual(sections(p), ["Task", "Rules", "Commands", "Context pack", "Files", "Output"]);
  for (const command of Object.values(commands)) assert.ok(p.includes(`\`${command}\``), command);
  assert.match(commandsPart({ testFile: "npx jest" }), /One test file: `npx jest \{file\}`/, "without a placeholder the file goes behind");
  assert.doesNotMatch(commandsPart({ test: "npm test" }), /One test file|Type check|Lint/);
  assert.match(commandsPart({ test: "npm test" }), /give it the files you are working on/);
  assert.equal(commandsPart({}), "");
  assert.equal(commandsPart(undefined), "");
  assert.doesNotMatch(reviewPrompt("code-reviewer", facts({ commands }), { ...OUT, previous: [] }), /^## Commands$/m);
});

test("build.md: the shell is used in plain forms from the worktree, and files are not written through it", () => {
  const build = loadRules("build").replace(/\s+/g, " ");
  for (const rule of [/## Shell/, /no `cd`, no `git -C`/, /One plain command per call/, /`git add -- <files>` and `git commit -m "<message>"`, as written/, /never through the shell: no redirect, no heredoc, no `sed -i`/, /with no pipe behind them/, /A refused command is not wrapped differently/]) assert.match(build, rule);
});

test("gatherFacts gives a builder the commands of the worktree's profile", () => {
  const s = setup();
  const file = join(s.wt, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...profile, commands: { test: "npm test", testFile: " npx vitest run {file} ", lint: "", install: "npm ci" } }));
  const g = gatherFacts({ worktree: s.wt, story: s.story, base: s.state.integrationBranch, rules: "build", diff: false });
  assert.ok(g.ok, g.detail);
  assert.deepEqual(g.facts.commands, { test: "npm test", testFile: "npx vitest run {file}" });
});

test("prompt: resume and answers carry the state of the branch; answers also the decisions", () => {
  const resume = implementPrompt({ kind: "resume" }, facts(), { ...OUT, full: true });
  assert.deepEqual(sections(resume), ["Task", "Rules", "Context pack", "Files", "State of the branch", "Output"]);
  assert.match(resume, /Commits since `staffellauf\/2026-12-15`/);
  assert.match(resume, /abc123 ST-001: start/);
  const answers = implementPrompt({ kind: "answers", answers: [{ id: "Q-001", question: "Which rounding?", answer: "A – round up" }] }, facts(), { ...OUT, full: true });
  assert.deepEqual(sections(answers), ["Task", "Rules", "Context pack", "Files", "State of the branch", "Answers", "Output"]);
  assert.match(answers, /### Q-001 – Which rounding\?\n\nAnswer: A – round up/);
});

test("prompt: gates, findings and conflict in the same session are short – task, detail, output", () => {
  const gates = { kind: "gates", failed: [{ name: "verify", ok: false, summary: "test: 2 files red", excerpt: "FAIL src/a.test.mjs\n  expected 1" }] };
  const findings = { kind: "findings", findings: [FINDING({ id: "CR-1" }), FINDING({ id: "CR-2", mergeBlocker: "security", severity: "blocker", stillOpen: true })] };
  const conflict = { kind: "conflict", files: ["src/a.ts", "src/b.ts"] };
  for (const [order, heading] of [[gates, "What the checks found"], [findings, "Findings to fix"], [conflict, "Merge conflict"]]) {
    assert.equal(isFullPrompt(order, true), false);
    const p = implementPrompt(order, { id: "ST-001", title: "extract helper" }, { ...OUT, full: false });
    assert.deepEqual(sections(p), ["Task", heading, "Output"], order.kind);
    assert.doesNotMatch(p, /RULES|PACK|Context pack/);
  }
  const p = implementPrompt(gates, { id: "ST-001", title: "x" }, { ...OUT, full: false });
  assert.match(p, /### verify – test: 2 files red\n\n```\nFAIL src\/a\.test\.mjs/);
  const f = implementPrompt(findings, { id: "ST-001", title: "x" }, { ...OUT, full: false });
  assert.match(f, /\*\*CR-1\*\* \(major\) `src\/helper\.ts:3` – The name says nothing\./);
  assert.match(f, /\*\*CR-2\*\* \(blocker · merge-blocker: security · still open\)/);
  assert.match(f, /A finding with a merge-blocker tag is never `skipped`/);
  const c = implementPrompt(conflict, { id: "ST-001", title: "x" }, { ...OUT, full: false });
  assert.match(c, /- src\/a\.ts\n- src\/b\.ts/);
  assert.match(c, /finish the merge with `git commit --no-edit`/);
  assert.match(c, /Do not abort the merge\./);
  assert.match(c, /does not apply to this one commit/);
});

test("prompt: without a session every order gets the full prompt, state and detail included", () => {
  const order = { kind: "gates", failed: [{ name: "verify", ok: false, summary: "red", excerpt: "boom" }] };
  assert.equal(isFullPrompt(order, false), true);
  for (const kind of ["build", "resume", "answers"]) assert.equal(isFullPrompt({ kind }, true), true, kind);
  const p = implementPrompt(order, facts(), { ...OUT, full: true });
  assert.deepEqual(sections(p), ["Task", "Rules", "Context pack", "Files", "State of the branch", "What the checks found", "Output"]);
  assert.throws(() => implementPrompt(order, { id: "ST-001", title: "x" }, { ...OUT, full: true }), /a full prompt needs/);
});

test("prompt: a review has task, rules, pack, state, diff and output; a re-review adds the earlier findings and the builder's say", () => {
  const first = reviewPrompt("code-reviewer", facts({ rules: "REVIEW RULES" }), { harness: "claude", schema: REVIEW_SCHEMA, previous: [] });
  assert.deepEqual(sections(first), ["Task", "Rules", "Context pack", "State of the branch", "Diff against staffellauf/2026-12-15", "Output"]);
  assert.match(first, /Review story ST-001 – extract helper as the code reviewer/);
  assert.match(first, /```diff\ndiff --git a\/x b\/x\n\+line\n```/);

  const previous = [
    { finding: FINDING({ id: "CR-1" }), says: { action: "fixed", note: "renamed" } },
    { finding: FINDING({ id: "CR-2", severity: "blocker" }), says: null },
  ];
  const again = reviewPrompt("acceptance-tester", facts(), { harness: "claude", schema: REVIEW_SCHEMA, previous });
  assert.deepEqual(sections(again), ["Task", "Rules", "Context pack", "State of the branch", "Diff against staffellauf/2026-12-15", "Earlier findings", "Output"]);
  assert.match(again, /Re-review story ST-001/);
  assert.match(again, /The builder says: fixed – renamed/);
  assert.match(again, /The builder says: nothing \(not reported\)/);
});

test("prompt: a diff over the limit is its summary and the command; a short one is whole", () => {
  assert.equal(chooseDiff("x".repeat(MAX_DIFF), "s", "cmd").kind, "full");
  const big = chooseDiff("x".repeat(MAX_DIFF + 1), " a | 3 +++", "git diff abc HEAD -- .");
  assert.deepEqual(big, { kind: "stat", stat: " a | 3 +++", command: "git diff abc HEAD -- ." });
  const text = diffPart("main", big);
  assert.match(text, /too long to include/);
  assert.match(text, / a \| 3 \+\+\+/);
  assert.match(text, /`git diff abc HEAD -- \.`/);
  assert.match(diffPart("main", { kind: "full", text: "" }), /no change against the base/);
});

test("prompt: a fence is longer than any backticks inside; at most 80 files are named", () => {
  assert.equal(fence("a ``` b", "diff"), "````diff\na ``` b\n````");
  assert.equal(fence("plain"), "```\nplain\n```");
  const many = Array.from({ length: MAX_FILES + 5 }, (_, i) => `src/f${String(i).padStart(3, "0")}.ts`);
  const part = filesPart(many, []);
  assert.equal((part.match(/^- src\//gm) ?? []).length, MAX_FILES);
  assert.match(part, /- … 5 more/);
  assert.match(filesPart([], []), /No existing file is named/);
});

test("prompt: OpenCode gets the schema in the prompt, Claude does not; both say what each field means", () => {
  const opencode = outputPart("implement", "opencode", IMPLEMENT_SCHEMA);
  const claude = outputPart("implement", "claude", IMPLEMENT_SCHEMA);
  assert.match(opencode, /must match this schema exactly/);
  assert.match(opencode, /"additionalProperties": false/);
  assert.doesNotMatch(claude, /schema/);
  for (const text of [opencode, claude]) {
    for (const field of Object.keys(IMPLEMENT_SCHEMA.properties)) assert.ok(text.includes(`\`${field}\``), `implement field ${field}`);
  }
  for (const agent of ["code-reviewer", "acceptance-tester"]) {
    const text = outputPart(agent, "claude", REVIEW_SCHEMA);
    for (const field of Object.keys(REVIEW_SCHEMA.properties)) assert.ok(text.includes(`\`${field}\``), `${agent} field ${field}`);
  }
  assert.match(retryPrompt(["a is missing", "b is wrong"]), /- a is missing\n- b is wrong/);
});

test("prompt: parts are text in, text out – empty input gives the empty case, not a crash", () => {
  assert.equal(detailPart({ kind: "build" }), "");
  assert.equal(detailPart({ kind: "resume" }), "");
  assert.equal(previousPart([]), "");
  assert.match(statePart("main", "", ""), /No commit on the branch yet[^]*working tree is clean/);
  assert.match(taskPart("build", { id: "ST-9", title: "t" }), /ST-9 – t/);
  assert.match(contextPart("PACK"), /^## Context pack\n\nPACK\n$/);
});

// --------------------------------------------------------------------------
// The rules of the builder
// --------------------------------------------------------------------------
const paragraph = (text, start) => {
  const rows = text.split("\n");
  const i = rows.findIndex((l) => l.startsWith(start));
  assert.ok(i >= 0, `no paragraph "${start}"`);
  let j = i;
  while (j < rows.length && rows[j] !== "") j += 1;
  return rows.slice(i, j).join("\n");
};

test("build.md: the two paragraphs are those of WORKER.md – except the one clause that names a worker script", () => {
  const worker = read(".claude/skills/implement/WORKER.md");
  const build = loadRules("build");
  const defaults = paragraph(worker, "**A technical detail is decided with a default");
  const blockers = paragraph(worker, "**A merge blocker is neither a default nor a question.**");
  assert.ok(build.includes(defaults), "the paragraph on defaults is word for word the worker's");
  // The builder runs no `worker.ts`; the plan's acceptance criterion forbids naming it, so this one clause is the only difference.
  const clause = ",\nand `worker.ts report` refuses a decision or skipped finding that carries one.";
  assert.ok(blockers.includes(clause), "WORKER.md still has the clause this test drops");
  assert.ok(build.includes(blockers.replace(clause, ".")), "the paragraph on merge blockers is the worker's without that clause");
});

test("build.md: BACKLOG.md and DONE.md are generated – not committed, not reset, not edited, and the clean tree leaves them out", () => {
  const build = loadRules("build").replace(/\s+/g, " ");
  assert.match(build, /`docs\/stories\/BACKLOG\.md` and `DONE\.md` are generated: a hook writes them again whenever you tick a box/);
  assert.match(build, /Do not commit them, do not reset them, do not edit them – the orchestrator puts them back/);
  assert.match(build, /working tree clean – except for those two files/);
});

test("build.md: the builder runs no gate – the orchestrator does", () => {
  const build = loadRules("build").replace(/\s+/g, " ");
  assert.ok(build.includes("Do not run `verify.ts`, the whole test suite or the browser tests"));
  assert.match(build, /the orchestrator runs them as a gate after every pass/);
  assert.match(build, /tick it and name it in `criteria` with a `note` – the gate proves it/);
});

test("build.md: the rules the plan lists, and no script of the marathon", () => {
  const build = loadRules("build");
  for (const rule of [/`tdd`/, /exactly as the\s+context pack lists/, /characterization test first/, /plain titles, \*\*never\*\* `ST-NNN: …`/, /One commit per scenario/, /Stage files by name/, /`- \[x\]`/, /No push, no branch switch/]) assert.match(build, rule);
  for (const path of [".claude/", ".opencode/", "CONTEXT.md", "docs/adr/", "docs/stories/OPEN_QUESTIONS.md", "AGENTS.md", "CLAUDE.md"]) assert.ok(build.includes(path), path);
  assert.doesNotMatch(build, /worker\.ts|story-metrics\.ts|story-status\.ts/);
  assert.doesNotMatch(loadRules("review"), /worker\.ts|story-metrics\.ts/);
  assert.match(loadRules("review"), /read-only job/);
});

// --------------------------------------------------------------------------
// gatherFacts and the first prompt, in a real worktree
// --------------------------------------------------------------------------
test("the first implement prompt holds the story, the exact test titles and the files – and no marathon script", () => {
  const s = setup();
  const g = gatherFacts({ worktree: s.wt, story: s.story, base: s.state.integrationBranch, rules: "build", diff: false });
  assert.ok(g.ok, g.detail);
  assert.deepEqual(g.facts.touched, ["src/order.ts"]);
  const prompt = implementPrompt(s.story.order, g.facts, { harness: "opencode", schema: IMPLEMENT_SCHEMA, full: true });
  assert.match(prompt, /Build story ST-001 – extract helper/);
  assert.match(prompt, /## Acceptance checklist/);
  assert.match(prompt, /- \[ \] The helper is extracted/);
  assert.match(prompt, /- src\/order\.ts/);
  assert.match(prompt, /No push, no branch switch/);
  assert.match(prompt, /must match this schema exactly/);
  assert.doesNotMatch(prompt, /worker\.ts|story-metrics\.ts/);
});

test("the exact test titles of a domain story are in the pack", () => {
  const s = setup();
  write(s.wt, "docs/stories/ST-001-extract-helper.md", [
    "---", "id: ST-001", "title: extract helper", "type: domain", "priority: should", "status: in-progress", "risk: low", "aggregate: AGG-Order", "command: CMD-PlaceOrder", "---", "",
    "## Story", "x", "", "## Acceptance Criteria", "", "```gherkin", "Scenario: Order is placed", "  Given a cart", "  When it is ordered", "  Then it exists", "```", "",
  ].join("\n"));
  const g = gatherFacts({ worktree: s.wt, story: { ...s.story, type: "domain" }, base: s.state.integrationBranch, rules: "build", diff: false });
  assert.ok(g.ok, g.detail);
  assert.match(g.facts.contextPack, /`ST-001: Order is placed`/);
});

test("gatherFacts for a re-review: the changes since the last review, without reviews and metrics – and none after a rebase or a merge", () => {
  const s = setup();
  const base = s.state.integrationBranch;
  const facts = (since) => gatherFacts({ worktree: s.wt, story: s.story, base, rules: "review", diff: true, since });
  commit(s.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: helper");
  const reviewed1 = sh(s.wt, "rev-parse", "HEAD");
  assert.equal(facts(null).facts.fixDiff, undefined, "a first review has none");

  commit(s.wt, "src/helper.ts", "export const helper = 2;\n", "ST-001: fix");
  write(s.wt, "docs/reviews/ST-001-code-review.md", "review\n");
  sh(s.wt, "add", "-A");
  sh(s.wt, "commit", "-q", "-m", "ST-001: review round 1");
  const after = facts(reviewed1);
  assert.ok(after.ok, after.detail);
  assert.match(after.facts.fixDiff, /-export const helper = 1;\n\+export const helper = 2;/);
  assert.doesNotMatch(after.facts.fixDiff, /docs\/reviews/);
  assert.match(after.facts.diff.text, /\+export const helper = 2;/, "the whole diff is there as well");

  // A merge commit between the two: no section.
  const reviewed2 = sh(s.wt, "rev-parse", "HEAD");
  sh(s.wt, "checkout", "-q", "-b", "side", reviewed2);
  commit(s.wt, "src/side.ts", "export const side = 1;\n", "side work");
  sh(s.wt, "checkout", "-q", "st-001-extract-helper");
  commit(s.wt, "src/main-side.ts", "export const mainSide = 1;\n", "ST-001: more");
  sh(s.wt, "merge", "-q", "--no-edit", "side");
  assert.equal(facts(reviewed2).facts.fixDiff, undefined, "a merge commit lies between them");

  // A rebase: the reviewed commit is no ancestor of HEAD any more.
  const sha = sh(s.wt, "rev-parse", "HEAD");
  commit(s.dir, "base-news.txt", "news\n", "news on main");
  sh(s.wt, "rebase", "-q", "main");
  assert.notEqual(sh(s.wt, "rev-parse", "HEAD"), sha);
  assert.equal(facts(sha).facts.fixDiff, undefined, "the reviewed commit is gone after a rebase");

  assert.equal(facts("0000000000000000000000000000000000000000").facts.fixDiff, undefined, "a commit that does not exist");
});

test("gatherFacts for a review: the diff against the merge base, without reviews and metrics", () => {
  const s = setup();
  commit(s.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: helper");
  write(s.wt, "docs/reviews/ST-001-code-review.md", "review\n");
  write(s.wt, "docs/stories/metrics/ST-001.json", "{}\n");
  sh(s.wt, "add", "-A");
  sh(s.wt, "commit", "-q", "-m", "ST-001: review round 1");
  const g = gatherFacts({ worktree: s.wt, story: s.story, base: s.state.integrationBranch, rules: "review", diff: true });
  assert.ok(g.ok, g.detail);
  assert.equal(g.facts.diff.kind, "full");
  assert.match(g.facts.diff.text, /src\/helper\.ts/);
  assert.doesNotMatch(g.facts.diff.text, /docs\/reviews|docs\/stories\/metrics/);
  assert.match(g.facts.log, /ST-001: helper/);
  assert.deepEqual(g.facts.touched, []);

  const none = gatherFacts({ worktree: join(s.scratch, "nowhere"), story: s.story, base: s.state.integrationBranch, rules: "review", diff: true });
  assert.equal(none.ok, false);
  assert.match(none.detail, /context pack/);
});

// --------------------------------------------------------------------------
// runStep – implement
// --------------------------------------------------------------------------
test("runStep: a good answer is a result, with the step file, the record and the request the plan describes", async () => {
  const s = setup({ limits: { stepTimeoutMinutes: 7 } });
  const config = cfg({ implement: { opencode: { model: "prov/model", effort: "high" }, claude: null } });
  const adapter = createFakeHarness([(request) => {
    commit(request.cwd, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
    return ok(implemented(), { session: "ses_build", usage: { input: 1000, output: 200, costUsd: 0.5 }, denials: ["rm -rf /"] });
  }]);
  const { deps: d } = deps({ ...s, config }, adapter);
  const result = await runStep({ ...d, config }, job(s));

  assert.equal(result.kind, "implemented");
  assert.equal(result.session, "ses_build");
  assert.equal(result.output.result, "ready");
  assert.deepEqual(result.denials, ["rm -rf /"]);
  assert.deepEqual(result.notes, []);
  assert.equal(adapter.calls.length, 1);
  const call = adapter.calls[0];
  assert.equal(call.agent, "story-builder");
  assert.equal(call.step, "implement");
  assert.equal(call.story, "ST-001");
  assert.equal(call.cwd, s.wt);
  assert.equal(call.session, null);
  assert.deepEqual(call.model, { model: "prov/model", effort: "high" });
  assert.equal(call.timeoutMs, 7 * 60_000);
  assert.equal(call.budgetUsd, null);
  assert.deepEqual(call.schema, IMPLEMENT_SCHEMA);
  assert.deepEqual(call.env, { KATASTER_ORCHESTRATED: "1", KATASTER_RUN: s.state.run, KATASTER_STORY: "ST-001", KATASTER_SLOT: "2" });
  assert.match(call.prompt, /Build story ST-001/);

  const r = result.record;
  assert.deepEqual({ step: r.step, n: r.n, round: r.round, harness: r.harness, session: r.session, model: r.model, result: r.result }, {
    step: "implement", n: 1, round: 0, harness: "opencode", session: "ses_build", model: "prov/model", result: "ready",
  });
  assert.deepEqual(r.usage, { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, costUsd: 0.5 });
  assert.ok(r.ms >= 1000);

  assert.deepEqual(stepFiles(s), ["st-001-01-implement.json"]);
  const file = readStep(result.file);
  assert.equal(file.story, "ST-001");
  assert.equal(file.prompt, call.prompt);
  assert.equal(file.raw.length, 1);
  assert.equal(file.raw[0].reply.session, "ses_build");
  assert.equal(file.output.result, "ready");
  assert.deepEqual(file.errors, []);
  assert.equal(file.record.result, "ready");
  assert.match(readFileSync(join(s.store.dir, "log.jsonl"), "utf8"), /"type":"step-start"[^]*"type":"step"/);
});

test("runStep: the step number counts up and a builder session is continued with the short prompt", async () => {
  const base = setup();
  const record = { step: "implement", n: 4, round: 1, harness: "opencode", session: "ses_old", model: null, startedAt: NOW.toISOString(), ms: 1, usage: null, result: "ready" };
  const s = withStory(base, { builderSession: "ses_old", fixRounds: 1, order: { kind: "gates", failed: [{ name: "verify", ok: false, summary: "test: red", excerpt: "boom" }] }, steps: [record] });
  const adapter = createFakeHarness([() => ok(implemented(), { session: "ses_old" })]);
  const { deps: d } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(adapter.calls[0].session, "ses_old");
  assert.deepEqual(sections(adapter.calls[0].prompt), ["Task", "What the checks found", "Output"]);
  assert.equal(result.record.n, 5);
  assert.equal(result.record.round, 1);
  assert.deepEqual(stepFiles(s), ["st-001-05-implement.json"]);
});

test("runStep: an invalid answer gets exactly one retry, in the same session, with the list of what is wrong", async () => {
  const s = setup();
  const adapter = createFakeHarness([
    () => ok({ result: "ready" }, { session: "ses_1" }),
    () => ok(implemented(), { session: "ses_1" }),
  ]);
  const { deps: d } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(adapter.calls.length, 2);
  assert.equal(adapter.calls[1].session, "ses_1", "the same session");
  assert.match(adapter.calls[1].prompt, /does not meet the requirements/);
  assert.match(adapter.calls[1].prompt, /required field 'summary' is missing/);
  assert.doesNotMatch(adapter.calls[1].prompt, /Context pack/);
  const file = readStep(result.file);
  assert.equal(file.raw.length, 2);
  assert.ok(file.raw[0].errors.length);
  assert.deepEqual(file.raw[1].errors, []);
});

test("runStep: no JSON twice is `invalid-output`, with both answers in the step file – the story is blocked, nothing else is", async () => {
  const s = setup();
  const adapter = createFakeHarness([() => ok(undefined, { text: "I did it." }), () => ok(implemented({ result: "blocked" }))]);
  const { deps: d } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.equal(result.kind, "failed");
  assert.equal(result.failure, "invalid-output");
  assert.match(result.detail, /result is blocked: name the question/);
  assert.equal(adapter.calls.length, 2, "one retry, no more");
  assert.equal(result.record.result, "invalid-output");
  const file = readStep(result.file);
  assert.equal(file.raw[0].reply.text, "I did it.");
  assert.equal(file.output, undefined);
  assert.match(file.errors[0], /result is blocked/);
});

test("runStep: blocked with a question is a result, not an error", async () => {
  const s = setup();
  const adapter = createFakeHarness([() => ok(implemented({ result: "blocked", questions: [question()] }))]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(result.output.result, "blocked");
  assert.equal(result.record.result, "blocked");
});

test("runStep: auth stops the run and blocks no story; the step file says why", async () => {
  const s = setup();
  const adapter = createFakeHarness([() => failure("auth", "401 provider.auth")]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "stop");
  assert.equal(result.reason, "harness-unavailable");
  assert.match(result.detail, /401/);
  assert.equal(adapter.calls.length, 1, "no second try");
  assert.equal(result.record.result, "stopped: harness-unavailable");
});

test("runStep: budget and an interrupt stop the run; the story stays where it is", async () => {
  const s = setup();
  const a = await runStep(deps(s, createFakeHarness([() => failure("budget", "out of money")])).deps, job(s));
  assert.deepEqual([a.kind, a.reason], ["stop", "budget"]);
  const b = await runStep(deps(s, createFakeHarness([() => failure("aborted", "interrupted")])).deps, job(s));
  assert.deepEqual([b.kind, b.reason], ["stop", "interrupted"]);

  const controller = new AbortController();
  controller.abort();
  const adapter = createFakeHarness([() => ok(implemented())]);
  const c = await runStep({ ...deps(s, adapter).deps, signal: controller.signal }, job(s));
  assert.deepEqual([c.kind, c.reason], ["stop", "interrupted"]);
  assert.equal(adapter.calls.length, 0, "an aborted run starts no call");
});

test("runStep: the budget left is passed to the harness", async () => {
  const base = setup({ limits: { budgetUsd: 10 } });
  const spent = { step: "implement", n: 1, round: 0, harness: "opencode", session: "x", model: null, startedAt: NOW.toISOString(), ms: 1, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 3.25 }, result: "ready" };
  const s = withStory(base, { steps: [spent] });
  const adapter = createFakeHarness([() => ok(implemented())]);
  await runStep(deps(s, adapter).deps, job(s));
  assert.equal(adapter.calls[0].budgetUsd, 6.75);
});

test("runStep: a rate limit waits and is no attempt – the hint first, else 1, 2, 4 minutes", async () => {
  const s = setup();
  const adapter = createFakeHarness([
    () => failure("rate-limit", "429", { retryAfterMs: 90_000 }),
    () => failure("rate-limit", "429"),
    () => failure("rate-limit", "429"),
    () => failure("timeout", "slow"),
    () => ok(implemented()),
  ]);
  const { deps: d, slept } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.equal(result.kind, "implemented");
  assert.deepEqual(slept, [90_000, 60_000, 120_000]);
  assert.equal(adapter.calls.length, 5);
  // the rate limits did not count: the timeout was the first failed attempt, so one more try was left
  assert.equal(adapter.calls[3].prompt === adapter.calls[2].prompt, true);
});

test("runStep: a rate limit that outlasts rateLimitWaitMinutes stops the run – the last wait is cut to what is left", async () => {
  const s = setup({ limits: { rateLimitWaitMinutes: 4 } });
  const adapter = createFakeHarness(Array.from({ length: 6 }, () => () => failure("rate-limit", "429")));
  const { deps: d, slept } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.deepEqual(slept, [60_000, 120_000, 60_000], "1 + 2 + the 1 minute that is left of 4");
  assert.equal(result.kind, "stop");
  assert.equal(result.reason, "harness-unavailable");
  assert.match(result.detail, /rate limit/);
  assert.equal(adapter.calls.length, 4);
});

test("runStep: with no wait for usage limits, a hint longer than the time left stops the run at once", async () => {
  const s = setup({ limits: { rateLimitWaitMinutes: 5, usageLimitWaitMinutes: 0 } });
  const adapter = createFakeHarness([() => failure("rate-limit", "429", { retryAfterMs: 20 * 60_000 })]);
  const { deps: d, slept } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.deepEqual(slept, []);
  assert.deepEqual([result.kind, result.reason], ["stop", "harness-unavailable"]);
  assert.match(result.detail, /usage limit until .* limits\.usageLimitWaitMinutes is 0/);
});

test("runStep: a wait that is interrupted ends in `interrupted`", async () => {
  const s = setup();
  const controller = new AbortController();
  const adapter = createFakeHarness([() => failure("rate-limit", "429"), () => ok(implemented())]);
  const { deps: d } = deps(s, adapter);
  const result = await runStep({ ...d, signal: controller.signal, sleep: async () => controller.abort() }, job(s));
  assert.deepEqual([result.kind, result.reason], ["stop", "interrupted"]);
  assert.equal(adapter.calls.length, 1);
});

test("runStep: a provider that is down is waited for like a rate limit, and the same session goes on", async () => {
  const s = setup();
  const down = (session) => () => failure("unavailable", "provider.internal: server_error", { session });
  const adapter = createFakeHarness([down(null), down("ses_1"), down("ses_1"), () => failure("timeout", "slow"), () => ok(implemented())]);
  const { deps: d, slept } = deps(s, adapter);
  const said = [];
  const result = await runStep({ ...d, say: (l) => said.push(l) }, job(s));
  assert.equal(result.kind, "implemented", "no outage counted as an attempt: the timeout had its second try");
  assert.deepEqual(slept, [60_000, 120_000, 240_000]);
  const [first, second, third, fourth] = adapter.calls;
  assert.deepEqual([second.session, second.prompt], [null, first.prompt], "no session has the prompt yet: it is sent again");
  assert.deepEqual([third.session, third.prompt], ["ses_1", continuePrompt()]);
  assert.deepEqual([fourth.session, fourth.prompt], ["ses_1", continuePrompt()]);
  assert.match(said[0], /ST-001: the model provider is unavailable – waiting 1 min \(provider\.internal/);
});

test("runStep: when the session is gone after an outage, the new one is told that there is work in the tree", async () => {
  const s = setup();
  const adapter = createFakeHarness([
    () => failure("unavailable", "503", { session: "ses_1" }), () => failure("session-not-found", "404", { session: "ses_1" }), () => ok(implemented()),
  ]);
  assert.equal((await runStep(deps(s, adapter).deps, job(s))).kind, "implemented");
  assert.equal(adapter.calls[2].session, null);
  assert.match(adapter.calls[2].prompt, /an earlier pass was cut off/);
});

test("runStep: an outage that outlasts rateLimitWaitMinutes stops the run and says why", async () => {
  const s = setup({ limits: { rateLimitWaitMinutes: 3 } });
  const adapter = createFakeHarness(Array.from({ length: 4 }, () => () => failure("unavailable", "provider.internal: server_error", { session: "ses_1" })));
  const { deps: d, slept } = deps(s, adapter);
  const result = await runStep(d, job(s));
  assert.deepEqual(slept, [60_000, 120_000]);
  assert.deepEqual([result.kind, result.reason], ["stop", "harness-unavailable"]);
  assert.equal(result.detail, "the model provider is unavailable: waited 3 min of 3, and the harness still says provider.internal: server_error");
});

test("runStep: a session that is gone is replaced at once by a new one with the full prompt – no attempt used", async () => {
  const base = setup();
  const s = withStory(base, { builderSession: "ses_gone", order: { kind: "findings", findings: [FINDING({ id: "CR-1" })] }, fixRounds: 1 });
  const adapter = createFakeHarness([
    () => failure("session-not-found", "404"),
    (request) => ok(implemented({ resolved: [{ id: "CR-1", action: "fixed", note: "" }] }), { session: "ses_new" }),
  ]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(result.session, "ses_new");
  assert.equal(adapter.calls[0].session, "ses_gone");
  assert.deepEqual(sections(adapter.calls[0].prompt), ["Task", "Findings to fix", "Output"]);
  assert.equal(adapter.calls[1].session, null);
  assert.deepEqual(sections(adapter.calls[1].prompt), ["Task", "Rules", "Context pack", "Files", "State of the branch", "Findings to fix", "Output"]);
  // and it still has a try left: a timeout and then success
  const again = withStory(base, { builderSession: "ses_gone", order: { kind: "resume" } });
  const adapter2 = createFakeHarness([() => failure("session-not-found"), () => failure("timeout", "slow"), () => ok(implemented())]);
  assert.equal((await runStep(deps(again, adapter2).deps, job(again))).kind, "implemented");
});

test("runStep: a timeout or crash gets one more try – `build` as `resume` in a new session – then `step-failed`", async () => {
  const base = setup();
  const s = withStory(base, { builderSession: "ses_1", order: { kind: "build" } });
  const adapter = createFakeHarness([
    () => failure("timeout", "no answer in 60 min", { session: "ses_1" }),
    () => ok(implemented()),
  ]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(adapter.calls[1].session, null, "a new session");
  assert.match(adapter.calls[1].prompt, /Continue story ST-001 – extract helper: an earlier pass was cut off/);
  assert.deepEqual(sections(adapter.calls[1].prompt), ["Task", "Rules", "Context pack", "Files", "State of the branch", "Output"]);

  const twice = createFakeHarness([() => failure("crash", "boom"), () => failure("timeout", "slow")]);
  const failed = await runStep(deps(base, twice).deps, job(base));
  assert.equal(failed.kind, "failed");
  assert.equal(failed.failure, "step-failed");
  assert.match(failed.detail, /timeout: slow/);
  assert.equal(twice.calls.length, 2);
  assert.equal(failed.record.result, "step-failed");
  assert.equal(readStep(failed.file).raw.length, 2);
});

test("runStep: a crash in a findings, gates or answers order keeps the order – a new session with the full prompt, so nothing asked is lost", async () => {
  const base = setup();
  const orders = [
    [{ kind: "findings", findings: [FINDING({ id: "CR-1" })] }, /## Findings to fix/, { resolved: [{ id: "CR-1", action: "fixed", note: "" }] }],
    [{ kind: "gates", failed: [{ name: "verify", ok: false, summary: "test red", excerpt: "FAIL order" }] }, /FAIL order/, {}],
    [{ kind: "answers", answers: [{ id: "Q-001", question: "Which rounding?", answer: "Round up" }] }, /Round up/, {}],
  ];
  for (const [order, asked, over] of orders) {
    const s = withStory(base, { builderSession: "ses_1", order, fixRounds: 1 });
    const adapter = createFakeHarness([() => failure("crash", "boom", { session: "ses_1" }), () => ok(implemented(over))]);
    const result = await runStep(deps(s, adapter).deps, job(s));
    assert.equal(result.kind, "implemented", order.kind);
    assert.equal(adapter.calls.length, 2, `${order.kind}: the answer to the order needs no retry`);
    assert.equal(adapter.calls[1].session, null, order.kind);
    assert.match(adapter.calls[1].prompt, asked, order.kind);
    assert.doesNotMatch(adapter.calls[1].prompt, /an earlier pass was cut off/, order.kind);
    assert.ok(sections(adapter.calls[1].prompt).includes("Rules"), `${order.kind}: the full prompt`);
  }
});

test("runStep: a crash during a conflict order leaves it a conflict – a new session, the full prompt with the files and what to do", async () => {
  const base = setup();
  const s = withStory(base, { builderSession: "ses_1", order: { kind: "conflict", files: ["src/a.ts", "src/b.ts"] }, fixRounds: 1 });
  const adapter = createFakeHarness([() => failure("timeout", "no answer", { session: "ses_1" }), () => ok(implemented())]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.equal(adapter.calls[1].session, null, "a new session");
  assert.match(adapter.calls[1].prompt, /Resolve the merge conflict of story ST-001/);
  assert.doesNotMatch(adapter.calls[1].prompt, /an earlier pass was cut off/);
  assert.match(adapter.calls[1].prompt, /- src\/a\.ts\n- src\/b\.ts/);
  assert.match(adapter.calls[1].prompt, /git commit --no-edit/);
  assert.deepEqual(sections(adapter.calls[1].prompt), ["Task", "Rules", "Context pack", "Files", "State of the branch", "Merge conflict", "Output"]);
});

test("runStep: an adapter that throws is a crash, not an exception", async () => {
  const s = setup();
  const adapter = createFakeHarness([() => { throw new Error("socket hang up"); }, () => ok(implemented())]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.match(readStep(result.file).raw[0].reply.detail, /the adapter threw: socket hang up/);
});

test("runStep: usage and cost of every attempt add up in the record", async () => {
  const s = setup();
  const adapter = createFakeHarness([
    () => failure("crash", "x", { usage: { input: 10, output: 1, costUsd: 0.1 } }),
    () => ok({ result: "ready" }, { usage: { input: 20, output: 2, costUsd: 0.2 } }),
    () => ok(implemented(), { usage: { input: 30, output: 3, costUsd: null } }),
  ]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.deepEqual(result.record.usage, { input: 60, output: 6, cacheRead: 0, cacheWrite: 0, costUsd: 0.30000000000000004 });
});

test("runStep: a story without a worktree fails before the harness is called", async () => {
  const base = setup();
  const s = withStory(base, { worktree: null });
  const adapter = createFakeHarness([() => ok(implemented())]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "failed");
  assert.match(result.detail, /no worktree/);
  assert.equal(adapter.calls.length, 0);
});

test("runStep: a context pack that cannot be made fails the step, naming the reason", async () => {
  const s = setup();
  rmFile(join(s.wt, "docs/stories/ST-001-extract-helper.md"));
  const adapter = createFakeHarness([() => ok(implemented())]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "failed");
  assert.equal(result.failure, "step-failed");
  assert.match(result.detail, /context pack/);
  assert.equal(adapter.calls.length, 0);
});
function rmFile(path) {
  spawnSync("rm", ["-f", path]);
}

// --------------------------------------------------------------------------
// runStep – review
// --------------------------------------------------------------------------
const reviewing = (base, change = {}) => withStory(base, { phase: "reviewing", pendingReviewers: ["code-reviewer", "acceptance-tester"], ...change });

test("runStep: a review gets a new session, its own agent and the diff; the result carries the checked verdict", async () => {
  const base = setup();
  commit(base.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
  const s = reviewing(base);
  const adapter = createFakeHarness([() => ok(reviewed({ verdict: "fix", findings: [finding({ severity: "minor", mergeBlocker: "privacy", fixNow: true })] }), { session: "ses_review" })]);
  const result = await runStep(deps(s, adapter).deps, job(s, { step: "code-reviewer", round: 1 }));
  assert.equal(result.kind, "reviewed");
  assert.equal(result.agent, "code-reviewer");
  assert.equal(result.session, "ses_review");
  assert.equal(result.output.findings[0].severity, "blocker", "normalised");
  assert.equal(result.output.findings[0].fixNow, false);
  const call = adapter.calls[0];
  assert.equal(call.agent, "code-reviewer");
  assert.equal(call.session, null);
  assert.deepEqual(call.schema, REVIEW_SCHEMA);
  assert.deepEqual(sections(call.prompt).slice(0, 5), ["Task", "Rules", "Context pack", "State of the branch", `Diff against ${s.state.integrationBranch}`]);
  assert.match(call.prompt, /src\/helper\.ts/);
  assert.equal(result.record.step, "code-reviewer");
  assert.equal(result.record.round, 1);
  assert.equal(result.record.result, "fix");
  assert.deepEqual(stepFiles(s), ["st-001-01-code-reviewer.json"]);
});

test("runStep: a re-review gets the earlier findings with the builder's say and has to name them", async () => {
  const base = setup();
  commit(base.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
  const old = FINDING({ id: "CR-1", severity: "blocker", mergeBlocker: "security" });
  const s = reviewing(base, { reviews: [{ agent: "code-reviewer", round: 1, at: "t", verdict: "fix", findings: [old], questions: [] }] });
  const adapter = createFakeHarness([
    () => ok(reviewed()),
    () => ok(reviewed({ previous: [{ id: "CR-1", state: "fixed" }] })),
  ]);
  const result = await runStep(deps(s, adapter).deps, job(s, { step: "code-reviewer", round: 2, resolved: [{ id: "CR-1", action: "fixed", note: "escaped the input" }] }));
  assert.equal(result.kind, "reviewed");
  assert.match(adapter.calls[0].prompt, /Re-review story ST-001/);
  assert.match(adapter.calls[0].prompt, /\*\*CR-1\*\* \(blocker · merge-blocker: security\)/);
  assert.match(adapter.calls[0].prompt, /The builder says: fixed – escaped the input/);
  assert.match(adapter.calls[1].prompt, /previous must name exactly the earlier findings \(CR-1\)/, "the first answer left previous empty – one retry");
  assert.equal(result.output.previous[0].id, "CR-1");
});

test("runStep: a reviewer that committed fails the step – the work is not the reviewer's to change", async () => {
  const base = setup();
  commit(base.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
  const s = reviewing(base);
  const adapter = createFakeHarness([(request) => {
    commit(request.cwd, "src/helper.ts", "export const helper = 2;\n", "fix it myself");
    return ok(reviewed());
  }]);
  const result = await runStep(deps(s, adapter).deps, job(s, { step: "acceptance-tester", round: 1 }));
  assert.equal(result.kind, "failed");
  assert.equal(result.failure, "step-failed");
  assert.equal(result.detail, "reviewer committed");
  assert.match(result.notes.join("\n"), /acceptance-tester committed to the story branch/);
});

test("runStep: what a reviewer leaves in the tree is stashed, with a line in the notes; metrics stay", async () => {
  const base = setup();
  commit(base.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
  const s = reviewing(base);
  const adapter = createFakeHarness([(request) => {
    write(request.cwd, "src/helper.ts", "export const helper = 99;\n");
    write(request.cwd, "notes.txt", "my notes\n");
    write(request.cwd, "docs/stories/metrics/ST-001.json", "{}\n");
    return ok(reviewed());
  }]);
  const result = await runStep(deps(s, adapter).deps, job(s, { step: "code-reviewer", round: 1 }));
  assert.equal(result.kind, "reviewed");
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /code-reviewer left 2 uncommitted paths \(stashed\): src\/helper\.ts, notes\.txt/);
  assert.equal(readFileSync(join(s.wt, "src/helper.ts"), "utf8"), "export const helper = 1;\n");
  assert.ok(!existsSync(join(s.wt, "notes.txt")));
  assert.ok(existsSync(join(s.wt, "docs/stories/metrics/ST-001.json")), "the orchestrator's own metrics are not a reviewer's work");
  assert.match(sh(s.wt, "stash", "list"), new RegExp(`kataster ${s.state.run} ST-001 code-reviewer`));
});

test("runStep: a builder step is not checked for HEAD or the tree – it is meant to commit", async () => {
  const s = setup();
  const adapter = createFakeHarness([(request) => {
    commit(request.cwd, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
    write(request.cwd, "leftover.txt", "x\n");
    return ok(implemented());
  }]);
  const result = await runStep(deps(s, adapter).deps, job(s));
  assert.equal(result.kind, "implemented");
  assert.deepEqual(result.notes, []);
  assert.ok(existsSync(join(s.wt, "leftover.txt")));
});

test("runStep: a review that times out is started again from scratch, and twice is `step-failed`", async () => {
  const base = setup();
  commit(base.wt, "src/helper.ts", "export const helper = 1;\n", "ST-001: extract helper");
  const s = reviewing(base);
  const adapter = createFakeHarness([() => failure("timeout", "slow"), () => ok(reviewed())]);
  const result = await runStep(deps(s, adapter).deps, job(s, { step: "code-reviewer", round: 1 }));
  assert.equal(result.kind, "reviewed");
  assert.equal(adapter.calls[1].prompt, adapter.calls[0].prompt, "the same review prompt");
  assert.equal(adapter.calls[1].session, null);

  const bad = createFakeHarness([() => failure("crash", "a"), () => failure("crash", "b")]);
  const failed = await runStep(deps(s, bad).deps, job(s, { step: "code-reviewer", round: 1 }));
  assert.deepEqual([failed.kind, failed.failure], ["failed", "step-failed"]);
});
