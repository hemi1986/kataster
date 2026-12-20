import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_ORCHESTRATOR_CONFIG, limitsErrors, loadOrchestratorConfig } from "../.claude/orchestrator/config.ts";
import { newStory, transition } from "../.claude/orchestrator/machine.ts";
import { earlierFindings, openStore, readDriver, runStateErrors, StoreError, takeDriver } from "../.claude/orchestrator/store.ts";
import * as marathon from "../.claude/lib/marathon.ts";
import * as stateFile from "../.claude/lib/state-file.ts";

const here = dirname(fileURLToPath(import.meta.url));
const claudeDir = resolve(here, "..", ".claude");
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = join(claudeDir, "node_modules", "yaml");
const NOW = "2026-12-15T10:00:00.000Z";

const scratch = (name) => mkdtempSync(join(tmpdir(), `kataster-orch-${name}-`));
const limits = (o = {}) => ({ ...structuredClone(DEFAULT_ORCHESTRATOR_CONFIG.limits), ...o });
const candidate = (o = {}) => ({ id: "ST-001", title: "Place an order", type: "domain", status: "ready", lane: "full", aggregate: "AGG-ORDER", touches: ["src/orders/**"], openDeps: [], ...o });
const runState = (o = {}) => ({
  version: 1, run: "2026-12-15", integrationBranch: "staffellauf/2026-12-15", integrationWorktree: "/w/integration", base: "main", baseCommit: "abc123",
  harness: "opencode", parallel: 1, limits: limits(), status: "running", startedAt: NOW, only: null, stories: {}, consecutiveBlocked: 0, stop: null, pr: null, ...o,
});

// --------------------------------------------------------------------------
// Configuration
// --------------------------------------------------------------------------
test("a profile without the block gets the defaults of the plan", () => {
  for (const profile of [{}, { name: "Acme" }, { orchestrator: {} }]) {
    const { config, errors } = loadOrchestratorConfig(profile);
    assert.deepEqual(errors, []);
    assert.deepEqual(config, DEFAULT_ORCHESTRATOR_CONFIG);
  }
  assert.deepEqual(DEFAULT_ORCHESTRATOR_CONFIG, {
    harness: "opencode",
    maxParallel: 1,
    limits: {
      maxStories: 6, maxFixRounds: 3, maxFailures: 3, gateFoundation: true, budgetUsd: null, budgetTokens: null,
      stepTimeoutMinutes: 60, gateTimeoutMinutes: 20, rateLimitWaitMinutes: 60, usageLimitWaitMinutes: 330,
    },
    steps: {
      implement: { opencode: null, claude: null },
      "code-reviewer": { opencode: null, claude: null },
      "acceptance-tester": { opencode: null, claude: null },
    },
    claude: { permissionMode: "dontAsk" },
    worktree: { root: null, setup: null, copy: [] },
    gates: { exclusive: true, e2e: false },
    finish: { push: true, pullRequest: true },
  });
});

test("a result is its own copy: changing it leaves the defaults and the profile alone", () => {
  const profile = { orchestrator: { worktree: { copy: [".env.test"] } } };
  const before = structuredClone(profile);
  const { config } = loadOrchestratorConfig(profile);
  config.limits.maxStories = 99;
  config.worktree.copy.push("x");
  assert.deepEqual(profile, before);
  assert.equal(loadOrchestratorConfig({}).config.limits.maxStories, 6);
});

test("the profile names only what differs; the rest stays default", () => {
  const { config, errors } = loadOrchestratorConfig({
    orchestrator: {
      harness: "claude",
      maxParallel: 3,
      limits: { maxFixRounds: 0, budgetUsd: 12.5, stepTimeoutMinutes: 0.5 },
      steps: {
        "code-reviewer": { opencode: { model: "anthropic/claude-opus-5-5", effort: "high" }, claude: { model: "opus" } },
      },
      claude: { permissionMode: "acceptEdits" },
      worktree: { root: "/tmp/wt", setup: ["npm ci"], copy: [".env.test"] },
      gates: { e2e: true },
      finish: { push: false },
    },
  });
  assert.deepEqual(errors, []);
  assert.equal(config.harness, "claude");
  assert.equal(config.maxParallel, 3);
  assert.equal(config.limits.maxFixRounds, 0);
  assert.equal(config.limits.budgetUsd, 12.5);
  assert.equal(config.limits.stepTimeoutMinutes, 0.5);
  assert.equal(config.limits.maxStories, 6);
  assert.deepEqual(config.steps["code-reviewer"], { opencode: { model: "anthropic/claude-opus-5-5", effort: "high" }, claude: { model: "opus", effort: null } });
  assert.deepEqual(config.steps.implement, { opencode: null, claude: null });
  assert.equal(config.claude.permissionMode, "acceptEdits");
  assert.deepEqual(config.worktree, { root: "/tmp/wt", setup: ["npm ci"], copy: [".env.test"] });
  assert.deepEqual(config.gates, { exclusive: true, e2e: true });
  assert.deepEqual(config.finish, { push: false, pullRequest: true });
});

test("every kind of mistake is an error with its path, and the default stays", () => {
  const cases = [
    [{ orchestrator: "fast" }, /^orchestrator: must be an object/],
    [{ orchestrator: null }, /^orchestrator: must be an object/],
    [{ orchestrator: { speed: 1 } }, /^orchestrator\.speed: unknown key \(known: harness, maxParallel, limits, steps, claude, worktree, gates, finish\)/],
    [{ orchestrator: { harness: "cursor" } }, /^orchestrator\.harness: must be opencode or claude, is "cursor"/],
    [{ orchestrator: { maxParallel: 0 } }, /^orchestrator\.maxParallel: must be a whole number from 1 to 4, is 0/],
    [{ orchestrator: { maxParallel: 5 } }, /^orchestrator\.maxParallel: must be a whole number from 1 to 4, is 5/],
    [{ orchestrator: { maxParallel: 2.5 } }, /^orchestrator\.maxParallel/],
    [{ orchestrator: { maxParallel: "2" } }, /^orchestrator\.maxParallel/],
    [{ orchestrator: { limits: 3 } }, /^orchestrator\.limits: must be an object/],
    [{ orchestrator: { limits: { maxFixRounds: -1 } } }, /^orchestrator\.limits\.maxFixRounds: must be a whole number ≥ 0, is -1/],
    [{ orchestrator: { limits: { maxFixRounds: "3" } } }, /^orchestrator\.limits\.maxFixRounds: must be a whole number ≥ 0, is "3"/],
    [{ orchestrator: { limits: { maxStories: 0 } } }, /^orchestrator\.limits\.maxStories: must be a whole number ≥ 1/],
    [{ orchestrator: { limits: { maxFailures: 1.5 } } }, /^orchestrator\.limits\.maxFailures/],
    [{ orchestrator: { limits: { gateFoundation: "yes" } } }, /^orchestrator\.limits\.gateFoundation: must be true or false/],
    [{ orchestrator: { limits: { budgetUsd: 0 } } }, /^orchestrator\.limits\.budgetUsd: must be a number > 0 or null/],
    [{ orchestrator: { limits: { budgetTokens: "lots" } } }, /^orchestrator\.limits\.budgetTokens/],
    [{ orchestrator: { limits: { stepTimeoutMinutes: 0 } } }, /^orchestrator\.limits\.stepTimeoutMinutes: must be a number > 0/],
    [{ orchestrator: { limits: { retries: 2 } } }, /^orchestrator\.limits\.retries: unknown key/],
    [{ orchestrator: { steps: { review: {} } } }, /^orchestrator\.steps\.review: unknown key \(known: implement, code-reviewer, acceptance-tester\)/],
    [{ orchestrator: { steps: { implement: { gemini: null } } } }, /^orchestrator\.steps\.implement\.gemini: unknown key \(known: opencode, claude\)/],
    [{ orchestrator: { steps: { implement: { claude: "opus" } } } }, /^orchestrator\.steps\.implement\.claude: must be an object \{ model, effort \} or null/],
    [{ orchestrator: { steps: { implement: { claude: {} } } } }, /^orchestrator\.steps\.implement\.claude\.model: must be a non-empty string/],
    [{ orchestrator: { steps: { implement: { claude: { model: "opus", temperature: 0 } } } } }, /^orchestrator\.steps\.implement\.claude\.temperature: unknown key/],
    [{ orchestrator: { steps: { implement: { claude: { model: "opus", effort: 3 } } } } }, /^orchestrator\.steps\.implement\.claude\.effort: must be a non-empty string or null/],
    [{ orchestrator: { steps: { implement: { opencode: { model: "gpt" } } } } }, /^orchestrator\.steps\.implement\.opencode\.model: OpenCode takes provider\/model, is "gpt"/],
    [{ orchestrator: { claude: { permissionMode: "bypassPermissions" } } }, /^orchestrator\.claude\.permissionMode: must be dontAsk or acceptEdits/],
    [{ orchestrator: { claude: { mode: "dontAsk" } } }, /^orchestrator\.claude\.mode: unknown key/],
    [{ orchestrator: { worktree: { root: "" } } }, /^orchestrator\.worktree\.root: must be a non-empty string or null/],
    [{ orchestrator: { worktree: { setup: "npm ci" } } }, /^orchestrator\.worktree\.setup: must be a list of non-empty strings or null/],
    [{ orchestrator: { worktree: { copy: null } } }, /^orchestrator\.worktree\.copy: must be a list of non-empty strings, is null/],
    [{ orchestrator: { worktree: { copy: [""] } } }, /^orchestrator\.worktree\.copy/],
    [{ orchestrator: { gates: { exclusive: 1 } } }, /^orchestrator\.gates\.exclusive: must be true or false/],
    [{ orchestrator: { finish: { pr: true } } }, /^orchestrator\.finish\.pr: unknown key/],
  ];
  for (const [profile, expected] of cases) {
    const { config, errors } = loadOrchestratorConfig(profile);
    assert.equal(errors.length, 1, `${JSON.stringify(profile)} → ${errors.join(" | ")}`);
    assert.match(errors[0], expected, JSON.stringify(profile));
    assert.deepEqual(config, DEFAULT_ORCHESTRATOR_CONFIG, "a value that fails leaves the default");
  }
});

test("several mistakes are all reported, a good value next to a bad one is kept", () => {
  const { config, errors } = loadOrchestratorConfig({ orchestrator: { harness: "claude", maxParallel: 9, limits: { maxStories: 2, maxFailures: 0 } } });
  assert.equal(errors.length, 2);
  assert.equal(config.harness, "claude");
  assert.equal(config.limits.maxStories, 2);
  assert.equal(config.maxParallel, 1);
});

test("limitsErrors wants every field of a state's limits", () => {
  assert.deepEqual(limitsErrors(limits(), "limits"), []);
  const { stepTimeoutMinutes: _drop, ...partial } = limits();
  assert.deepEqual(limitsErrors(partial, "limits"), ["limits.stepTimeoutMinutes: must be a number > 0, is missing"]);
  assert.match(limitsErrors({ ...limits(), extra: 1 }, "limits")[0], /limits\.extra: unknown key/);
  assert.match(limitsErrors(null, "limits")[0], /limits: must be an object/);
});

// --------------------------------------------------------------------------
// Checking a state
// --------------------------------------------------------------------------
test("a whole state, with stories in every phase, passes", () => {
  let story = newStory(candidate());
  story = transition(story, { type: "started", branch: "st-001", worktree: "/w/st-001", slot: 0 }, limits(), NOW);
  const blocked = transition(newStory(candidate({ id: "ST-002" })), { type: "setup-failed", detail: "no install" }, limits(), NOW);
  const done = { ...story, phase: "done", mergeCommit: "deadbeef", worktree: null, slot: null };
  const state = runState({ stories: { "ST-001": story, "ST-002": blocked, "ST-003": { ...done, id: "ST-003" } } });
  assert.deepEqual(runStateErrors(state), []);
  assert.deepEqual(runStateErrors(JSON.parse(JSON.stringify(state))), []);
});

test("proposals are optional; present, each needs file, paths and at", () => {
  const story = newStory(candidate());
  const withProposals = (proposals) => runState({ stories: { "ST-001": { ...story, proposals } } });
  assert.deepEqual(runStateErrors(runState({ stories: { "ST-001": story } })), [], "a state from before has none");
  assert.deepEqual(runStateErrors(withProposals([{ file: "proposals/st-001-02.patch", paths: ["CONTEXT.md"], at: NOW }])), []);
  assert.match(runStateErrors(withProposals([{ file: "proposals/st-001-02.patch", paths: "CONTEXT.md", at: NOW }]))[0], /stories\.ST-001\.proposals: every entry needs file, paths and at/);
  assert.match(runStateErrors(withProposals("x"))[0], /proposals/);
});

test("a run state with `finish-failed` as the stop reason and with or without `finish` is valid (a run.json from before T11 has none)", () => {
  const stop = { at: NOW, reason: "finish-failed", detail: "git push failed" };
  assert.deepEqual(runStateErrors({ ...runState(), status: "stopped", stop }), []);
  assert.deepEqual(runStateErrors({ ...runState(), finish: { push: false, pullRequest: true } }), []);
  const old = runState();
  delete old.finish;
  assert.deepEqual(runStateErrors(old), []);
});

test("runStateErrors names what is wrong", () => {
  const story = newStory(candidate());
  const cases = [
    [null, /not a JSON object/],
    [{ ...runState(), version: 2 }, /version must be 1/],
    [{ ...runState(), run: "" }, /run is missing/],
    [{ ...runState(), harness: "x" }, /harness must be opencode or claude/],
    [{ ...runState(), parallel: 5 }, /parallel must be a whole number from 1 to 4/],
    [{ ...runState(), limits: { ...limits(), maxFixRounds: "3" } }, /limits\.maxFixRounds/],
    [{ ...runState(), status: "paused" }, /status must be running, stopped or finished/],
    [{ ...runState(), only: "ST-001" }, /only must be null or a list/],
    [{ ...runState(), consecutiveBlocked: -1 }, /consecutiveBlocked/],
    [{ ...runState(), stop: { at: NOW, reason: "tired", detail: "" } }, /stop must be null or/],
    [{ ...runState(), pr: 12 }, /pr must be a string or null/],
    [{ ...runState(), finish: { push: "yes", pullRequest: true } }, /finish must be \{ push, pullRequest \}/],
    [{ ...runState(), finish: { push: true } }, /finish must be \{ push, pullRequest \}/],
    [{ ...runState(), stories: [] }, /stories must be an object/],
    [{ ...runState(), stories: { "ST-009": story } }, /stories\.ST-009\.id: must equal its key/],
    [{ ...runState(), stories: { "ST-001": { ...story, phase: "sleeping" } } }, /stories\.ST-001\.phase/],
    [{ ...runState(), stories: { "ST-001": { ...story, lane: "slow" } } }, /stories\.ST-001\.lane/],
    [{ ...runState(), stories: { "ST-001": { ...story, slot: 4 } } }, /stories\.ST-001\.slot/],
    [{ ...runState(), stories: { "ST-001": { ...story, order: { kind: "dance" } } } }, /stories\.ST-001\.order\.kind/],
    [{ ...runState(), stories: { "ST-001": { ...story, pendingReviewers: ["bob"] } } }, /pendingReviewers/],
    [{ ...runState(), stories: { "ST-001": { ...story, phase: "blocked" } } }, /a blocked story needs its reason/],
    [{ ...runState(), stories: { "ST-001": { ...story, blocked: { kind: "question", detail: "", from: "implementing", at: NOW } } } }, /only a blocked story has a reason/],
    [{ ...runState(), stories: { "ST-001": { ...story, phase: "done" } } }, /a done story needs its merge commit/],
    [{ ...runState(), stories: { "ST-001": { ...story, mergeCommit: "x" } } }, /only a done story has a merge commit/],
    [{ ...runState(), stories: { "ST-001": { ...story, steps: [{ step: "dance" }] } } }, /steps\[0\]\.step/],
    [{ ...runState(), stories: { "ST-001": { ...story, reviews: [{ agent: "code-reviewer" }] } } }, /every review needs/],
  ];
  for (const [state, expected] of cases) {
    const errors = runStateErrors(state);
    assert.ok(errors.length > 0 && errors.some((e) => expected.test(e)), `${expected} not in ${JSON.stringify(errors)}`);
  }
});

// --------------------------------------------------------------------------
// The store
// --------------------------------------------------------------------------
test("create, read and update: the state is written whole and validated", () => {
  const root = scratch("store");
  const store = openStore(root, "2026-12-15", { now: () => new Date(NOW) });
  assert.equal(store.read(), null);
  assert.throws(() => store.update((s) => s), /does not exist/);
  const created = store.create(runState());
  assert.deepEqual(created, runState());
  assert.equal(store.file, join(root, ".claude", "state", "orchestrator", "2026-12-15", "run.json"));
  assert.deepEqual(store.read(), runState());
  assert.throws(() => store.create(runState()), /exists already/);

  const next = store.update((state) => ({ ...state, consecutiveBlocked: 2 }));
  assert.equal(next.consecutiveBlocked, 2);
  assert.equal(store.read().consecutiveBlocked, 2);
  assert.ok(!existsSync(`${store.file}.lock`), "the lock is given back");
  assert.deepEqual(readdirSync(store.dir).filter((f) => f.endsWith(".tmp")), []);

  // The function gets a copy: changing it in place and returning it works, and a thrown change writes nothing.
  store.update((state) => {
    state.stories["ST-001"] = newStory(candidate());
    return state;
  });
  assert.ok(store.read().stories["ST-001"]);
  assert.throws(() => store.update(() => { throw new Error("boom"); }), /boom/);
  assert.ok(store.read().stories["ST-001"]);
  assert.ok(!existsSync(`${store.file}.lock`), "also after an error");
});

test("a change that makes the state invalid is refused and the file stays as it was", () => {
  const root = scratch("invalid");
  const store = openStore(root, "r1");
  store.create(runState({ run: "r1" }));
  const before = readFileSync(store.file, "utf8");
  assert.throws(() => store.update((s) => ({ ...s, status: "paused" })), /refusing to write an invalid run state[\s\S]*status must be/);
  assert.throws(() => store.update((s) => ({ ...s, run: "other" })), /must not change the run/);
  assert.throws(() => store.create(runState({ run: "other" })), /exists already|for run other/);
  assert.equal(readFileSync(store.file, "utf8"), before);
  assert.throws(() => openStore(root, "r2").create(runState({ run: "r1", parallel: 0 })), /for run r1, this store is for r2/);
  assert.throws(() => openStore(root, "r3").create(runState({ run: "r3", parallel: 0 })), /refusing to write an invalid run state/);
  assert.ok(!existsSync(openStore(root, "r3").file));
});

test("path and writeText: a plain file name next to run.json, written whole; a name with a separator is refused", () => {
  const root = scratch("text");
  const store = openStore(root, "r1");
  const file = store.writeText("summary.md", "# one\n");
  assert.equal(file, store.path("summary.md"));
  assert.equal(file, join(store.dir, "summary.md"));
  store.writeText("summary.md", "# two\n");
  assert.equal(readFileSync(file, "utf8"), "# two\n");
  assert.deepEqual(readdirSync(store.dir).filter((n) => n.endsWith(".tmp")), [], "no temp file is left");
  for (const bad of ["../summary.md", "a/b.md", ".hidden", ""]) {
    assert.throws(() => store.writeText(bad, "x"), /cannot be a file name/);
    assert.throws(() => store.path(bad), /cannot be a file name/);
  }
});

test("a broken file is an error and is never overwritten", () => {
  const root = scratch("broken");
  const store = openStore(root, "r1");
  mkdirSync(store.dir, { recursive: true });

  writeFileSync(store.file, "{ not json", "utf8");
  assert.throws(() => store.read(), /cannot be read/);
  assert.throws(() => store.update((s) => s), /cannot be read/);
  assert.throws(() => store.create(runState({ run: "r1" })), /exists already/);
  assert.equal(readFileSync(store.file, "utf8"), "{ not json");

  const wrong = JSON.stringify({ ...runState({ run: "r1" }), status: "paused" });
  writeFileSync(store.file, wrong, "utf8");
  assert.throws(() => store.read(), (err) => err instanceof StoreError && /is invalid and is left as it is[\s\S]*status must be/.test(err.message));
  assert.throws(() => store.update((s) => ({ ...s, status: "running" })), /is invalid/);
  assert.equal(readFileSync(store.file, "utf8"), wrong);
  assert.ok(!existsSync(`${store.file}.lock`));
});

test("two processes with 50 updates each lose none", () => {
  const root = scratch("race");
  const store = openStore(root, "r1");
  store.create(runState({ run: "r1" }));
  const worker = `
    import { openStore } from ${JSON.stringify(pathToFileURL(join(claudeDir, "orchestrator", "store.ts")).href)};
    const store = openStore(${JSON.stringify(root)}, "r1", { lock: { waitMs: 60000 } });
    for (let i = 0; i < 50; i += 1) store.update((s) => ({ ...s, consecutiveBlocked: s.consecutiveBlocked + 1 }));
  `;
  const run = () => new Promise((done) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", worker], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (c) => (err += c));
    child.on("exit", (code) => done({ code, err }));
  });
  return Promise.all([run(), run()]).then((results) => {
    for (const r of results) assert.equal(r.code, 0, r.err);
    assert.equal(store.read().consecutiveBlocked, 100);
    assert.ok(!existsSync(`${store.file}.lock`));
  });
});

test("log appends one line per event with its time", () => {
  const root = scratch("log");
  const store = openStore(root, "r1", { now: () => new Date(NOW) });
  store.log({ type: "started", story: "ST-001" });
  store.log({ type: "gates", story: "ST-001", ok: false });
  const lines = readFileSync(join(store.dir, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { at: NOW, type: "started", story: "ST-001" },
    { at: NOW, type: "gates", story: "ST-001", ok: false },
  ]);
});

const stepRecord = (o = {}) => ({
  step: "implement", n: 1, round: 0, harness: "opencode", session: "s1", model: null, startedAt: NOW, ms: 1200,
  usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, costUsd: null }, result: "ready", ...o,
});

test("writeStep keeps prompt, raw output and the checked result under steps/", () => {
  const root = scratch("steps");
  const store = openStore(root, "r1");
  const path = store.writeStep({ story: "ST-001", record: stepRecord({ n: 3, step: "code-reviewer" }), prompt: "Review ST-001", raw: "text", output: { verdict: "pass" }, errors: [] });
  assert.equal(path, join(store.dir, "steps", "st-001-03-code-reviewer.json"));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    story: "ST-001", record: stepRecord({ n: 3, step: "code-reviewer" }), prompt: "Review ST-001", raw: "text", output: { verdict: "pass" }, errors: [],
  });
  const gateStep = store.writeStep({ story: "ST-001", record: stepRecord({ n: 12, step: "gates", harness: null, session: null, usage: null, result: "red: test" }), prompt: "", raw: null, errors: [] });
  assert.equal(gateStep, join(store.dir, "steps", "st-001-12-gates.json"));
});

test("a step record that is not whole is refused, and no name leaves its directory", () => {
  const root = scratch("names");
  const store = openStore(root, "r1");
  assert.throws(() => store.writeStep({ story: "ST-001", record: stepRecord({ ms: -1 }), prompt: "", raw: null, errors: [] }), /refusing to write an invalid step record[\s\S]*ms/);
  assert.throws(() => store.writeStep({ story: "../ST-001", record: stepRecord(), prompt: "", raw: null, errors: [] }), /cannot be a file name/);
  assert.throws(() => store.gateLog("a/b", 1), /cannot be a file name/);
  assert.throws(() => openStore(root, "../escape"), /cannot be a file name/);
  assert.throws(() => openStore(root, ""), /cannot be a file name/);
  assert.ok(!existsSync(store.dir), "nothing was written for any of them");
});

test("gateLog names the file and makes its directory", () => {
  const root = scratch("gatelog");
  const store = openStore(root, "r1");
  const path = store.gateLog("ST-007", 2);
  assert.equal(path, join(store.dir, "gates", "st-007-02.log"));
  assert.ok(existsSync(dirname(path)));
  assert.ok(!existsSync(path), "the gates write it, the store only names it");
});

test("only the store's own directory is written under .claude/state/orchestrator", () => {
  const root = scratch("scope");
  const store = openStore(root, "r1", { now: () => new Date(NOW) });
  store.create(runState({ run: "r1" }));
  store.log({ type: "x" });
  store.writeStep({ story: "ST-001", record: stepRecord(), prompt: "", raw: null, errors: [] });
  store.gateLog("ST-001", 1);
  assert.deepEqual(readdirSync(root).sort(), [".claude"]);
  assert.deepEqual(readdirSync(join(root, ".claude")), ["state"]);
  assert.deepEqual(readdirSync(join(root, ".claude", "state")), ["orchestrator"]);
});

// --------------------------------------------------------------------------
// The driver
// --------------------------------------------------------------------------
const sleeper = () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
const exited = (child) => new Promise((done) => (child.exitCode !== null ? done() : child.once("exit", done)));

test("the first driver takes the claim, and a second is refused while the first lives", async () => {
  const root = scratch("driver");
  const first = takeDriver(root, { now: () => new Date(NOW) });
  assert.equal(first.warning, null);
  assert.deepEqual(readDriver(root), { pid: process.pid, host: hostname(), at: NOW });

  // Another live process is refused.
  const other = sleeper();
  try {
    writeFileSync(join(root, ".claude", "state", "orchestrator", "driver.json"), JSON.stringify({ pid: other.pid, host: hostname(), at: NOW }));
    assert.throws(() => takeDriver(root), (err) => err instanceof StoreError && new RegExp(`another driver is at work: pid ${other.pid}`).test(err.message));
    assert.equal(readDriver(root).pid, other.pid, "the claim of the living driver is left alone");
    first.release();
    assert.equal(readDriver(root).pid, other.pid, "a release removes only a claim that is still ours");
  } finally {
    other.kill();
    await exited(other);
  }
});

test("the claim of a dead driver is taken over with a warning; release removes it", async () => {
  const root = scratch("dead");
  const other = sleeper();
  const dead = other.pid;
  other.kill();
  await exited(other);
  mkdirSync(join(root, ".claude", "state", "orchestrator"), { recursive: true });
  writeFileSync(join(root, ".claude", "state", "orchestrator", "driver.json"), JSON.stringify({ pid: dead, host: hostname(), at: "2026-12-14T08:00:00.000Z" }));
  const taken = takeDriver(root, { now: () => new Date(NOW) });
  assert.match(taken.warning, new RegExp(`the driver of pid ${dead} \\(since 2026-12-14T08:00:00.000Z\\) is gone – taking over`));
  assert.equal(readDriver(root).pid, process.pid);
  taken.release();
  assert.equal(readDriver(root), null);
  assert.ok(!existsSync(join(root, ".claude", "state", "orchestrator", "driver.json")));
});

test("a driver on another host counts as alive while a run is running; a claim that does not parse counts as none", () => {
  const root = scratch("host");
  const dir = join(root, ".claude", "state", "orchestrator");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "driver.json");
  writeFileSync(file, JSON.stringify({ pid: 99999999, host: "elsewhere", at: NOW }));
  openStore(root, "2026-12-15").create(runState());
  assert.throws(() => takeDriver(root), (err) => err instanceof StoreError
    && err.message.includes("another driver is at work: pid 99999999 on elsewhere")
    && err.message.includes(`if no \`kataster staffellauf\` runs on elsewhere, delete ${file}`));
  writeFileSync(file, "garbage");
  assert.equal(readDriver(root), null);
  const taken = takeDriver(root);
  assert.equal(taken.warning, null);
  taken.release();
});

test("a driver on another host is gone when no run is running: the claim is taken over with a warning", () => {
  for (const runs of [[], [runState({ status: "stopped", stop: { at: NOW, reason: "interrupted", detail: "Ctrl+C" } })], [runState({ status: "finished" })]]) {
    const root = scratch("gone-host");
    const file = join(root, ".claude", "state", "orchestrator", "driver.json");
    mkdirSync(dirname(file), { recursive: true });
    for (const state of runs) openStore(root, state.run).create(state);
    // The same pid under another host is not this process.
    writeFileSync(file, JSON.stringify({ pid: process.pid, host: "elsewhere", at: NOW }));
    const taken = takeDriver(root);
    assert.match(taken.warning, /is gone – taking over/);
    assert.equal(readDriver(root).host, hostname());
    taken.release();
  }
});

test("release removes the claim this process wrote, whatever the hostname is now – and no other", () => {
  const root = scratch("renamed");
  const file = join(root, ".claude", "state", "orchestrator", "driver.json");
  const first = takeDriver(root, { now: () => new Date(NOW) });
  writeFileSync(file, JSON.stringify({ pid: process.pid, host: "the-name-before", at: NOW }));
  first.release();
  assert.ok(!existsSync(file));

  const second = takeDriver(root, { now: () => new Date(NOW) });
  writeFileSync(file, JSON.stringify({ pid: process.pid, host: hostname(), at: "2026-12-16T08:00:00.000Z" }));
  second.release();
  assert.ok(existsSync(file), "a claim of another time is not ours");
});

// --------------------------------------------------------------------------
// The marathon keeps working on the moved code
// --------------------------------------------------------------------------
test("marathon.ts re-exports the lock and the write; the marathon's error stays", () => {
  assert.equal(marathon.writeJson, stateFile.writeJson);
  const dir = scratch("marathon-lock");
  const path = join(dir, "state.json");
  const release = marathon.acquireLock(path);
  try {
    assert.throws(() => marathon.withStateLock(path, () => 1, { waitMs: 50 }), (err) => err instanceof marathon.MarathonError && /is locked by another writer[\s\S]*no marathon-state\.ts is running/.test(err.message));
    assert.throws(() => stateFile.withStateLock(path, () => 1, { waitMs: 50 }), (err) => err instanceof stateFile.StateLockError && !(err instanceof marathon.MarathonError) && /no the script that writes it is running/.test(err.message));
    assert.throws(() => stateFile.withStateLock(path, () => 1, { waitMs: 50, owner: "kataster staffellauf" }), /no kataster staffellauf is running/);
  } finally {
    release();
  }
  assert.equal(marathon.withStateLock(path, () => "ok"), "ok");
});

// --------------------------------------------------------------------------
// doctor
// --------------------------------------------------------------------------
function installed() {
  const dir = scratch("doctor");
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  return dir;
}
const doctor = (dir) => spawnSync(process.execPath, [cli, "doctor", dir], { encoding: "utf8", env: { ...process.env, CLAUDECODE: "", OPENCODE: "" } });
const setBlock = (dir, block) => {
  const file = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  if (block === undefined) delete profile.orchestrator;
  else profile.orchestrator = block;
  writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, "utf8");
};

test("doctor reports the errors of the orchestrator block with their path, and says nothing without one", () => {
  const dir = installed();
  assert.ok(existsSync(join(dir, ".claude", "orchestrator", "config.ts")), "the payload ships the orchestrator");
  assert.ok(existsSync(join(dir, ".claude", "lib", "state-file.ts")));

  // `init` writes the block `{ harness, maxParallel }`; doctor checks it.
  assert.match(doctor(dir).stdout, /✓ Orchestrator configuration/);
  setBlock(dir, undefined);
  assert.doesNotMatch(doctor(dir).stdout, /Orchestrator configuration/);

  setBlock(dir, { limits: { maxFixRounds: 2 }, maxParallel: 2 });
  const good = doctor(dir);
  assert.match(good.stdout, /✓ Orchestrator configuration/);

  setBlock(dir, { maxParallel: 9, limits: { maxFixRounds: "many" }, speed: 1 });
  const bad = doctor(dir);
  assert.match(bad.stdout, /✗ Orchestrator configuration/);
  assert.match(bad.stdout, /orchestrator\.maxParallel: must be a whole number from 1 to 4, is 9/);
  assert.match(bad.stdout, /orchestrator\.limits\.maxFixRounds: must be a whole number ≥ 0, is "many"/);
  assert.match(bad.stdout, /orchestrator\.speed: unknown key/);
  assert.equal(bad.status, 1);
});

test("earlierFindings: what earlier runs of this checkout found about a story of the same feature, oldest run first, once each", () => {
  const root = scratch("earlier");
  const x = (story, effect) => ({ story, effect });
  const of = (id, feature, interactions) => ({ ...newStory(candidate({ id, feature })), interactions });
  const create = (run, startedAt, ...stories) => openStore(root, run).create(runState({ run, startedAt, stories: Object.fromEntries(stories.map((s) => [s.id, s])) }));
  create("2026-12-13", "2026-12-13T10:00:00.000Z", of("ST-001", "checkout", [x("ST-004", "older"), x("ST-005", "about another")]), of("ST-002", "shipping", [x("ST-004", "another feature")]));
  create("2026-12-14", "2026-12-14T10:00:00.000Z", of("ST-001", "checkout", [x("ST-004", "older"), x("ST-004", "newer")]), of("ST-004", "checkout", [x("ST-004", "itself")]));
  create("2026-12-15", NOW, of("ST-003", "checkout", [x("ST-004", "of the run that asks")]));
  assert.deepEqual(earlierFindings(root, "2026-12-15", { id: "ST-004", feature: "checkout" }), [
    { from: "ST-001", story: "ST-004", effect: "older" },
    { from: "ST-001", story: "ST-004", effect: "newer" },
  ]);
  assert.deepEqual(earlierFindings(root, "2026-12-15", { id: "ST-004", feature: null }), []);
});
