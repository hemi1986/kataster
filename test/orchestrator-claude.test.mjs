import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  agentTools, classifyError, createClaudeAdapter, describeDenial, DISALLOWED_TOOLS, limitWaitMs, MIN_CLAUDE_VERSION,
  readStream, resultCost, resultTokens, sessionNotFound,
} from "../.claude/orchestrator/harness/claude.ts";
import { REQUIRED_AGENTS } from "../.claude/orchestrator/harness/opencode.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const fixture = resolve(here, "fixtures", "orchestrator", "claude");
const scratch = () => mkdtempSync(join(tmpdir(), "kataster-claude-"));
const HOOK = resolve(repo, ".claude", "orchestrator", "harness", "claude-permission.ts");
const SETTINGS = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: `"${process.execPath}" "${HOOK}"` }] }] } });

// --------------------------------------------------------------------------
// The adapter against the stand-in program. The fixture plays back the lines measured with Claude Code 2.1.348.
// --------------------------------------------------------------------------
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (condition, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (condition()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return condition();
};

const READY = { result: "ready", summary: "done" };
const MODEL = "claude-sonnet-5-5";
const USAGE = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 10 };
const since = (cost, tokens = { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 10 }) => ({ [MODEL]: { ...tokens, costUSD: cost } });
/** The result line of a call that went well; every field can be replaced. */
const success = (over = {}) => ({
  subtype: "success", is_error: false, api_error_status: null, result: JSON.stringify(READY), structured_output: READY,
  usage: USAGE, total_cost_usd: 0.02, model_usage_since_last_result: since(0.02), permission_denials: [], ...over,
});
const failing = (over = {}) => success({ is_error: true, structured_output: undefined, result: "boom", ...over });
const limit = (status, resetsAt) => ({ type: "rate_limit_event", rate_limit_info: { status, ...(resetsAt === undefined ? {} : { resetsAt }), rateLimitType: "five_hour" } });

const request = (dir, over = {}) => ({
  step: "implement", story: "ST-001", cwd: dir, agent: "story-builder", prompt: "build it", schema: { type: "object" },
  model: null, session: null, env: { KATASTER_STORY: "ST-001", KATASTER_SLOT: "2" }, timeoutMs: 10_000,
  budgetUsd: null, signal: new AbortController().signal, ...over,
});

/** Opens an adapter on a scenario, runs `fn`, and always closes. `log()` is what the program was asked, in order. */
async function withClaude(calls, fn, options = {}) {
  const dir = scratch();
  const state = join(dir, "state");
  const a = createClaudeAdapter({ bin: fixture, closeGraceMs: 300, ...options });
  await a.open(dir, { FAKE_CLAUDE_SCENARIO: JSON.stringify({ calls }), FAKE_CLAUDE_DIR: state, KATASTER_ORCHESTRATED: "1" });
  const log = () => (existsSync(join(state, "log.jsonl")) ? readFileSync(join(state, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  try {
    return await fn(a, { dir, log });
  } finally {
    await a.close();
  }
}

/** One call, one reply. */
const answer = (call, over = {}, options = {}) => withClaude([call], (a, { dir }) => a.run(request(dir, over)), options);
const flag = (argv, name) => argv[argv.indexOf(name) + 1];

test("a step ends in the structured output, with its session and the use of the call", async () => {
  await withClaude([{ result: success() }], async (a, { dir, log }) => {
    const r = await a.run(request(dir, { model: { model: "opus", effort: "high" }, budgetUsd: 1.5, prompt: "build it\nplease" }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.output, READY);
    assert.equal(r.text, JSON.stringify(READY));
    assert.deepEqual(r.denials, []);
    assert.deepEqual(r.usage, { input: 100, output: 20, cacheRead: 300, cacheWrite: 10, costUsd: 0.02 });

    const [call] = log();
    assert.equal(call.stdin, "build it\nplease", "the prompt goes in on stdin");
    assert.equal(call.cwd, dir, "the process runs in the worktree of the request");
    assert.match(r.session, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a new session is named by the adapter");
    assert.deepEqual(call.argv, [
      "-p", "--agent", "story-builder", "--output-format", "stream-json", "--verbose",
      "--json-schema", '{"type":"object"}', "--permission-mode", "default", "--settings", SETTINGS,
      "--disallowedTools", "Agent,AskUserQuestion,SendMessage,CronCreate,RemoteTrigger,ScheduleWakeup,Workflow,EnterWorktree,ExitWorktree,Monitor,PushNotification",
      "--strict-mcp-config", "--session-id", r.session, "--model", "opus", "--effort", "high", "--max-budget-usd", "1.5",
    ]);
    // The environment: the whole one, the run's variables of `open`, and the request's.
    assert.equal(call.env.KATASTER_ORCHESTRATED, "1");
    assert.equal(call.env.KATASTER_STORY, "ST-001");
    assert.equal(call.env.KATASTER_SLOT, "2");
  });
});

test("a continued step passes --resume, takes the mode of the configuration, loads the .mcp.json of the worktree and nothing else of MCP", async () => {
  await withClaude([{ result: success() }], async (a, { dir, log }) => {
    writeFileSync(join(dir, ".mcp.json"), "{}");
    const r = await a.run(request(dir, { session: "sess-1", step: "code-reviewer", agent: "code-reviewer" }));
    assert.equal(r.ok, true);
    assert.equal(r.session, "sess-1");
    const { argv } = log()[0];
    assert.equal(flag(argv, "--resume"), "sess-1");
    assert.ok(!argv.includes("--session-id") && !argv.includes("--model") && !argv.includes("--effort") && !argv.includes("--max-budget-usd"));
    assert.equal(flag(argv, "--agent"), "code-reviewer");
    assert.equal(flag(argv, "--permission-mode"), "acceptEdits");
    assert.equal(flag(argv, "--mcp-config"), join(dir, ".mcp.json"));
    assert.ok(argv.indexOf("--strict-mcp-config") >= 0 && argv.indexOf("--strict-mcp-config") < argv.indexOf("--mcp-config"));
  }, { permissionMode: "acceptEdits" });
  // Without the file: strict, and no config at all.
  const r = await withClaude([{ result: success() }], async (a, { dir, log }) => { await a.run(request(dir)); return log()[0].argv; });
  assert.ok(r.includes("--strict-mcp-config") && !r.includes("--mcp-config"));
});

test("only the builder step gets the permission hook, and `dontAsk` becomes `default` for it alone", async () => {
  const argvOf = (over, options) => withClaude([{ result: success() }], async (a, { dir, log }) => { await a.run(request(dir, over)); return log()[0].argv; }, options);
  const builder = await argvOf({});
  assert.equal(flag(builder, "--permission-mode"), "default");
  assert.equal(flag(builder, "--settings"), SETTINGS);
  assert.ok(existsSync(HOOK));
  for (const step of ["code-reviewer", "acceptance-tester"]) {
    const reviewer = await argvOf({ step, agent: step });
    assert.equal(flag(reviewer, "--permission-mode"), "dontAsk", step);
    assert.ok(!reviewer.includes("--settings"), step);
  }
  const accept = await argvOf({}, { permissionMode: "acceptEdits" });
  assert.equal(flag(accept, "--permission-mode"), "acceptEdits");
  assert.equal(flag(accept, "--settings"), SETTINGS);
});

test("a budget above zero is passed on as it is; the tools that wait for a person or start a second worker are refused", async () => {
  const [call] = await withClaude([{ result: success() }], async (a, { dir, log }) => { await a.run(request(dir, { budgetUsd: 0.37 })); return log(); });
  assert.equal(flag(call.argv, "--max-budget-usd"), "0.37");
  assert.deepEqual(flag(call.argv, "--disallowedTools").split(","), [...DISALLOWED_TOOLS]);
  for (const tool of ["Agent", "AskUserQuestion", "SendMessage", "CronCreate", "RemoteTrigger", "ScheduleWakeup", "Workflow", "EnterWorktree", "ExitWorktree", "Monitor", "PushNotification"]) {
    assert.ok(DISALLOWED_TOOLS.includes(tool), tool);
  }
});

test("a budget that is used up starts no process: zero is `budget`, with the session of the request", async () => {
  for (const [session, budgetUsd] of [[null, 0], ["sess-1", 0], ["sess-1", -0.5]]) {
    const [r, calls] = await withClaude([{ result: success() }], async (a, { dir, log }) => [await a.run(request(dir, { budgetUsd, session })), log()]);
    assert.equal(r.ok, false);
    assert.equal(r.failure, "budget");
    assert.equal(r.session, session);
    assert.equal(r.detail, "the budget of the run is used up");
    assert.equal(r.retryAfterMs, null);
    assert.equal(calls.length, 0, "the program was not called");
  }
});

test("a character cut between two chunks of the output arrives whole", async () => {
  const text = "Grüße aus Köln";
  const r = await answer({ result: success({ structured_output: { result: "ready", summary: text }, result: JSON.stringify({ summary: text }) }), splitAt: "ü" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.output, { result: "ready", summary: text });
  assert.ok(!r.text.includes("\uFFFD"));
  // The same for what the program writes on stderr.
  const e = await answer({ stderr: "Fehler: Größe\n", exit: 1 });
  assert.equal(e.failure, "crash");
  assert.match(e.detail, /Größe/);
  assert.match(source(), /setEncoding\("utf8"\)/);
});

test("a result without structured_output is searched for JSON, and one without any has output undefined", async () => {
  const fenced = `Done.\n\n\`\`\`json\n${JSON.stringify(READY)}\n\`\`\``;
  const a = await answer({ result: success({ structured_output: undefined, result: fenced }) });
  assert.equal(a.ok, true);
  assert.deepEqual(a.output, READY);
  const b = await answer({ result: success({ structured_output: null, result: "I did it, no JSON." }) });
  assert.equal(b.ok, true);
  assert.equal(b.output, undefined);
  assert.equal(b.text, "I did it, no JSON.");
  const c = await answer({ result: success({ subtype: "error_max_structured_output_retries", is_error: true, structured_output: undefined, result: "" }) });
  assert.equal(c.ok, true, "the harness gave up asking for the schema: the step's own retry takes over");
  assert.equal(c.output, undefined);
});

test("permission denials are described for the summary", async () => {
  const r = await answer({ result: success({ permission_denials: [
    { tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "git push origin main" } },
    { tool_name: "Edit", tool_input: { file_path: "/x/.claude/settings.json" } },
    { tool_name: "Read" },
    "Bash: rm -rf build",
  ] }) });
  assert.deepEqual(r.denials, ["Bash: git push origin main", "Edit: /x/.claude/settings.json", "Read", "Bash: rm -rf build"]);
});

// --------------------------------------------------------------------------
// Cost and tokens: the use of this call, never the sum so far
// --------------------------------------------------------------------------
test("the cost of a call is the sum over all models of this call, also after --resume", async () => {
  const two = { ...since(0.25), "claude-haiku-5-5": { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.125 } };
  await withClaude([
    { result: success({ total_cost_usd: 0.375, model_usage_since_last_result: two }) },
    // Cumulative after --resume: total and modelUsage hold both calls, the field of this call only its own.
    { result: success({ total_cost_usd: 0.5, modelUsage: since(0.5), model_usage_since_last_result: since(0.125) }) },
  ], async (a, { dir }) => {
    const first = await a.run(request(dir));
    assert.equal(first.usage.costUsd, 0.375);
    const second = await a.run(request(dir, { session: first.session }));
    assert.equal(second.usage.costUsd, 0.125);
  });
});

test("without the field of this call a new session costs its total, a continued one the difference to the last total that is known, else nothing is known", async () => {
  const bare = (total) => success({ total_cost_usd: total, model_usage_since_last_result: undefined });
  await withClaude([{ result: bare(0.5) }, { result: bare(0.8) }, { result: bare(1.0) }], async (a, { dir }) => {
    const first = await a.run(request(dir));
    assert.equal(first.usage.costUsd, 0.5);
    const second = await a.run(request(dir, { session: first.session }));
    assert.ok(Math.abs(second.usage.costUsd - 0.3) < 1e-9, `${second.usage.costUsd}`);
    // A session this adapter has not seen: the total of a resumed session is cumulative, so no cost is reported.
    const third = await a.run(request(dir, { session: "from-an-earlier-run" }));
    assert.equal(third.usage.costUsd, null);
  });
  // No field at all: nothing to report.
  const none = await answer({ result: success({ total_cost_usd: undefined, model_usage_since_last_result: undefined }) });
  assert.equal(none.usage.costUsd, null);
});

test("the tokens come from usage, and from the models' use of this call where usage is zero everywhere", async () => {
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const r = await answer({ result: failing({
    subtype: "error_max_budget_usd", usage: zero, total_cost_usd: 1.01,
    model_usage_since_last_result: { ...since(1.0, { inputTokens: 7, outputTokens: 3, cacheReadInputTokens: 50, cacheCreationInputTokens: 2 }), other: { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: 1, costUSD: 0.01 } },
  }) });
  assert.equal(r.ok, false);
  assert.equal(r.failure, "budget");
  assert.deepEqual(r.usage, { input: 8, output: 4, cacheRead: 51, cacheWrite: 3, costUsd: 1.01 });
  assert.deepEqual(resultTokens({ usage: USAGE, model_usage_since_last_result: since(0, { inputTokens: 999 }) }), { input: 100, output: 20, cacheRead: 300, cacheWrite: 10 }, "usage wins where it is not zero");
});

// --------------------------------------------------------------------------
// The result line, in the order of the plan
// --------------------------------------------------------------------------
test("no result line is a crash with the end of stderr, whatever else was printed", async () => {
  const r = await answer({ stdout: ["not json", "{broken", { type: "assistant", message: {} }, limit("allowed", 1)], stderr: "first\nError: unknown agent 'nobody'\n", exit: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.failure, "crash");
  assert.match(r.detail, /ended without a result \(exit 1\)/);
  assert.match(r.detail, /unknown agent 'nobody'/);
  assert.equal(r.retryAfterMs, null);
  assert.deepEqual(r.usage, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null });
});

test("a session that is not there: startup_failure_reason or the text of errors, with the session of the request", async () => {
  for (const over of [
    { startup_failure_reason: "resume_target_not_found" },
    { errors: ["No conversation found with session ID: sess-x"] },
  ]) {
    const r = await answer({ result: failing({ subtype: "error_during_execution", ...over }) }, { session: "sess-x" });
    assert.equal(r.ok, false);
    assert.equal(r.failure, "session-not-found");
    assert.equal(r.session, "sess-x");
  }
  assert.equal(sessionNotFound({ errors: ["Something else: No conversation found with session ID"] }), false, "the text has to start with it");
  assert.equal(sessionNotFound({ errors: [{ message: "No conversation found with session ID: a" }] }), true);
});

test("a budget that is used up is `budget`; the harness giving up on the schema is a good answer without output", async () => {
  const r = await answer({ result: failing({ subtype: "error_max_budget_usd", result: "" }) }, { budgetUsd: 0.01 });
  assert.equal(r.failure, "budget");
  assert.match(r.detail, /budget/);
});

test("is_error counts although the subtype says success: a model that is not there is a crash with its status and text", async () => {
  const r = await answer({ result: success({ is_error: true, structured_output: undefined, api_error_status: 404, result: "API Error: 404 model: nope" }) });
  assert.equal(r.ok, false);
  assert.equal(r.failure, "crash");
  assert.equal(r.detail, "404: API Error: 404 model: nope");
  const noText = await answer({ result: success({ is_error: true, structured_output: undefined, result: "", errors: ["first", { message: "second" }] }) });
  assert.equal(noText.detail, "first; second");
});

test("401 and 403 are auth, 429 and 529 are rate-limit without a wait that is not in the stream", async () => {
  for (const status of [401, 403]) {
    const r = await answer({ result: failing({ api_error_status: status, result: "Invalid API key" }) });
    assert.equal(r.failure, "auth", String(status));
    assert.equal(r.retryAfterMs, null);
  }
  for (const status of [429, 529]) {
    const r = await answer({ result: failing({ api_error_status: status, result: "Overloaded, retry in 5 minutes" }) });
    assert.equal(r.failure, "rate-limit", String(status));
    assert.equal(r.retryAfterMs, null, "no time is read from the text of a message");
  }
});

test("a 5xx of the API is `unavailable`, not a crash of the step", async () => {
  for (const status of [500, 502, 503, 504]) {
    const r = await answer({ result: failing({ api_error_status: status, result: "API Error" }) });
    assert.equal(r.failure, "unavailable", String(status));
    assert.ok(r.session, "the session can go on");
  }
});

test("a rejected limit with resetsAt waits until then and a minute more; without it, or `allowed`, there is no time", async () => {
  const now = 1_800_000_000_000;
  const at = (ms) => (now + ms) / 1000;
  const run = (events, over = {}) => answer({ stdout: events, result: failing({ api_error_status: 429, ...over }) }, {}, { now: () => now });
  const rejected = await run([limit("rejected", at(30 * 60_000))]);
  assert.equal(rejected.failure, "rate-limit");
  assert.equal(rejected.retryAfterMs, 31 * 60_000);
  assert.equal((await run([limit("rejected", at(-5 * 60_000))])).retryAfterMs, 60_000, "a reset time that has passed is a minute at least");
  assert.equal((await run([limit("rejected")])).retryAfterMs, null, "no resetsAt");
  assert.equal((await run([limit("rejected", "soon")])).retryAfterMs, null, "resetsAt is no number");
  assert.equal((await run([limit("allowed", at(30 * 60_000))])).retryAfterMs, null, "`allowed` despite a 429: the time is not a wait");
  assert.equal((await run([limit("allowed_warning", at(30 * 60_000))])).retryAfterMs, null);
  assert.equal((await run([limit("rejected", at(30 * 60_000)), limit("allowed", at(60 * 60_000))])).retryAfterMs, null, "the last line counts");
  assert.equal((await run([limit("allowed", 1), limit("rejected", at(10 * 60_000))])).retryAfterMs, 11 * 60_000);
  // `rejected` is a limit without any status, and an error of another kind stays one of its own with `allowed_warning`.
  const bare = await answer({ stdout: [limit("rejected", at(2 * 60_000))], result: failing({ api_error_status: null, result: "Usage limit reached" }) }, {}, { now: () => now });
  assert.equal(bare.failure, "rate-limit");
  assert.equal(bare.retryAfterMs, 3 * 60_000);
  const warning = await answer({ stdout: [limit("allowed_warning", at(2 * 60_000))], result: failing({ api_error_status: 500, result: "server error" }) });
  assert.equal(warning.failure, "unavailable");
  const ok = await answer({ stdout: [limit("rejected", at(2 * 60_000))], result: success() });
  assert.equal(ok.ok, true, "a good result is a good result");
});

// --------------------------------------------------------------------------
// The step's own end: abort and deadline stop the whole process group
// --------------------------------------------------------------------------
test("the deadline ends the step with `timeout`: SIGTERM, then SIGKILL for a process that ignores it, and no tool of it stays", async () => {
  await withClaude([{ hang: true, ignoreTerm: true, grandchild: true }], async (a, { dir, log }) => {
    const started = Date.now();
    const r = await a.run(request(dir, { timeoutMs: 400 }));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "timeout");
    assert.match(r.detail, /no result within 400 ms/);
    assert.ok(Date.now() - started < 5000);
    assert.match(r.session, /^[0-9a-f-]{36}$/, "the session of the attempt is named");
    const [{ grandchild }] = log();
    assert.ok(await until(() => !alive(grandchild)), "the tool the model started is gone");
  });
});

test("the signal ends the step with `aborted`, and a signal that is already set starts nothing", async () => {
  await withClaude([{ hang: true, grandchild: true }], async (a, { dir, log }) => {
    const abort = new AbortController();
    const pending = a.run(request(dir, { signal: abort.signal, session: "sess-9" }));
    assert.ok(await until(() => log().length === 1), "the process started");
    abort.abort();
    const r = await pending;
    assert.equal(r.ok, false);
    assert.equal(r.failure, "aborted");
    assert.equal(r.session, "sess-9");
    assert.ok(await until(() => !alive(log()[0].grandchild)));
    const before = log().length;
    const stopped = new AbortController();
    stopped.abort();
    const again = await a.run(request(dir, { signal: stopped.signal }));
    assert.equal(again.failure, "aborted");
    assert.equal(log().length, before, "no process for a step that is stopped already");
  });
});

test("a program that is not there, or an adapter that is not open, is a crash and no exception", async () => {
  const dir = scratch();
  const gone = createClaudeAdapter({ bin: join(dir, "no-such-program") });
  await gone.open(dir, {});
  const r = await gone.run(request(dir));
  assert.equal(r.ok, false);
  assert.equal(r.failure, "crash");
  assert.match(r.detail, /cannot start/);
  const closed = await createClaudeAdapter({ bin: fixture }).run(request(dir));
  assert.equal(closed.failure, "crash");
  assert.match(closed.detail, /not open/);
});

// --------------------------------------------------------------------------
// preflight: no model call
// --------------------------------------------------------------------------
/** A project with the agents of the payload, and a configuration folder of a user who trusts it. */
function setup({ trust = true, settings = {}, local, user, profile } = {}) {
  const dir = scratch();
  const root = join(dir, "shop");
  mkdirSync(join(root, ".claude", "agents"), { recursive: true });
  for (const agent of REQUIRED_AGENTS) cpSync(join(repo, ".claude", "agents", `${agent}.md`), join(root, ".claude", "agents", `${agent}.md`));
  const allow = ["Edit(/**)", "Bash(git add *)", "Bash(git commit *)", "Bash(npm test)"];
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ permissions: { allow, ...settings } }));
  writeFileSync(join(root, ".claude", "project.json"), JSON.stringify(profile ?? { commands: { test: "npm test" } }));
  if (local) writeFileSync(join(root, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: local } }));
  const config = join(dir, "config");
  mkdirSync(config);
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ projects: trust ? { [trust === true ? root : trust]: { hasTrustDialogAccepted: true } } : { [root]: { hasTrustDialogAccepted: false } } }));
  if (user) writeFileSync(join(config, "settings.json"), JSON.stringify({ permissions: { allow: user } }));
  return { root, config };
}

async function preflightOn(p, scenario = {}, options = {}, stories = undefined) {
  const before = process.env.FAKE_CLAUDE_SCENARIO;
  process.env.FAKE_CLAUDE_SCENARIO = JSON.stringify(scenario);
  try {
    return await createClaudeAdapter({ bin: fixture, configDir: p.config, ...options }).preflight(p.root, stories);
  } finally {
    if (before === undefined) delete process.env.FAKE_CLAUDE_SCENARIO;
    else process.env.FAKE_CLAUDE_SCENARIO = before;
  }
}

test("preflight: a current Claude Code, the agents, a trusted repository and the allow rules have no issue", async () => {
  assert.deepEqual(await preflightOn(setup()), []);
});

test("preflight probes commands.testFile with a file name in the placeholder's place", async () => {
  const profile = (testFile) => ({ commands: { test: "npm test", testFile } });
  const allow = ["Edit(/**)", "Bash(git add *)", "Bash(git commit *)", "Bash(npm test)"];
  const missing = await preflightOn(setup({ profile: profile("npx vitest run {file} --silent") }));
  assert.equal(missing.length, 1);
  assert.match(missing[0].message, /no allow rule for `npx vitest run \{file\} --silent`/);
  // A rule that names the end of the command shows that the placeholder was replaced, not appended to.
  assert.deepEqual(await preflightOn(setup({ profile: profile("npx vitest run {file} --silent"), settings: { allow: [...allow, "Bash(npx vitest run src/* --silent)"] } })), []);
  assert.deepEqual(await preflightOn(setup({ profile: profile("npx jest"), settings: { allow: [...allow, "Bash(npx jest src/*)"] } })), []);
});

test("preflight refuses a version before 2.1.259, a program that is not there, and tells a slow start from a missing program", async () => {
  assert.deepEqual(MIN_CLAUDE_VERSION, { major: 2, minor: 1, patch: 259 });
  const old = await preflightOn(setup(), { version: "2.1.258" });
  assert.equal(old.length, 1);
  assert.match(old[0].message, /2\.1\.258 is too old.*2\.1\.259 or newer/);
  assert.deepEqual(await preflightOn(setup(), { version: "2.1.259" }), []);
  assert.deepEqual(await preflightOn(setup(), { version: "2.2.0" }), []);
  assert.deepEqual(await preflightOn(setup(), { version: "3.0.0" }), []);
  assert.equal((await preflightOn(setup(), { version: "2.0.999" })).length, 1);
  const missing = await preflightOn(setup(), {}, { bin: join(scratch(), "no-such-program") });
  assert.match(missing[0].message, /cannot run .*--version.*install Claude Code 2\.1\.259 or newer/);
  assert.deepEqual((await preflightOn(setup(), { versionDelayMs: 300 })).map((i) => i.level), [], "a slow `--version` is waited for");
  const slow = await preflightOn(setup(), { versionDelayMs: 60_000 }, { versionTimeoutMs: 1000 });
  assert.equal(slow.length, 1);
  assert.match(slow[0].message, /no answer within 1 s/);
  assert.doesNotMatch(slow[0].message, /install Claude Code/);
  assert.match(source(), /const versionTimeoutMs = options\.versionTimeoutMs \?\? 120_000/);
});

test("preflight names an agent the repository lacks, and a tools list without StructuredOutput", async () => {
  const p = setup();
  const reviewer = join(p.root, ".claude", "agents", "code-reviewer.md");
  writeFileSync(reviewer, readFileSync(reviewer, "utf8").replace(", StructuredOutput", ""));
  rmSync(join(p.root, ".claude", "agents", "story-builder.md"));
  const issues = await preflightOn(p);
  assert.deepEqual(issues.map((i) => i.level), ["error", "error"]);
  assert.match(issues[0].message, /story-builder.*missing.*kataster upgrade/);
  assert.match(issues[1].message, /code-reviewer\.md has a tools list without StructuredOutput/);
});

test("preflight: an agent without a tools list gets structured output as it is, one with a YAML list is read", async () => {
  const p = setup();
  const acceptance = join(p.root, ".claude", "agents", "acceptance-tester.md");
  writeFileSync(acceptance, readFileSync(acceptance, "utf8").replace(/^tools: .*$/m, "tools:\n  - Read\n  - StructuredOutput"));
  assert.deepEqual(await preflightOn(p), []);
  writeFileSync(acceptance, readFileSync(acceptance, "utf8").replace(/^tools:\n  - Read\n  - StructuredOutput$/m, "tools:\n  - Read"));
  assert.match((await preflightOn(p))[0].message, /acceptance-tester\.md has a tools list without StructuredOutput/);
  assert.equal(agentTools("---\nname: x\n---\nbody"), null);
  assert.equal(agentTools("no front matter"), null);
  assert.deepEqual(agentTools("---\ntools: [Read, \"Bash\"]\n---\n"), ["Read", "Bash"]);
});

test("the shipped agents: the two reviewers list StructuredOutput, the builder has no list, and OpenCode's agents are unchanged by it", () => {
  for (const agent of ["code-reviewer", "acceptance-tester"]) {
    const tools = agentTools(readFileSync(join(repo, ".claude", "agents", `${agent}.md`), "utf8"));
    assert.ok(tools?.includes("StructuredOutput"), `${agent} needs StructuredOutput in its tools: without it --json-schema returns no structured_output`);
    assert.ok(tools.includes("Write") && tools.includes("Bash"), "the rest of the list is as it was");
  }
  assert.equal(agentTools(readFileSync(join(repo, ".claude", "agents", "story-builder.md"), "utf8")), null);
  for (const agent of REQUIRED_AGENTS) {
    assert.doesNotMatch(readFileSync(join(repo, ".opencode", "agents", `${agent}.md`), "utf8"), /StructuredOutput/, `${agent}: OpenCode has no such tool`);
  }
});

test("preflight: a repository that does not trust the project is an error that says what to do", async () => {
  const untrusted = setup({ trust: false });
  const issues = await preflightOn(untrusted);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "error");
  assert.ok(issues[0].message.includes(`start \`claude\` once in ${untrusted.root} and accept the trust dialog – without it the allow rules are ignored`), issues[0].message);
  const p = setup();
  rmSync(join(p.config, ".claude.json"));
  assert.equal((await preflightOn(p)).length, 1, "no configuration file: not trusted");
  const parent = setup();
  writeFileSync(join(parent.config, ".claude.json"), JSON.stringify({ projects: { [dirname(parent.root)]: { hasTrustDialogAccepted: true } } }));
  const above = await preflightOn(parent);
  assert.deepEqual(above.map((i) => i.level), ["error"], "a trusted folder above the repository does not cover it");
  assert.match(above[0].message, /start `claude` once in .*accept the trust dialog/);
});

/** `git init` in the folder; `-c` keeps a configured default branch out of it. */
const gitInit = (cwd) => { const r = spawnSync("git", ["init", "-q"], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
const trust = (p, dir) => writeFileSync(join(p.config, ".claude.json"), JSON.stringify({ projects: { [dir]: { hasTrustDialogAccepted: true } } }));

test("preflight: only the entry of the Git main folder counts – also for a project in a subfolder and for a worktree", async () => {
  // The project in a subfolder of the repository: the entry of the repository, not the one of the subfolder.
  const sub = setup();
  const top = dirname(sub.root);
  gitInit(top);
  trust(sub, top);
  assert.deepEqual(await preflightOn(sub), [], "the entry at the Git main folder covers the project in its subfolder");
  trust(sub, sub.root);
  const only = await preflightOn(sub);
  assert.deepEqual(only.map((i) => i.level), ["error"], "the entry of the subfolder alone is not enough");
  assert.match(only[0].message, /accept the trust dialog/);
  // A project that is its own repository.
  const own = setup();
  gitInit(own.root);
  assert.deepEqual(await preflightOn(own), []);
  trust(own, dirname(own.root));
  assert.equal((await preflightOn(own)).length, 1, "a folder above a repository is not trusted by it");
  // A worktree of a trusted repository is trusted.
  const main = setup();
  gitInit(main.root);
  const git = (...args) => { const r = spawnSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args], { cwd: main.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  const tree = join(dirname(main.root), "tree");
  git("worktree", "add", "-q", tree, "-b", "other");
  assert.deepEqual(await preflightOn({ root: tree, config: main.config }), [], "the worktree has the main folder of its repository");
  trust(main, tree);
  assert.equal((await preflightOn({ root: tree, config: main.config })).filter((i) => i.level === "error").length, 1, "its own entry does not count");
});

test("preflight warns about missing allow rules, counts the user's settings, and says when a rule is only in settings.local.json", async () => {
  const none = setup({ settings: { allow: [] } });
  const [w] = await preflightOn(none);
  assert.equal(w.level, "warning");
  assert.match(w.message, /no allow rule for `Edit\(\/\*\*\)`, `git add`, `git commit`, `npm test`/);
  // The user's own settings count.
  assert.deepEqual(await preflightOn(setup({ settings: { allow: [] }, user: ["Edit(/**)", "Bash(git add:*)", "Bash(git commit:*)", "Bash(npm test:*)"] })), []);
  // A plain `Bash` allows every command.
  assert.deepEqual(await preflightOn(setup({ settings: { allow: ["Bash", "Edit"] } })), []);
  // settings.local.json does not count: a worktree has none – and the warning says that it is the only place.
  const local = setup({ settings: { allow: ["Edit(/**)", "Bash(git add *)"] }, local: ["Bash(git commit *)", "Bash(npm test)"] });
  const issues = await preflightOn(local);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "warning");
  assert.match(issues[0].message, /`git commit`, `npm test` is only in \.claude\/settings\.local\.json – the worktrees of the run do not have that file/);
  // Both kinds at once are two warnings; the test commands come from the profile.
  const both = setup({ settings: { allow: ["Edit(/**)"] }, local: ["Bash(git add *)"], profile: { commands: { lint: "npx eslint .", test: "npx vitest run" } } });
  const two = await preflightOn(both);
  assert.equal(two.length, 2);
  assert.match(two[0].message, /no allow rule for `git commit`, `npx eslint \.`, `npx vitest run`/);
  assert.match(two[1].message, /`git add` is only in \.claude\/settings\.local\.json/);
  // Nothing configured, nothing to ask for beyond git.
  assert.deepEqual(await preflightOn(setup({ profile: {}, settings: { allow: ["Edit(/**)", "Bash(git add *)", "Bash(git commit *)"] } })), []);
});

test("preflight: with dontAsk the rule to edit files is needed – `Edit` in any form, not `Write`, not in settings.local.json; acceptEdits needs none", async () => {
  const shell = ["Bash(git add *)", "Bash(git commit *)", "Bash(npm test)"];
  const w = await preflightOn(setup({ settings: { allow: shell } }));
  assert.deepEqual(w.map((i) => i.level), ["warning"]);
  assert.match(w[0].message, /^no allow rule for `Edit\(\/\*\*\)` in \.claude\/settings\.json or in the settings of the user/);
  assert.doesNotMatch(w[0].message, /git add/);
  for (const edit of ["Edit", "Edit(/**)", "Edit(src/**)"]) assert.deepEqual(await preflightOn(setup({ settings: { allow: [edit, ...shell] } })), [], edit);
  assert.equal((await preflightOn(setup({ settings: { allow: ["Write(/**)", ...shell] } }))).length, 1, "`Write(...)` alone is no edit rule");
  assert.equal((await preflightOn(setup({ settings: { allow: ["Write", ...shell] } }))).length, 1);
  assert.equal((await preflightOn(setup({ settings: { allow: ["Editor(/**)", ...shell] } }))).length, 1, "another tool name is no edit rule");
  // The user's settings count; settings.local.json alone gives the second warning.
  assert.deepEqual(await preflightOn(setup({ settings: { allow: shell }, user: ["Edit(/**)"] })), []);
  const local = await preflightOn(setup({ settings: { allow: shell }, local: ["Edit(/**)"] }));
  assert.deepEqual(local.map((i) => i.level), ["warning"]);
  assert.match(local[0].message, /^the allow rule for `Edit\(\/\*\*\)` is only in \.claude\/settings\.local\.json/);
  // Both kinds at once: the edit rule leads in each warning it belongs to.
  const mixed = await preflightOn(setup({ settings: { allow: [] }, local: ["Edit(/**)", "Bash(git add *)"] }));
  assert.equal(mixed.length, 2);
  assert.match(mixed[0].message, /no allow rule for `git commit`, `npm test`/);
  assert.match(mixed[1].message, /the allow rule for `Edit\(\/\*\*\)`, `git add` is only in \.claude\/settings\.local\.json/);
  // acceptEdits writes without a rule and says nothing about it.
  assert.deepEqual(await preflightOn(setup({ settings: { allow: shell } }), {}, { permissionMode: "acceptEdits" }), []);
  const accept = await preflightOn(setup({ settings: { allow: [] } }), {}, { permissionMode: "acceptEdits" });
  assert.equal(accept.length, 1);
  assert.doesNotMatch(accept[0].message, /`Edit/);
});

test("preflight warns once per story whose `touches` reach a nested `.claude/` the run cannot write", async () => {
  const on = (p, stories) => preflightOn(p, {}, {}, stories);
  const harmless = [{ id: "ST-001", touches: ["src/**", "workspace/.claude/skills/**", ".claude/skills/x"] }, { id: "ST-002", touches: [] }];
  assert.deepEqual(await on(setup(), harmless), []);
  const stories = [...harmless, { id: "ST-003", touches: ["workspace/.claude/settings.json", "workspace/.claude/agents/a.md", "pkg/.claude/**"] }, { id: "ST-004", touches: ["a/.claude"] }];
  const issues = await on(setup(), stories);
  assert.deepEqual(issues.map((i) => i.level), ["warning", "warning"]);
  assert.equal(issues[0].message, "ST-003 touches `workspace/.claude/settings.json`, `pkg/.claude/**` – Claude Code protects every `.claude/` folder and the run writes only `skills/`, `agents/` and `commands/` in a nested one; the builder will stop with a question there – write these files by hand or take them out of the story");
  assert.match(issues[1].message, /^ST-004 touches `a\/\.claude` – /);
});

test("preflight: with an `ask` rule for Edit or Write every nested `.claude/` entry is warned about", async () => {
  const stories = [{ id: "ST-001", touches: ["workspace/.claude/skills/**", ".claude/skills/x", "src/**"] }];
  for (const p of [setup({ settings: { allow: ["Edit", "Bash"], ask: ["Edit(docs/**)"] } }), setup()]) {
    const mine = join(p.config, "settings.json");
    if (!readFileSync(join(p.root, ".claude", "settings.json"), "utf8").includes('"ask"')) writeFileSync(mine, JSON.stringify({ permissions: { ask: ["Write"] } }));
    const issues = await preflightOn(p, {}, {}, stories);
    assert.deepEqual(issues.map((i) => i.level), ["warning"]);
    assert.match(issues[0].message, /^ST-001 touches `workspace\/\.claude\/skills\/\*\*` – .* and an `ask` rule for Edit or Write is set, so the run writes nothing under a nested `\.claude\/`; the builder/);
  }
  assert.deepEqual(await preflightOn(setup({ settings: { allow: ["Edit", "Bash"], ask: ["Bash(git push *)"] } }), {}, {}, stories), []);
});

test("the adapter writes nothing: no file API of the standard library that writes is used", () => {
  assert.doesNotMatch(source(), /writeFile|appendFile|mkdirSync|copyFile|renameSync|unlinkSync|rmSync/);
});

// --------------------------------------------------------------------------
// The pure parts
// --------------------------------------------------------------------------
test("readStream keeps the last result and the last rate_limit_info and passes over everything else", () => {
  const text = [
    "garbage", JSON.stringify({ type: "system", subtype: "init" }), JSON.stringify(limit("rejected", 5)), JSON.stringify({ type: "result", n: 1 }),
    "{not json", JSON.stringify({ type: "rate_limit_event" }), JSON.stringify(limit("allowed", 6)), JSON.stringify({ type: "result", n: 2 }), "",
  ].join("\n");
  assert.deepEqual(readStream(text), { result: { type: "result", n: 2 }, limit: { status: "allowed", resetsAt: 6, rateLimitType: "five_hour" } });
  assert.deepEqual(readStream(""), { result: null, limit: null });
});

test("limitWaitMs, resultCost and classifyError on their own", () => {
  assert.equal(limitWaitMs({ status: "rejected", resetsAt: 1000 }, 940_000), 120_000);
  assert.equal(limitWaitMs({ status: "allowed", resetsAt: 1000 }, 0), null);
  assert.equal(limitWaitMs(null, 0), null);
  assert.equal(resultCost({ model_usage_since_last_result: {}, total_cost_usd: 9 }, { previousTotal: 1 }), 0, "a call of no model cost nothing");
  assert.equal(resultCost({ model_usage_since_last_result: { m: { inputTokens: 1 } }, total_cost_usd: 2 }, null), 2, "a model without a cost: the total of a new session");
  assert.equal(resultCost({ total_cost_usd: 2 }, { previousTotal: 5 }), 0, "never negative");
  assert.equal(classifyError({ api_error_status: 401 }, { status: "rejected" }, 0).failure, "rate-limit", "a limit that is rejected is a limit");
  assert.equal(classifyError({ api_error_status: 418, result: "teapot" }, null, 0).detail, "418: teapot");
  assert.equal(describeDenial({}), "tool");
  assert.deepEqual(resultTokens({}), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("describeDenial is one line: a heredoc becomes a single line of single spaces, then it is clipped", () => {
  const command = "cat > notes.md <<'EOF'\n# Notes\n\n\tfirst  line\r\nsecond line\nEOF\n";
  assert.equal(describeDenial({ tool_name: "Bash", tool_input: { command } }), "Bash: cat > notes.md <<'EOF' # Notes first line second line EOF");
  assert.equal(describeDenial("a\nb\n\nc"), "a b c", "a denial that is a text as well");
  const long = describeDenial({ tool_name: "Bash", tool_input: { command: `cat <<EOF\n${"x\n".repeat(400)}EOF` } });
  assert.ok(!/[\r\n]/.test(long) && long.length <= 301, "clipped after the white space is folded");
});

// ---- helpers ---------------------------------------------------------------
function source() {
  return readFileSync(resolve(repo, ".claude", "orchestrator", "harness", "claude.ts"), "utf8");
}
