import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  classifyError, createOpenCodeAdapter, describePermission, extractJson, finished, messageText, MIN_VERSION, parseModel,
  parseVersion, REQUIRED_AGENTS, sumUsage,
} from "../.claude/orchestrator/harness/opencode.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, "fixtures", "orchestrator", "opencode-server.mjs");
const source = readFileSync(resolve(here, "..", ".claude", "orchestrator", "harness", "opencode.ts"), "utf8");
const scratch = () => mkdtempSync(join(tmpdir(), "kataster-opencode-"));

// --------------------------------------------------------------------------
// The adapter against the stand-in server. The fixture plays back the answers measured against OpenCode 2.4.1.
// --------------------------------------------------------------------------
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (condition, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (condition()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return condition();
};

function adapter(options = {}) {
  return createOpenCodeAdapter({ bin: process.execPath, args: [fixture], pollMs: 20, closeGraceMs: 300, ...options });
}

/** Opens an adapter on a scenario, runs `fn`, and always closes. `log()` is what the server was asked, in order. */
async function withServer(scenario, fn, options = {}) {
  const dir = scratch();
  const logFile = join(dir, "requests.jsonl");
  const a = adapter(options);
  await a.open(dir, { FAKE_OPENCODE_SCENARIO: JSON.stringify(scenario), FAKE_OPENCODE_LOG: logFile, KATASTER_ORCHESTRATED: "1" });
  const log = () => readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  try {
    return await fn(a, { dir, log });
  } finally {
    await a.close();
  }
}

const request = (dir, over = {}) => ({
  step: "implement", story: "ST-001", cwd: dir, agent: "story-builder", prompt: "build it", schema: {},
  model: null, session: null, env: { KATASTER_STORY: "ST-001", KATASTER_SLOT: "2" }, timeoutMs: 10_000,
  budgetUsd: null, signal: new AbortController().signal, ...over,
});
const reply = (text, extra = {}) => ({ messages: [{ text, tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 300, cacheWrite: 10 }, cost: 0.01 }], ...extra });
const READY = { result: "ready", summary: "done" };

test("a step ends in the JSON of the newest message, with its session and use", async () => {
  await withServer({ steps: [reply(JSON.stringify(READY))] }, async (a, { dir, log }) => {
    const r = await a.run(request(dir, { model: { model: "opencode-go/claude-haiku-5-5", effort: "high" } }));
    assert.equal(r.ok, true);
    assert.deepEqual(r.output, READY);
    assert.match(r.session, /^ses_fake/);
    assert.equal(r.text, JSON.stringify(READY));
    assert.deepEqual(r.denials, []);
    // Reasoning is billed as output; the cost is the message's own.
    assert.deepEqual(r.usage, { input: 100, output: 25, cacheRead: 300, cacheWrite: 10, costUsd: 0.01 });

    const requests = log().filter((e) => e.method);
    const create = requests.find((e) => e.method === "POST" && e.path === "/api/session");
    assert.deepEqual(create.body, {
      agent: "story-builder",
      model: { providerID: "opencode-go", id: "claude-haiku-5-5", variant: "high" },
      location: { directory: dir },
      permissions: [
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
    });
    // The environment: the whole one plus the run's variables – and never the password of the server.
    const env = requests.find((e) => e.method === "PUT" && e.path.endsWith("/environment")).body.variables;
    assert.equal(env.KATASTER_STORY, "ST-001");
    assert.equal(env.KATASTER_SLOT, "2");
    assert.equal(env.KATASTER_ORCHESTRATED, "1");
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.OPENCODE_SERVER_PASSWORD, undefined);
    assert.equal(requests.find((e) => e.path.endsWith("/prompt")).body.text, "build it");
    assert.ok(requests.every((e) => e.auth === "yes"), "every call carries the credentials");
    assert.ok(requests.every((e) => !e.path.includes("experimental")), "no experimental endpoint");
  });
});

test("without a model the session names none", async () => {
  await withServer({ steps: [reply("{}")] }, async (a, { dir, log }) => {
    await a.run(request(dir));
    assert.equal("model" in log().find((e) => e.path === "/api/session").body, false);
  });
});

test("JSON in a code block, or in a sentence, is found; text without JSON gives no output", async () => {
  const steps = [
    reply(`Here is the result:\n\n\`\`\`json\n${JSON.stringify(READY)}\n\`\`\`\n\nAnything else?`),
    reply(`I am done. ${JSON.stringify(READY)} – that is all.`),
    reply("I could not produce JSON, sorry."),
  ];
  await withServer({ steps }, async (a, { dir }) => {
    const first = await a.run(request(dir));
    assert.deepEqual(first.output, READY);
    const second = await a.run(request(dir));
    assert.deepEqual(second.output, READY);
    const third = await a.run(request(dir));
    assert.equal(third.ok, true);
    assert.equal(third.output, undefined);
    assert.equal(third.text, "I could not produce JSON, sorry.");
  });
});

test("an open permission request is refused and does not hold the step", async () => {
  const step = reply(JSON.stringify(READY), { permissions: [{ action: "shell", resource: "rm -rf build" }, { action: "edit", resource: ".claude/settings.json" }] });
  await withServer({ steps: [step] }, async (a, { dir, log }) => {
    const r = await a.run(request(dir, { timeoutMs: 5000 }));
    assert.equal(r.ok, true, "the step went on after the refusal");
    assert.deepEqual(r.denials, ["shell: rm -rf build", "edit: .claude/settings.json"]);
    const replies = log().filter((e) => /\/permission\/per_\d+\/reply$/.test(e.path ?? ""));
    assert.equal(replies.length, 2);
    for (const e of replies) {
      assert.equal(e.body.decision, "reject");
      assert.equal(e.body.message, "not allowed in an unattended run");
    }
  });
});

test("an expired key is `auth`, with what was used until then", async () => {
  const error = { type: "provider.auth", message: "This API key has expired.", status: 401 };
  await withServer({ steps: [{ messages: [{ error, tokens: { input: 7 } }], outcome: "failed" }] }, async (a, { dir }) => {
    const r = await a.run(request(dir));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "auth");
    assert.match(r.detail, /provider\.auth: This API key has expired/);
    assert.match(r.session, /^ses_fake/);
    assert.equal(r.usage.input, 7);
  });
});

test("a 429 is `rate-limit` and carries the wait the provider named", async () => {
  const error = { type: "provider.rate_limit", message: "slow down", status: 429, response: { headers: { "Retry-After": "42" } } };
  await withServer({ steps: [{ messages: [{ error }], outcome: "failed" }, { messages: [{ error: { ...error, response: {} } }], outcome: "failed" }] }, async (a, { dir }) => {
    const first = await a.run(request(dir));
    assert.equal(first.failure, "rate-limit");
    assert.equal(first.retryAfterMs, 42_000);
    const second = await a.run(request(dir));
    assert.equal(second.failure, "rate-limit");
    assert.equal(second.retryAfterMs, null);
  });
});

// What OpenCode 2.5.1 kept of an outage on 2026-12-16: no `status` beside the type, the 503 only in the body.
const OUTAGE = {
  type: "provider.internal", message: "server_error: Account authentication is unavailable",
  response: { body: '{"type":"error","sequence_number":0,"status":503,"code":"server_error","message":"Account authentication is unavailable"}' },
};

test("a provider that is down is `unavailable` and names the session that can go on", async () => {
  await withServer({ steps: [{ messages: [{ error: OUTAGE, tokens: { input: 7 } }], outcome: "failed" }] }, async (a, { dir }) => {
    const r = await a.run(request(dir));
    assert.equal(r.failure, "unavailable");
    assert.match(r.detail, /provider\.internal: server_error: Account authentication is unavailable/);
    assert.match(r.session, /^ses_fake/);
    assert.equal(r.retryAfterMs, null);
    assert.equal(r.usage.input, 7);
  });
});

test("a call that fails before the prompt is there is `unavailable` without a session: the prompt has to be sent again", async () => {
  await withServer({ createStatus: 503, steps: [{ promptStatus: 500 }] }, async (a, { dir }) => {
    const create = await a.run(request(dir));
    assert.deepEqual([create.failure, create.session], ["unavailable", null]);
    assert.match(create.detail, /create session: not now \(HTTP 503\)/);
    const prompt = await a.run(request(dir));
    assert.deepEqual([prompt.failure, prompt.session], ["unavailable", null]);
    assert.match(prompt.detail, /HTTP 500/);
  });
});

test("a 429 on the prompt itself is `rate-limit` too; a refused one is `crash`", async () => {
  await withServer({ steps: [{ promptStatus: 429 }, { promptStatus: 400 }, { messages: [{ error: { type: "provider.unknown", message: "boom" } }], outcome: "failed" }] }, async (a, { dir }) => {
    assert.equal((await a.run(request(dir))).failure, "rate-limit");
    const second = await a.run(request(dir));
    assert.equal(second.failure, "crash");
    assert.match(second.detail, /HTTP 400/);
    const third = await a.run(request(dir));
    assert.equal(third.failure, "crash");
    assert.match(third.detail, /provider\.unknown: boom/);
  });
});

test("a step past its deadline is interrupted and is `timeout`", async () => {
  await withServer({ steps: [{ hang: true }] }, async (a, { dir, log }) => {
    const started = Date.now();
    const r = await a.run(request(dir, { timeoutMs: 400 }));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "timeout");
    assert.ok(Date.now() - started < 5000);
    assert.ok(log().some((e) => e.method === "POST" && /\/interrupt$/.test(e.path)), "the session was interrupted");
  });
});

test("a stopped run interrupts the session and is `aborted`", async () => {
  await withServer({ steps: [{ hang: true }] }, async (a, { dir, log }) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const r = await a.run(request(dir, { signal: controller.signal }));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "aborted");
    assert.ok(log().some((e) => /\/interrupt$/.test(e.path ?? "")));
  });
});

test("a session that someone interrupted is `aborted`", async () => {
  await withServer({ steps: [{ messages: [{ text: "" }], outcome: "interrupted" }] }, async (a, { dir }) => {
    const r = await a.run(request(dir));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "aborted");
  });
});

test("a continued session counts only what the new prompt used", async () => {
  const steps = [reply('{"n":1}'), { messages: [{ text: '{"n":2}', tokens: { input: 40, output: 10, cacheRead: 500 }, cost: 0.5 }] }];
  await withServer({ steps }, async (a, { dir, log }) => {
    const first = await a.run(request(dir));
    assert.deepEqual(first.usage, { input: 100, output: 25, cacheRead: 300, cacheWrite: 10, costUsd: 0.01 });
    const second = await a.run(request(dir, { session: first.session, env: { KATASTER_STORY: "ST-001", KATASTER_SLOT: "3" } }));
    assert.equal(second.ok, true);
    assert.equal(second.session, first.session);
    assert.deepEqual(second.output, { n: 2 });
    assert.deepEqual(second.usage, { input: 40, output: 10, cacheRead: 500, cacheWrite: 0, costUsd: 0.5 });
    const requests = log().filter((e) => e.method);
    assert.equal(requests.filter((e) => e.method === "POST" && e.path === "/api/session").length, 1, "one session, two prompts");
    const envs = requests.filter((e) => e.method === "PUT");
    assert.equal(envs.at(-1).body.variables.KATASTER_SLOT, "3", "the continued session gets the new environment");
  });
});

test("a long session is read page by page; none of the step's messages is missed", async () => {
  const messages = Array.from({ length: 130 }, (_, i) => ({ text: i === 129 ? '{"last":true}' : `step ${i}`, tokens: { input: 1, output: 1 }, cost: 0.001 }));
  await withServer({ steps: [{ messages }] }, async (a, { dir, log }) => {
    const r = await a.run(request(dir));
    assert.deepEqual(r.output, { last: true });
    assert.equal(r.usage.input, 130);
    assert.equal(r.usage.output, 130);
    assert.ok(Math.abs(r.usage.costUsd - 0.13) < 1e-9);
    const pages = log().filter((e) => e.method === "GET" && /\/message$/.test(e.path));
    assert.equal(pages.length, 3);
    assert.match(pages[0].query, /order=desc/);
    assert.doesNotMatch(pages[1].query, /order=/, "a later page asks with the cursor alone");
  });
});

test("an unknown session is `session-not-found`", async () => {
  await withServer({ steps: [] }, async (a, { dir }) => {
    const r = await a.run(request(dir, { session: "ses_gone" }));
    assert.equal(r.ok, false);
    assert.equal(r.failure, "session-not-found");
    assert.equal(r.session, "ses_gone");
  });
});

test("a model without a provider is refused before anything starts", async () => {
  await withServer({ steps: [] }, async (a, { dir, log }) => {
    const r = await a.run(request(dir, { model: { model: "no-slash", effort: null } }));
    assert.equal(r.failure, "crash");
    assert.match(r.detail, /provider\/model/);
    // `open` looked at the agent list; no session was made and nothing was prompted.
    assert.equal(log().filter((e) => e.method && e.path !== "/api/agent").length, 0);
  });
});

test("`run` does not throw: not open, and a server that is gone, are replies", async () => {
  const dir = scratch();
  const closed = await adapter().run(request(dir));
  assert.equal(closed.ok, false);
  assert.equal(closed.failure, "crash");
  assert.match(closed.detail, /not open/);

  await withServer({ steps: [{ hang: true }] }, async (a, { dir: root, log }) => {
    const pid = log()[0].pid;
    const pending = a.run(request(root, { timeoutMs: 5000 }));
    await until(() => log().some((e) => /\/prompt$/.test(e.path ?? "")));
    process.kill(pid, "SIGKILL");
    const r = await pending;
    assert.equal(r.ok, false);
    assert.equal(r.failure, "crash");
  });
});

test("closing stops the server and what it started; the next call is a reply, not a hang", async () => {
  const dir = scratch();
  const logFile = join(dir, "requests.jsonl");
  const a = adapter();
  await a.open(dir, { FAKE_OPENCODE_SCENARIO: "{}", FAKE_OPENCODE_LOG: logFile });
  const { pid, grandchild } = JSON.parse(readFileSync(logFile, "utf8").split("\n")[0]);
  assert.ok(alive(pid) && alive(grandchild));
  await a.close();
  assert.equal(await until(() => !alive(pid) && !alive(grandchild)), true, "no process of the server is left");
  await a.close(); // twice is fine
  assert.equal((await a.run(request(dir))).failure, "crash");
});

test("a server that ignores SIGTERM is killed after the grace period", async () => {
  const dir = scratch();
  const logFile = join(dir, "requests.jsonl");
  const a = adapter({ closeGraceMs: 200 });
  await a.open(dir, { FAKE_OPENCODE_SCENARIO: JSON.stringify({ ignoreTerm: true }), FAKE_OPENCODE_LOG: logFile });
  const { pid, grandchild } = JSON.parse(readFileSync(logFile, "utf8").split("\n")[0]);
  // Not `Date.now()`: the system clock can be set back while the test waits (WSL does that).
  const started = performance.now();
  await a.close();
  assert.ok(performance.now() - started >= 150, "it waited for the grace period");
  assert.equal(await until(() => !alive(pid) && !alive(grandchild)), true);
});

test("a server that does not report an address is an error of `open`, and nothing is left running", async () => {
  const dir = scratch();
  const a = createOpenCodeAdapter({ bin: process.execPath, args: ["-e", "setInterval(() => {}, 1000)", "--"], startTimeoutMs: 300 });
  await assert.rejects(a.open(dir, {}), /did not report an address/);
  const b = createOpenCodeAdapter({ bin: process.execPath, args: ["-e", "console.error('port taken'); process.exit(3)", "--"] });
  await assert.rejects(b.open(dir, {}), /ended before it listened.*port taken/s);
  const c = createOpenCodeAdapter({ bin: join(dir, "no-such-program") });
  await assert.rejects(c.open(dir, {}), /cannot start/);
});

// --------------------------------------------------------------------------
// preflight: no model call
// --------------------------------------------------------------------------
async function preflightOn(scenario, options = {}) {
  const before = process.env.FAKE_OPENCODE_SCENARIO;
  process.env.FAKE_OPENCODE_SCENARIO = JSON.stringify(scenario);
  try {
    return await adapter(options).preflight(scratch());
  } finally {
    if (before === undefined) delete process.env.FAKE_OPENCODE_SCENARIO;
    else process.env.FAKE_OPENCODE_SCENARIO = before;
  }
}

test("preflight: a current OpenCode with the three agents has no issue", async () => {
  assert.deepEqual(await preflightOn({}), []);
});

test("preflight names the agents the repository lacks", async () => {
  const issues = await preflightOn({ agents: ["code-reviewer"] }, { agentWaitMs: 300, agentPollMs: 50 });
  assert.deepEqual(issues.map((i) => i.level), ["error", "error"]);
  assert.match(issues[0].message, /story-builder/);
  assert.match(issues[1].message, /acceptance-tester/);
  assert.deepEqual(REQUIRED_AGENTS, ["story-builder", "code-reviewer", "acceptance-tester"]);
});

test("preflight waits for a server that lists the project's agents late", async () => {
  // 2.4.1 answers `[]` to its first request and lists the agents about three seconds later.
  assert.deepEqual(await preflightOn({ agentsAfterMs: 400 }, { agentWaitMs: 5000, agentPollMs: 50 }), []);
  const issues = await preflightOn({ agentsAfterMs: 60_000 }, { agentWaitMs: 300, agentPollMs: 50 });
  assert.equal(issues.length, 3);
  assert.match(issues[0].message, /is missing in/);
});

test("preflight asks again when a cold server leaves the first requests unanswered, and gives up after agentAnswerMs", async () => {
  const quick = { requestTimeoutMs: 150, agentPollMs: 20 };
  assert.deepEqual(await preflightOn({ agentsSilentMs: 400 }, { ...quick, agentAnswerMs: 10_000 }), []);
  // The wait for a short list starts with the first answer: the silence before it does not use it up.
  assert.deepEqual(await preflightOn({ agentsSilentMs: 400, agentsAfterMs: 600 }, { ...quick, agentAnswerMs: 10_000, agentWaitMs: 5000 }), []);
  const issues = await preflightOn({ agentsSilentMs: 60_000 }, { ...quick, agentAnswerMs: 400 });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /does not list its agents: .*timeout/);
});

test("preflight waits for a slow `--version`, and a timeout does not say that OpenCode is not installed", async () => {
  assert.deepEqual(await preflightOn({ versionDelayMs: 300 }), []);
  const issues = await preflightOn({ versionDelayMs: 60_000 }, { versionTimeoutMs: 1000 });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /--version` gave no answer within 1 s/);
  assert.doesNotMatch(issues[0].message, /install/);
  // A cold start of 2.5.1 took 18 s for `--version` alone: the default leaves room for a slower disk.
  assert.match(source, /versionTimeoutMs: options\.versionTimeoutMs \?\? 120_000/);
});

test("preflight refuses a version before 2.4 and a program that is not there", async () => {
  const old = await preflightOn({ version: "2.3.9" });
  assert.equal(old.length, 1);
  assert.match(old[0].message, /2\.3\.9 is too old.*2\.4/);
  assert.equal((await preflightOn({ version: "2.4.0" })).length, 0);
  assert.equal((await preflightOn({ version: "3.0.0" })).length, 0);

  const missing = await createOpenCodeAdapter({ bin: join(scratch(), "no-such-opencode") }).preflight(scratch());
  assert.equal(missing.length, 1);
  assert.equal(missing[0].level, "error");
  assert.match(missing[0].message, /cannot run/);
});

test("preflight reports a server that does not start, and stops the one it started", async () => {
  const dir = scratch();
  const logFile = join(dir, "requests.jsonl");
  const before = process.env.FAKE_OPENCODE_LOG;
  process.env.FAKE_OPENCODE_LOG = logFile;
  try {
    const issues = await adapter().preflight(dir);
    assert.deepEqual(issues, []);
    const { pid, grandchild } = JSON.parse(readFileSync(logFile, "utf8").split("\n")[0]);
    assert.equal(await until(() => !alive(pid) && !alive(grandchild)), true, "the probe server is gone");
  } finally {
    if (before === undefined) delete process.env.FAKE_OPENCODE_LOG;
    else process.env.FAKE_OPENCODE_LOG = before;
  }
  const broken = await createOpenCodeAdapter({ bin: process.execPath, args: ["-e", "if (process.argv.includes('--version')) console.log('opencode v2.4.1'); else { console.error('no database'); process.exit(1); }", "--"] }).preflight(dir);
  assert.equal(broken.length, 1);
  assert.match(broken[0].message, /does not start.*no database/s);
});

// --------------------------------------------------------------------------
// The pure parts
// --------------------------------------------------------------------------
test("MIN_VERSION and the endpoints: nothing experimental is spoken to", () => {
  assert.deepEqual(MIN_VERSION, { major: 2, minor: 4 });
  const paths = [...source.matchAll(/["`](\/api\/[^"`?]*)/g)].map((m) => m[1]);
  assert.ok(paths.length >= 8, "the adapter names its endpoints in one file");
  assert.ok(paths.every((p) => !p.includes("experimental")));
});

test("parseModel splits at the first slash and takes the effort as the variant", () => {
  assert.deepEqual(parseModel({ model: "opencode-go/claude-haiku-5-5", effort: "high" }), { providerID: "opencode-go", id: "claude-haiku-5-5", variant: "high" });
  assert.deepEqual(parseModel({ model: "openrouter/anthropic/claude-sonnet", effort: null }), { providerID: "openrouter", id: "anthropic/claude-sonnet", variant: "default" });
  for (const bad of ["", "model", "/model", "provider/"]) assert.equal(parseModel({ model: bad, effort: null }), null, bad);
});

test("parseVersion", () => {
  assert.deepEqual(parseVersion("opencode v2.4.1\n"), { major: 2, minor: 4, patch: 1 });
  assert.deepEqual(parseVersion("3.10.0"), { major: 3, minor: 10, patch: 0 });
  assert.equal(parseVersion("opencode"), null);
});

test("extractJson: the whole text, the last block, braces; objects only", () => {
  assert.deepEqual(extractJson(' {"a":1}\n'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```\ntext\n```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```\nnow broken\n```json\n{oops\n```'), { a: 1 });
  assert.deepEqual(extractJson('Result: {"a":{"b":[1,2]}} done'), { a: { b: [1, 2] } });
  for (const text of ["", "plain", "[1,2]", "42", '{"a":', "} {"]) assert.equal(extractJson(text), undefined, text);
});

test("finished: busy after the prompt and idle since", () => {
  const t = (busy, idle) => ({ time: { busy, idle } });
  assert.equal(finished(t(1000, 1500), 900), true);
  assert.equal(finished(t(1000, 1000), 1000), true);
  assert.equal(finished(t(1000, 900), 900), false, "busy, not idle yet");
  assert.equal(finished(t(800, 900), 900), false, "that is the previous prompt");
  assert.equal(finished({ time: { created: 1 } }, 0), false);
  assert.equal(finished({}, 0), false);
});

test("the process ends with the server, not with the grace period", () => {
  const module = pathToFileURL(resolve(here, "..", ".claude", "orchestrator", "harness", "opencode.ts")).href;
  const code = `const { createOpenCodeAdapter } = await import(${JSON.stringify(module)});
    const a = createOpenCodeAdapter({ bin: process.execPath, args: [${JSON.stringify(fixture)}], closeGraceMs: 60_000 });
    console.log(JSON.stringify(await a.preflight(${JSON.stringify(scratch())})));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 20_000 });
  assert.equal(r.signal, null, "still running after 20 s: a timer holds the process");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
});

test("sumUsage counts only the messages since the prompt", () => {
  const m = (created, input, cost) => ({ time: { created }, tokens: { input, output: 1, reasoning: 2, cache: { read: 3, write: 4 } }, cost });
  assert.deepEqual(sumUsage([m(10, 5, 0.1), m(20, 7, 0.2), m(5, 100, 9)], 10), { input: 12, output: 6, cacheRead: 6, cacheWrite: 8, costUsd: 0.30000000000000004 });
  assert.deepEqual(sumUsage([], 0), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null });
  assert.equal(sumUsage([{ time: { created: 1 }, tokens: { input: 1 } }], 0).costUsd, null, "no cost field is no cost, not zero");
});

test("messageText joins the text parts and leaves reasoning and tools out", () => {
  assert.equal(messageText({ content: [{ type: "reasoning", text: "hmm" }, { type: "text", text: "a" }, { type: "tool", name: "shell" }, { type: "text", text: "b" }] }), "a\nb");
  assert.equal(messageText({ content: [] }), "");
  assert.equal(messageText({}), "");
});

test("classifyError", () => {
  assert.equal(classifyError({ type: "provider.auth", message: "expired", status: 401 }).failure, "auth");
  assert.equal(classifyError({ type: "x", status: 403 }).failure, "auth");
  assert.deepEqual(classifyError({ type: "provider.rate", status: 429, message: "m", response: { headers: { "retry-after": "3" } } }), { failure: "rate-limit", detail: "provider.rate: m", retryAfterMs: 3000 });
  assert.equal(classifyError({ status: 429, response: { headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" } } }).retryAfterMs, null);
  assert.equal(classifyError({ type: "aborted", message: "Step interrupted" }).failure, "aborted");
  assert.equal(classifyError({ type: "provider.overloaded", status: 529 }).failure, "unavailable");
  assert.deepEqual(classifyError({ type: "x", status: 503, message: "m", response: { headers: { "Retry-After": "5" } } }), { failure: "unavailable", detail: "x: m", retryAfterMs: 5000 });
  for (const type of ["provider.internal", "provider.transport", "provider.timeout"]) assert.equal(classifyError({ type }).failure, "unavailable", type);
  assert.equal(classifyError({ type: "provider.internal", status: 200, message: "Streaming response failed" }).failure, "unavailable");
  // Seen in real sessions: a refused request whose body says `server_error`. Waiting does not help it.
  assert.equal(classifyError({ type: "provider.invalid-request", status: 400, response: { body: '{"error":{"type":"server_error"}}' } }).failure, "crash");
  assert.equal(classifyError({ type: "provider.quota", status: 402 }).failure, "crash");
  assert.equal(classifyError({}).failure, "crash");
  assert.ok(classifyError({ message: "x".repeat(5000) }).detail.length < 600);
});

test("describePermission names the action and what it was for", () => {
  assert.equal(describePermission({ id: "per_1", action: "shell", resource: "git push" }), "shell: git push");
  assert.equal(describePermission({ permission: "edit", patterns: ["a", "b"] }), "edit: a, b");
  assert.equal(describePermission({ id: "per_2" }), "request");
});

test("describePermission is one line: a heredoc becomes a single line of single spaces, then it is clipped", () => {
  assert.equal(describePermission({ action: "shell", resource: "cat > a.md <<'EOF'\nline one\n\n\tline  two\nEOF\n" }), "shell: cat > a.md <<'EOF' line one line two EOF");
  assert.equal(describePermission({ permission: "edit", patterns: ["a\nb", "c"] }), "edit: a b, c");
  const long = describePermission({ action: "shell", resource: `cat <<EOF\n${"x\n".repeat(400)}EOF` });
  assert.ok(!/[\r\n]/.test(long) && long.length <= 301);
});
