#!/usr/bin/env node
// A stand-in for `opencode`: `--version` and `serve --hostname H --port 0`. It plays back the answers measured against
// OpenCode 2.4.1 (see the header of `.claude/orchestrator/harness/opencode.ts`) and records what it was asked.
//
// Scenario, as JSON in FAKE_OPENCODE_SCENARIO:
//   { version?, versionDelayMs?, agents?: [id], agentsAfterMs?, agentsSilentMs?, steps: [step] }   one step per prompt, in order
//   versionDelayMs: `--version` answers only after this long (a cold start loads the whole program first).
//   agentsAfterMs: the project's agents show in GET /api/agent only this long after the first request (2.4.1 answers `[]`
//   to the first one and lists them ~3 s later); the built-in `build` agent is there at once.
//   agentsSilentMs: GET /api/agent gets no answer at all this long after the first request (a cold start, 2.5.1).
//   createStatus: POST /api/session answers the first request with this status.
//   step: { delayMs?, hang?, permissions?: [{ action, resource }], messages?: [message], outcome?, error?, promptStatus?,
//           promptHeaders? }
//   message: { text?, tokens?: {input,output,reasoning,cacheRead,cacheWrite}, cost?, error? }
// FAKE_OPENCODE_LOG: a file the server appends one JSON line per request to (and a first line with its pid).
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const scenario = JSON.parse(process.env.FAKE_OPENCODE_SCENARIO ?? "{}");
const logFile = process.env.FAKE_OPENCODE_LOG;
const log = (entry) => { if (logFile) appendFileSync(logFile, `${JSON.stringify(entry)}\n`); };

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  if (scenario.versionDelayMs) await new Promise((resolve) => setTimeout(resolve, scenario.versionDelayMs));
  console.log(`opencode v${scenario.version ?? "2.4.1"}`);
  process.exit(0);
}
if (argv[0] !== "serve") {
  console.error(`unexpected arguments: ${argv.join(" ")}`);
  process.exit(2);
}

const password = process.env.OPENCODE_SERVER_PASSWORD;
const agents = scenario.agents ?? ["story-builder", "code-reviewer", "acceptance-tester"];
let firstRequestAt = null;
const steps = [...(scenario.steps ?? [])];
const sessions = new Map();
let counter = 0;
let stamp = 0;
/** Strictly increasing, so two messages in one millisecond keep their order. */
// Every stamp is later than the one before, and never ahead of the real clock: the adapter compares them with its own
// `Date.now()`, and a message from the future would count for the next prompt too.
const now = () => {
  let t = Date.now();
  while (t <= stamp) t = Date.now();
  stamp = t;
  return stamp;
};

// A tool of the model that outlives its server unless the whole group is stopped.
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
log({ pid: process.pid, grandchild: grandchild.pid });

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const notFound = (res, id) => json(res, 404, { _tag: "SessionNotFoundError", sessionID: id, message: `Session not found: ${id}` });

function assistantMessage(session, m, at) {
  return {
    id: `msg_${String(at).padStart(14, "0")}`,
    time: { created: at, completed: at },
    type: "assistant",
    agent: session.agent,
    content: m.text === undefined ? [] : [{ type: "text", text: m.text }],
    finish: m.error ? "error" : "stop",
    cost: m.cost ?? 0,
    tokens: {
      input: m.tokens?.input ?? 0, output: m.tokens?.output ?? 0, reasoning: m.tokens?.reasoning ?? 0,
      cache: { read: m.tokens?.cacheRead ?? 0, write: m.tokens?.cacheWrite ?? 0 },
    },
    ...(m.error ? { error: m.error } : {}),
  };
}

function finish(session, step) {
  for (const m of step.messages ?? [{ text: "{}" }]) session.messages.push(assistantMessage(session, m, now()));
  session.outcome = step.outcome ?? "succeeded";
  session.time.idle = now();
  session.time.updated = session.time.idle;
  session.tokens = session.messages.reduce((t, m) => ({
    ...t, input: t.input + m.tokens.input, output: t.output + m.tokens.output,
  }), { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } });
  session.running = null;
}

function startStep(session, step) {
  session.time.busy = now();
  session.outcome = undefined;
  const run = () => {
    if (step.hang) return;
    // Waits for every question to be answered, as the real server does.
    if (session.permissions.some((p) => !p.reply)) { session.running = setTimeout(run, 20); return; }
    finish(session, step);
  };
  for (const p of step.permissions ?? []) {
    session.permissions.push({ id: `per_${++counter}`, action: p.action, resource: p.resource, reply: null });
  }
  session.running = setTimeout(run, step.delayMs ?? 30);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body;
    const raw = Buffer.concat(chunks).toString("utf8");
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    log({ method: req.method, path: url.pathname, query: url.search, body, auth: req.headers.authorization ? "yes" : "no" });
    const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    if (req.headers.authorization !== expected) return json(res, 401, { _tag: "UnauthorizedError", message: "Authentication required" });

    if (url.pathname.includes("experimental")) return json(res, 404, { message: "no such endpoint" });
    if (req.method === "GET" && url.pathname === "/api/agent") {
      firstRequestAt ??= Date.now();
      if (scenario.agentsSilentMs && Date.now() - firstRequestAt < scenario.agentsSilentMs) return;
      const loaded = !scenario.agentsAfterMs || Date.now() - firstRequestAt >= scenario.agentsAfterMs;
      return json(res, 200, { location: { directory: process.cwd() }, data: loaded ? agents.map((id) => ({ id, mode: "subagent" })) : [] });
    }
    if (req.method === "POST" && url.pathname === "/api/session") {
      if (scenario.createStatus) {
        const status = scenario.createStatus;
        scenario.createStatus = null;
        return json(res, status, { message: "not now" });
      }
      const id = `ses_fake${++counter}`;
      sessions.set(id, {
        id, agent: body?.agent, model: body?.model, location: body?.location, permissions: [], messages: [],
        time: { created: now(), updated: now() }, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0, running: null, env: null,
      });
      return json(res, 200, { data: sessions.get(id) });
    }
    const m = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
    if (!m) return json(res, 404, { message: "no such endpoint" });
    const session = sessions.get(m[1]);
    if (!session) return notFound(res, m[1]);
    const sub = m[2] ?? "";

    if (req.method === "GET" && sub === "") {
      const { running, messages, permissions, env, ...shown } = session;
      return json(res, 200, { data: shown });
    }
    if (req.method === "PUT" && sub === "environment") {
      if (!body || typeof body.variables !== "object") {
        return json(res, 400, { _tag: "InvalidRequestError", message: 'Missing key\n  at ["variables"]', kind: "Payload" });
      }
      session.env = body.variables;
      return json(res, 204);
    }
    if (req.method === "POST" && sub === "prompt") {
      const step = steps.shift() ?? { messages: [{ text: "{}" }] };
      if (step.promptStatus) {
        return json(res, step.promptStatus, { message: "rejected" });
      }
      startStep(session, step);
      return json(res, 200, { data: { id: `msg_${now()}`, sessionID: session.id, type: "user", payload: { text: body?.text } } });
    }
    if (req.method === "GET" && sub === "permission") {
      return json(res, 200, { data: session.permissions.filter((p) => !p.reply).map(({ reply, ...p }) => p) });
    }
    const reply = /^permission\/([^/]+)\/reply$/.exec(sub);
    if (req.method === "POST" && reply) {
      const p = session.permissions.find((x) => x.id === reply[1]);
      if (!p) return json(res, 404, { _tag: "PermissionNotFoundError", requestID: reply[1], message: `Permission request not found: ${reply[1]}` });
      p.reply = body;
      return json(res, 200, { data: true });
    }
    if (req.method === "POST" && sub === "interrupt") {
      if (session.running !== null || session.time.busy > (session.time.idle ?? 0)) {
        clearTimeout(session.running);
        session.running = null;
        session.outcome = "interrupted";
        session.time.idle = now();
        return json(res, 200, { interrupted: true });
      }
      return json(res, 200, { interrupted: false });
    }
    if (req.method === "GET" && sub === "message") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      if (!(limit >= 1 && limit <= 200)) {
        return json(res, 400, { _tag: "InvalidRequestError", message: 'Expected a value less than or equal to 200\n  at ["limit"]' });
      }
      const cursor = url.searchParams.get("cursor");
      if (cursor && url.searchParams.get("order")) return json(res, 400, { _tag: "InvalidCursorError", message: "order comes with the cursor" });
      const type = url.searchParams.get("type");
      const all = session.messages.filter((x) => !type || x.type === type).reverse();
      const start = cursor ? Number(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")).offset) : 0;
      const page = all.slice(start, start + limit);
      const next = start + limit < all.length ? Buffer.from(JSON.stringify({ offset: start + limit })).toString("base64url") : null;
      return json(res, 200, { data: page, cursor: { previous: null, next } });
    }
    return json(res, 404, { message: "no such endpoint" });
  });
});

server.listen(0, "127.0.0.1", () => {
  console.log(`server listening on http://127.0.0.1:${server.address().port}`);
});
// `ignoreTerm`: a server that does not stop when asked, so the adapter has to use SIGKILL.
process.on("SIGTERM", () => { if (!scenario.ignoreTerm) process.exit(0); });
