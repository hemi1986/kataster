/**
 * The OpenCode adapter: one private `opencode serve` per run, spoken to with `fetch`. A step is a session; it ends in
 * a `StepReply` whatever happens – `run` never throws.
 *
 * Only endpoints without `experimental` in the path are used. The shapes below were measured against OpenCode 2.4.1:
 *
 *   POST /api/session                      { agent, model?, location, permissions } → { data: session }
 *   PUT  /api/session/{id}/environment     { variables } → 204   (not the bare map)
 *   POST /api/session/{id}/prompt          { text } → answers at once; the model works on
 *   GET  /api/session/{id}                 { data: { outcome, time: { busy, idle }, … } }
 *   GET  /api/session/{id}/message         { data: [message], cursor: { next } } – `limit` is at most 200, a page after
 *                                          the first is asked for with `cursor` alone (it carries `order`)
 *   GET  /api/session/{id}/permission      { data: [request] }
 *   POST /api/session/{id}/permission/{request}/reply   { decision, message }
 *   POST /api/session/{id}/interrupt       { interrupted }
 *   GET  /api/agent                        { data: [{ id }] }
 *
 * What a model says – the JSON of the step – is read from the text of its newest message. The adapter does not
 * validate it; `runStep` does. `request.schema` is the prompt's business (it names the shape), not the adapter's.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { trackChild } from "../store.ts";
import type { HarnessName } from "../types.ts";
import type {
  FailureKind, HarnessAdapter, ModelChoice, PreflightIssue, StepReply, StepRequest, StepUsage,
} from "./types.ts";

/** The OpenCode version the endpoints above were measured with; older ones are refused by `preflight`. */
export const MIN_VERSION = { major: 2, minor: 4 } as const;
/** The agents a run starts; `preflight` names the ones the repository lacks. */
export const REQUIRED_AGENTS = ["story-builder", "code-reviewer", "acceptance-tester"] as const;

export interface OpenCodeOptions {
  /** The program; `opencode` unless a test puts another one here. */
  bin?: string;
  /** Arguments in front of the ones the adapter passes (a script that stands in for the program). */
  args?: string[];
  /** Between two looks at a running step. Default 1 s. */
  pollMs?: number;
  /** How long `--version` may take – the first call, so a cold start has to load the whole program. Default 120 s: 18 s measured with 2.5.1. */
  versionTimeoutMs?: number;
  /** How long a server may take to say where it listens. Default 90 s: the first start after hours took 26 s (2.5.1). */
  startTimeoutMs?: number;
  /** After SIGTERM, before SIGKILL. Default 5 s. */
  closeGraceMs?: number;
  /** One HTTP call that is not a step. Default 30 s. */
  requestTimeoutMs?: number;
  /** How long the list of agents may stay short after the server's first answer (it loads them late). Default 30 s. */
  agentWaitMs?: number;
  /** How long a fresh server may leave the question for its agents unanswered altogether – a cold start. Default 120 s. */
  agentAnswerMs?: number;
  /** Between two looks at that list. Default 0.5 s. */
  agentPollMs?: number;
}

const ZERO: StepUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null };
const PASSWORD_VARIABLE = "OPENCODE_SERVER_PASSWORD";
const DENIED_BY_ORCHESTRATOR = "not allowed in an unattended run";

// --------------------------------------------------------------------------
// Pure parts
// --------------------------------------------------------------------------
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const asObject = (v: unknown): Json => (isObject(v) ? v : {});
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const clipText = (s: string, max = 500): string => (s.length > max ? `${s.slice(0, max)}…` : s);
/** One line: every run of white space, line breaks included (a heredoc), becomes one space – then the text is clipped. */
const oneLine = (s: string, max: number): string => clipText(s.replace(/\s+/g, " ").trim(), max);

/** `provider/model` split at the first `/` – a model ID may carry slashes itself. */
export function parseModel(choice: ModelChoice): { providerID: string; id: string; variant: string } | null {
  const slash = choice.model.indexOf("/");
  if (slash <= 0 || slash === choice.model.length - 1) return null;
  return {
    providerID: choice.model.slice(0, slash),
    id: choice.model.slice(slash + 1),
    variant: choice.effort ?? "default",
  };
}

/** The `x.y.z` of `opencode --version` (`opencode v2.4.1`), or null. */
export function parseVersion(output: string): { major: number; minor: number; patch: number } | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(output);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

const asJsonObject = (text: string): Json | undefined => {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The JSON object in a model's text: the whole text, else the last ```json block, else from the first `{` to the last
 * `}`. A model that wraps its answer in a sentence still gets through; text without an object is `undefined`.
 */
export function extractJson(text: string): Json | undefined {
  const whole = asJsonObject(text.trim());
  if (whole) return whole;
  const blocks = [...text.matchAll(/```json[^\S\n]*\n([\s\S]*?)```/gi)];
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const inBlock = asJsonObject(blocks[i][1].trim());
    if (inBlock) return inBlock;
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  return first >= 0 && last > first ? asJsonObject(text.slice(first, last + 1)) : undefined;
}

/** Whether a session has finished what was sent at `sentAt`: it went busy after that and has been idle since. */
export function finished(session: Json, sentAt: number): boolean {
  const time = asObject(session.time);
  const busy = num(time.busy);
  const idle = num(time.idle);
  return busy > 0 && busy >= sentAt && idle >= busy;
}

/** The tokens and cost of the assistant messages created since `sentAt`. A message counts its own use, not a total. */
export function sumUsage(messages: Json[], sentAt: number): StepUsage {
  const usage: StepUsage = { ...ZERO };
  let cost: number | null = null;
  for (const m of messages) {
    if (num(asObject(m.time).created) < sentAt) continue;
    const t = asObject(m.tokens);
    const cache = asObject(t.cache);
    usage.input += num(t.input);
    // Reasoning is billed as output and reported beside it (the same reading as `lib/metrics-opencode.ts`).
    usage.output += num(t.output) + num(t.reasoning);
    usage.cacheRead += num(cache.read);
    usage.cacheWrite += num(cache.write);
    if (typeof m.cost === "number" && Number.isFinite(m.cost)) cost = (cost ?? 0) + m.cost;
  }
  usage.costUsd = cost;
  return usage;
}

/** The text parts of a message, joined. */
export function messageText(message: Json): string {
  return asArray(message.content)
    .map(asObject)
    .filter((part) => part.type === "text")
    .map((part) => str(part.text))
    .join("\n");
}

/** One line for a permission request the run refused – for the summary that proposes new allow rules. */
export function describePermission(request: Json): string {
  const action = str(request.action) || str(request.permission) || str(request.tool) || "request";
  const resource = request.resource ?? request.pattern ?? request.patterns ?? request.target ?? request.title;
  const target = Array.isArray(resource) ? resource.map(String).join(", ") : typeof resource === "string" ? resource : "";
  return oneLine(target ? `${action}: ${target}` : action, 300);
}

/** Seconds in a `Retry-After` header to milliseconds; a date or nothing is null. */
function retryAfter(value: unknown): number | null {
  const seconds = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}

/**
 * Error types of a provider that is down for now. Measured with 2.5.1: an outage of the console is `provider.internal`
 * without a `status` (the 503 stands only in the response body), a broken stream is `provider.internal` with status 200.
 * The text is no sign: a refused request (400) can carry `server_error` in its body too.
 */
const UNAVAILABLE_TYPES: readonly string[] = ["provider.internal", "provider.transport", "provider.timeout"];

/** What the error of a failed message makes of the step. */
export function classifyError(error: Json): { failure: FailureKind; detail: string; retryAfterMs: number | null } {
  const type = str(error.type);
  const status = num(error.status);
  const message = str(error.message) || type || "the model call failed";
  const detail = clipText(type ? `${type}: ${message}` : message);
  if (type === "provider.auth" || status === 401 || status === 403) return { failure: "auth", detail, retryAfterMs: null };
  const headers = asObject(asObject(error.response).headers);
  const header = Object.entries(headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
  if (status === 429) return { failure: "rate-limit", detail, retryAfterMs: retryAfter(header) };
  if (type === "aborted") return { failure: "aborted", detail, retryAfterMs: null };
  if (status >= 500 || (UNAVAILABLE_TYPES.includes(type) && status < 400)) {
    return { failure: "unavailable", detail, retryAfterMs: retryAfter(header) };
  }
  return { failure: "crash", detail, retryAfterMs: null };
}

// --------------------------------------------------------------------------
// The private server
// --------------------------------------------------------------------------
interface Server {
  url: string;
  authorization: string;
  proc: ChildProcess;
  exited: Promise<void>;
  /** What the server printed last, for an error message. */
  tail: () => string;
  /** Takes the server out of the driver's records once its group is gone. */
  untrack: () => void;
}

interface Settings {
  bin: string;
  args: string[];
  pollMs: number;
  versionTimeoutMs: number;
  startTimeoutMs: number;
  closeGraceMs: number;
  requestTimeoutMs: number;
  agentWaitMs: number;
  agentAnswerMs: number;
  agentPollMs: number;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

function startServer(settings: Settings, root: string, env: Record<string, string>): Promise<Server> {
  const password = randomBytes(24).toString("hex");
  const proc = spawn(settings.bin, [...settings.args, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: root,
    env: { ...process.env, ...env, [PASSWORD_VARIABLE]: password },
    // Its own process group, so closing it takes the tools it started along – and nobody else's.
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const untrack = trackChild(proc.pid);
  let output = "";
  let listening = false;
  const exited = new Promise<void>((resolve) => { proc.once("exit", () => resolve()); proc.once("error", () => resolve()); });
  const tail = () => output.slice(-1500).trim();
  return new Promise<Server>((resolve, reject) => {
    const fail = (message: string) => {
      killGroup(proc, "SIGKILL");
      untrack();
      reject(new Error(`${message}${tail() ? `: ${tail()}` : ""}`));
    };
    const timer = setTimeout(
      () => fail(`opencode serve did not report an address within ${Math.round(settings.startTimeoutMs / 1000)} s`),
      settings.startTimeoutMs,
    );
    const onData = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-8000);
      if (listening) return;
      const m = /server listening on (https?:\/\/\S+)/.exec(output);
      if (!m) return;
      listening = true;
      clearTimeout(timer);
      const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
      resolve({ url: m[1].replace(/\/+$/, ""), authorization, proc, exited, tail, untrack });
    };
    proc.stdout?.on("data", onData);
    proc.stderr?.on("data", onData);
    proc.once("error", (e) => { clearTimeout(timer); untrack(); reject(new Error(`cannot start ${settings.bin}: ${e.message}`)); });
    proc.once("exit", (code, signal) => {
      if (listening) return;
      clearTimeout(timer);
      killGroup(proc, "SIGKILL");
      untrack();
      reject(new Error(`opencode serve ended before it listened (${signal ?? `exit ${code}`})${tail() ? `: ${tail()}` : ""}`));
    });
  });
}

/** Signal the server's process group; a platform or a process without one gets the process itself. */
function killGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.pid === undefined) return;
  try {
    if (process.platform === "win32") proc.kill(signal);
    else process.kill(-proc.pid, signal);
  } catch {
    try { proc.kill(signal); } catch { /* already gone */ }
  }
}

async function stopServer(server: Server, graceMs: number): Promise<void> {
  const gone = server.proc.exitCode !== null || server.proc.signalCode !== null;
  if (!gone) killGroup(server.proc, "SIGTERM");
  // The grace period ends with the server: a timer left running would keep the process alive for the rest of it.
  const waiting = new AbortController();
  const timedOut = await Promise.race([server.exited.then(() => false), sleep(graceMs, waiting.signal).then(() => true)]);
  waiting.abort();
  // The leader may have left while a tool it started has not, so the group is always sent SIGKILL at the end –
  // right after the leader's exit its group ID cannot belong to anyone else yet.
  killGroup(server.proc, "SIGKILL");
  if (timedOut) await Promise.race([server.exited, sleep(2000)]);
  server.untrack();
  server.proc.stdout?.destroy();
  server.proc.stderr?.destroy();
}

// --------------------------------------------------------------------------
// HTTP
// --------------------------------------------------------------------------
interface Answer {
  /** 0: the server could not be reached. */
  status: number;
  body: unknown;
  headers: Headers | null;
}

async function call(
  server: Server, method: string, path: string, body: unknown, timeoutMs: number, signal?: AbortSignal,
): Promise<Answer> {
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  try {
    const res = await fetch(`${server.url}${path}`, {
      method,
      headers: {
        authorization: server.authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any(signals),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* a body that is not JSON stays text */ }
    return { status: res.status, body: parsed, headers: res.headers };
  } catch (e) {
    return { status: 0, body: { message: e instanceof Error ? e.message : String(e) }, headers: null };
  }
}

const ok = (a: Answer): boolean => a.status >= 200 && a.status < 300;
/** The payload: servers wrap it in `data`. */
const data = (a: Answer): unknown => (isObject(a.body) && "data" in a.body ? a.body.data : a.body);
const errorText = (a: Answer): string => {
  const b = asObject(a.body);
  return clipText(str(b.message) || (typeof a.body === "string" ? a.body : "") || `HTTP ${a.status}`);
};

// --------------------------------------------------------------------------
// The adapter
// --------------------------------------------------------------------------
export function createOpenCodeAdapter(options: OpenCodeOptions = {}): HarnessAdapter {
  const settings: Settings = {
    bin: options.bin ?? "opencode",
    args: options.args ?? [],
    pollMs: options.pollMs ?? 1000,
    versionTimeoutMs: options.versionTimeoutMs ?? 120_000,
    startTimeoutMs: options.startTimeoutMs ?? 90_000,
    closeGraceMs: options.closeGraceMs ?? 5000,
    requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    agentWaitMs: options.agentWaitMs ?? 30_000,
    agentAnswerMs: options.agentAnswerMs ?? 120_000,
    agentPollMs: options.agentPollMs ?? 500,
  };
  let server: Server | null = null;
  let openEnv: Record<string, string> = {};

  /**
   * A fresh server answers `[]` to its first request and lists the project's agents a few seconds later (measured with
   * 2.4.1: ~3 s). Ask again until the required three are there; only a list that stays short is a finding.
   * After a cold start a request can stay unanswered longer than one call may take (measured with 2.5.1: over 30 s): as
   * long as the server runs, no answer is a reason to ask again. An HTTP error is an answer and reported at once.
   */
  const awaitAgents = async (srv: Server): Promise<{ missing: string[]; error: string | null }> => {
    const giveUp = Date.now() + settings.agentAnswerMs;
    let deadline: number | null = null;
    for (;;) {
      const a = await call(srv, "GET", "/api/agent", undefined, settings.requestTimeoutMs);
      const running = srv.proc.exitCode === null && srv.proc.signalCode === null;
      if (a.status === 0 && running && Date.now() < giveUp) {
        await new Promise((r) => setTimeout(r, settings.agentPollMs));
        continue;
      }
      if (!ok(a)) return { missing: [], error: errorText(a) };
      deadline ??= Date.now() + settings.agentWaitMs;
      const known = new Set(asArray(data(a)).map((x) => str(asObject(x).id)));
      const missing: string[] = REQUIRED_AGENTS.filter((agent) => !known.has(agent));
      if (missing.length === 0 || Date.now() >= deadline) return { missing, error: null };
      await new Promise((r) => setTimeout(r, settings.agentPollMs));
    }
  };

  const failed = (
    session: string | null, failure: FailureKind, detail: string, usage: StepUsage = ZERO, retryAfterMs: number | null = null,
  ): StepReply => ({ ok: false, session, failure, detail, retryAfterMs, usage });

  /**
   * A call that did not succeed, as the failure it means for a step. `prompted`: the session has the prompt of this step
   * – only then does an `unavailable` name it.
   */
  const callFailure = async (session: string | null, what: string, a: Answer, prompted = false): Promise<StepReply> => {
    const tag = str(asObject(a.body)._tag);
    if (a.status === 404 && session !== null && tag !== "PermissionNotFoundError") {
      return failed(session, "session-not-found", `${what}: ${errorText(a)}`);
    }
    if (a.status === 429) {
      return failed(session, "rate-limit", `${what}: ${errorText(a)}`, ZERO, retryAfter(a.headers?.get("retry-after")));
    }
    if (a.status === 0) {
      // A lost connection is often the first sign of a server that just ended: its exit arrives a moment later.
      if (server) await Promise.race([server.exited, sleep(500)]);
      // Waiting brings no server back that ended, so that stays a crash.
      if (!server || server.proc.exitCode !== null || server.proc.signalCode !== null) {
        return failed(session, "crash", `${what}: the opencode server ended (${server?.tail() || "no output"})`);
      }
      return failed(prompted ? session : null, "unavailable", `${what}: ${errorText(a)}`);
    }
    if (a.status >= 500) {
      return failed(prompted ? session : null, "unavailable", `${what}: ${errorText(a)} (HTTP ${a.status})`, ZERO, retryAfter(a.headers?.get("retry-after")));
    }
    return failed(session, "crash", `${what}: ${errorText(a)} (HTTP ${a.status})`);
  };

  /** All assistant messages since `sentAt`, newest first, across pages. */
  async function messagesSince(srv: Server, session: string, sentAt: number): Promise<Json[] | Answer> {
    const found: Json[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 500; page += 1) {
      const query: string = cursor
        ? `type=assistant&limit=50&cursor=${encodeURIComponent(cursor)}`
        : "type=assistant&order=desc&limit=50";
      const a = await call(srv, "GET", `/api/session/${session}/message?${query}`, undefined, settings.requestTimeoutMs);
      if (!ok(a)) return a;
      const batch = asArray(data(a)).map(asObject);
      let older = false;
      for (const m of batch) {
        if (num(asObject(m.time).created) >= sentAt) found.push(m);
        else older = true;
      }
      const next = asObject(asObject(a.body).cursor).next;
      if (older || typeof next !== "string" || !next || batch.length === 0) break;
      cursor = next;
    }
    return found;
  }

  async function interrupt(srv: Server, session: string): Promise<void> {
    await call(srv, "POST", `/api/session/${session}/interrupt`, undefined, settings.requestTimeoutMs);
  }

  /** After an interrupt: give the session a moment to stop, so no tool of it outlives the reply. */
  async function settle(srv: Server, session: string, sentAt: number): Promise<void> {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const a = await call(srv, "GET", `/api/session/${session}`, undefined, settings.requestTimeoutMs);
      if (!ok(a) || finished(asObject(data(a)), sentAt)) return;
      await sleep(Math.min(settings.pollMs, 250));
    }
  }

  async function step(request: StepRequest, srv: Server): Promise<StepReply> {
    const deadline = Date.now() + request.timeoutMs;
    const model = request.model ? parseModel(request.model) : null;
    if (request.model && !model) {
      return failed(request.session, "crash", `model "${request.model.model}" is not provider/model`);
    }
    let session = request.session;
    if (session === null) {
      const created = await call(srv, "POST", "/api/session", {
        agent: request.agent,
        ...(model ? { model } : {}),
        location: { directory: request.cwd },
        permissions: [
          { action: "question", resource: "*", effect: "deny" },
          { action: "subagent", resource: "*", effect: "deny" },
        ],
      }, settings.requestTimeoutMs, request.signal);
      if (!ok(created)) return callFailure(null, "create session", created);
      const id = str(asObject(data(created)).id);
      if (!id) return failed(null, "crash", "create session: the answer carries no session id");
      session = id;
    }

    const variables: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...process.env, ...openEnv, ...request.env })) {
      if (typeof v === "string" && k !== PASSWORD_VARIABLE) variables[k] = v;
    }
    const env = await call(srv, "PUT", `/api/session/${session}/environment`, { variables }, settings.requestTimeoutMs, request.signal);
    if (!ok(env)) return callFailure(session, "set environment", env);

    const sentAt = Date.now();
    const prompt = await call(
      srv, "POST", `/api/session/${session}/prompt`, { text: request.prompt },
      Math.max(1000, deadline - sentAt), request.signal,
    );
    if (request.signal.aborted) { await interrupt(srv, session); return failed(session, "aborted", "the run was stopped"); }
    if (!ok(prompt)) {
      // The answer may be lost and the prompt not: nothing of it may run on beside the next attempt.
      if (prompt.status === 0) await interrupt(srv, session);
      if (Date.now() >= deadline) return failed(session, "timeout", `send prompt: ${errorText(prompt)}`);
      return callFailure(session, "send prompt", prompt);
    }

    const denials: string[] = [];
    const answered = new Set<string>();
    let state: Json = {};
    for (;;) {
      if (request.signal.aborted) {
        await interrupt(srv, session);
        await settle(srv, session, sentAt);
        return failed(session, "aborted", "the run was stopped");
      }
      if (Date.now() >= deadline) {
        await interrupt(srv, session);
        await settle(srv, session, sentAt);
        const waited = request.timeoutMs >= 60_000 ? `${Math.round(request.timeoutMs / 60_000)} min` : `${request.timeoutMs} ms`;
        return failed(session, "timeout", `no result within ${waited}`);
      }
      // A question for a person nobody has: refused, so the step goes on without it.
      const pending = await call(srv, "GET", `/api/session/${session}/permission`, undefined, settings.requestTimeoutMs);
      if (ok(pending)) {
        for (const p of asArray(data(pending)).map(asObject)) {
          const id = str(p.id);
          if (!id || answered.has(id)) continue;
          answered.add(id);
          denials.push(describePermission(p));
          await call(
            srv, "POST", `/api/session/${session}/permission/${id}/reply`,
            { decision: "reject", message: DENIED_BY_ORCHESTRATOR }, settings.requestTimeoutMs,
          );
        }
      }
      const looked = await call(srv, "GET", `/api/session/${session}`, undefined, settings.requestTimeoutMs);
      if (!ok(looked)) {
        await interrupt(srv, session);
        await settle(srv, session, sentAt);
        return callFailure(session, "read session", looked, true);
      }
      state = asObject(data(looked));
      if (finished(state, sentAt)) break;
      await sleep(settings.pollMs, request.signal);
    }

    const read = await messagesSince(srv, session, sentAt);
    if (!Array.isArray(read)) return callFailure(session, "read messages", read, true);
    const usage = sumUsage(read, sentAt);
    const outcome = str(state.outcome);

    if (outcome === "interrupted") {
      return failed(session, "aborted", "the session was interrupted", usage);
    }
    if (outcome === "failed") {
      const withError = read.find((m) => isObject(m.error));
      const c = classifyError(withError ? asObject(withError.error) : {});
      return failed(session, c.failure, c.detail, usage, c.retryAfterMs);
    }
    const newest = read.find((m) => messageText(m).trim() !== "");
    const text = newest ? messageText(newest) : "";
    return { ok: true, session, output: extractJson(text), text, usage, denials };
  }

  return {
    name: "opencode" as HarnessName,

    async preflight(root) {
      const issues: PreflightIssue[] = [];
      const v = spawnSync(settings.bin, [...settings.args, "--version"], { cwd: root, encoding: "utf8", timeout: settings.versionTimeoutMs });
      if ((v.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
        issues.push({
          level: "error",
          message: `\`${settings.bin} --version\` gave no answer within ${Math.round(settings.versionTimeoutMs / 1000)} s – the program is there but does not start; run it by hand to see why`,
        });
        return issues;
      }
      if (v.error || v.status !== 0) {
        issues.push({
          level: "error",
          message: `cannot run \`${settings.bin} --version\`: ${v.error?.message ?? (v.stderr.trim() || `exit ${v.status}`)} – install OpenCode ${MIN_VERSION.major}.${MIN_VERSION.minor} or newer`,
        });
        return issues;
      }
      const version = parseVersion(v.stdout);
      if (!version) {
        issues.push({ level: "error", message: `cannot read the OpenCode version from "${clipText(v.stdout.trim(), 80)}"` });
        return issues;
      }
      if (version.major < MIN_VERSION.major || (version.major === MIN_VERSION.major && version.minor < MIN_VERSION.minor)) {
        issues.push({
          level: "error",
          message: `OpenCode ${version.major}.${version.minor}.${version.patch} is too old – the orchestrator needs ${MIN_VERSION.major}.${MIN_VERSION.minor} or newer`,
        });
        return issues;
      }
      let probe: Server;
      try {
        probe = await startServer(settings, root, {});
      } catch (e) {
        issues.push({ level: "error", message: `opencode serve does not start: ${e instanceof Error ? e.message : String(e)}` });
        return issues;
      }
      try {
        const { missing, error } = await awaitAgents(probe);
        if (error) issues.push({ level: "error", message: `opencode serve does not list its agents: ${error}` });
        for (const agent of missing) {
          issues.push({ level: "error", message: `OpenCode agent \`${agent}\` is missing in ${root} – run \`kataster upgrade\`` });
        }
      } finally {
        await stopServer(probe, settings.closeGraceMs);
      }
      return issues;
    },

    async open(root, env) {
      if (server) return;
      openEnv = { ...env };
      server = await startServer(settings, root, env);
      // The first step must not meet a server that has not loaded the agents yet; if they never show, the step says so.
      await awaitAgents(server).catch(() => undefined);
    },

    async run(request) {
      const srv = server;
      if (!srv) return failed(request.session, "crash", "the OpenCode adapter is not open");
      try {
        return await step(request, srv);
      } catch (e) {
        return failed(request.session, "crash", `unexpected: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async close() {
      const srv = server;
      server = null;
      if (srv) await stopServer(srv, settings.closeGraceMs);
    },
  };
}
