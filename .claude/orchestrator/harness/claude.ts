/**
 * The Claude adapter: one `claude -p` process per step, the prompt on stdin, the answer read from its `stream-json`
 * output. A step ends in a `StepReply` whatever happens – `run` never throws.
 *
 * Measured with Claude Code 2.1.348 (2026-12-15 and 2026-12-16). What is not measured is marked `[not measured]`.
 *
 *   claude -p --agent A --output-format stream-json --verbose --json-schema S --permission-mode M
 *          --disallowedTools … --strict-mcp-config [--mcp-config <cwd>/.mcp.json]
 *          (--session-id UUID | --resume ID) [--model X] [--effort E] [--max-budget-usd N]
 *
 *   - stdout is one JSON object per line. Only two kinds matter: the last `type: "result"` and the last
 *     `rate_limit_info` of a `type: "rate_limit_event"`. Other and unreadable lines are passed over.
 *   - An agent with a `tools:` list gets `structured_output` only when `StructuredOutput` is in the list. `preflight`
 *     checks the three agents; without the field the text is searched for the JSON (`extractJson`).
 *   - `usage` is the use of this call, also after `--resume`. `model_usage_since_last_result` holds the cost of this
 *     call per model (`costUSD`); `total_cost_usd` and `modelUsage` are cumulative after `--resume`.
 *   - `--max-budget-usd` counts one call, also after `--resume`; a remaining budget above zero goes in unchanged. Zero or
 *     less is refused by the program itself ("must be a number greater than 0", exit 1, no result line), so the adapter
 *     starts no process and answers `budget`.
 *   - A call that fails before the model: exit 1, no result line, the reason on stderr only (an unknown agent). A
 *     resume of an unknown session: `startup_failure_reason: "resume_target_not_found"` or an `errors` entry that starts
 *     with "No conversation found with session ID". An unknown model: `subtype: "success"` with `is_error: true` and
 *     `api_error_status: 404`. `error_max_budget_usd` has `is_error: true` and `usage` of zeros.
 *   - `rate_limit_info.status` is `allowed`, `allowed_warning` or `rejected`; only `rejected` is a limit
 *     (`rejected` itself is [not measured]: it needs a full limit).
 *   - After SIGTERM no result line comes.
 *
 * Protected paths, measured with Claude Code 2.1.353 (2026-12-19), `claude -p`:
 *
 *   - Every path with a `.claude/` segment at any depth is protected (also `skills/`, `agents/`, `commands/` below it),
 *     and `.vscode/`; documented as well: `.git`, `.idea`, `.husky`, `.cargo`, `.devcontainer`, `.yarn`, `.mvn`.
 *   - The check runs before the allow rules. No allow rule (`Edit(/workspace/.claude/**)`, `Edit(**\/.claude/**)`,
 *     `Write(...)`), no `--add-dir` and no `PreToolUse` hook with `allow` lifts it. `dontAsk` and `acceptEdits` both
 *     refuse. `bypassPermissions` writes everything, the top-level `.claude/` too – never use it.
 *   - A `PermissionRequest` hook lifts it per path, in `default` and `acceptEdits`; in `dontAsk` the hook is never
 *     called. In `-p`, `default` with `Edit(/**)` refuses the same calls as `dontAsk`; the only difference is that
 *     `PermissionRequest` hooks are asked.
 *   - A project `deny` rule wins: the hook is not called for that path. A project `ask` rule does reach the hook, and the
 *     input does not say why it was asked (`cwd`, `tool_name`, `tool_input.file_path`, `permission_mode`,
 *     `hook_event_name`). `cwd` follows a `cd` of the shell tool; `CLAUDE_PROJECT_DIR` of the hook does not.
 *   - `--settings '<inline JSON>'` with `hooks` works and merges with the project's hooks; `node file.ts` works as the
 *     command. The `message` of a `deny` answer reaches the model word for word as the tool result.
 *
 * So the builder step, and it alone, runs `default` instead of `dontAsk` with `claude-permission.ts` as that hook.
 *
 *   - With `--permission-mode dontAsk` and no `Edit` rule every write (`Write` and `Edit`) is refused; `Edit(/**)` in
 *     `.claude/settings.json` allows both, also in a worktree. `acceptEdits` writes without a rule.
 *   - Trust (`hasTrustDialogAccepted`) counts for the main folder of the Git repository only: a trusted folder above it
 *     does not, and for a project in a subfolder the entry of the subfolder does not. A worktree of a trusted repository is trusted.
 *
 * The adapter writes no permission and no setting – it reads them for `preflight` and says what is missing.
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonc } from "../../lib/jsonc.ts";
import { matchesRule } from "../../lib/permission-rules.ts";
import { trackChild } from "../store.ts";
import { askBlocks, nestedClaude, touchRefused } from "./claude-permission.ts";
import type { HarnessName } from "../types.ts";
import { extractJson, parseVersion, REQUIRED_AGENTS } from "./opencode.ts";
import { retryCommand } from "../../lib/flaky.ts";
import type { FailureKind, HarnessAdapter, PreflightIssue, PreflightStory, StepReply, StepRequest, StepUsage } from "./types.ts";

/** The Claude Code version below which `preflight` refuses (plan T10). */
export const MIN_CLAUDE_VERSION = { major: 2, minor: 1, patch: 259 } as const;
/** What a headless step must never start: it would wait for a person, start a second worker or outlive the step. */
export const DISALLOWED_TOOLS = [
  "Agent", "AskUserQuestion", "SendMessage", "CronCreate", "RemoteTrigger", "ScheduleWakeup", "Workflow", "EnterWorktree",
  "ExitWorktree", "Monitor", "PushNotification",
] as const;
const STRUCTURED_OUTPUT = "StructuredOutput";
/** From beside this file – the main checkout, never the worktree of the story. */
const PERMISSION_HOOK = fileURLToPath(new URL("./claude-permission.ts", import.meta.url));
const MINUTE = 60_000;

export interface ClaudeOptions {
  /** The program; `claude` unless a test puts another one here. */
  bin?: string;
  /** Arguments in front of the ones the adapter passes (a script that stands in for the program). */
  args?: string[];
  /** `orchestrator.claude.permissionMode`. Default `dontAsk`. */
  permissionMode?: "dontAsk" | "acceptEdits";
  /** How long `--version` may take – the first call, so a cold start has to load the whole program. Default 120 s. */
  versionTimeoutMs?: number;
  /** After SIGTERM, before SIGKILL. Default 10 s. */
  closeGraceMs?: number;
  /** The configuration folder of the user; default `$CLAUDE_CONFIG_DIR`, else `~/.claude` (and `~/.claude.json`). */
  configDir?: string;
  /** The clock; the wait after a limit is computed from it. */
  now?: () => number;
}

const ZERO: StepUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null };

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

/** One line of the stream as an object, or undefined for anything else. */
export function parseLine(line: string): Json | undefined {
  const text = line.trim();
  if (!text.startsWith("{")) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The two things the adapter keeps from a stream: the last result line and the last `rate_limit_info`. */
export interface Stream { result: Json | null; limit: Json | null }

export function readStream(text: string): Stream {
  const stream: Stream = { result: null, limit: null };
  for (const line of text.split("\n")) takeLine(stream, line);
  return stream;
}

function takeLine(stream: Stream, line: string): void {
  const entry = parseLine(line);
  if (!entry) return;
  if (entry.type === "result") stream.result = entry;
  else if (entry.type === "rate_limit_event" && isObject(entry.rate_limit_info)) stream.limit = entry.rate_limit_info;
}

/** The milliseconds to wait for a limit: its reset time and a minute more, at least a minute; null unless the limit says `rejected`. */
export function limitWaitMs(limit: Json | null, nowMs: number): number | null {
  if (!limit || limit.status !== "rejected") return null;
  const resetsAt = limit.resetsAt;
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
  return Math.max(MINUTE, resetsAt * 1000 - nowMs + MINUTE);
}

const usageOfModels = (models: Json): Omit<StepUsage, "costUsd"> => {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const m of Object.values(models).map(asObject)) {
    sum.input += num(m.inputTokens);
    sum.output += num(m.outputTokens);
    sum.cacheRead += num(m.cacheReadInputTokens);
    sum.cacheWrite += num(m.cacheCreationInputTokens);
  }
  return sum;
};

/**
 * The tokens of this call: `usage`; where that is zero everywhere (`error_max_budget_usd`), the models' use of this call.
 */
export function resultTokens(result: Json): Omit<StepUsage, "costUsd"> {
  const u = asObject(result.usage);
  const tokens = {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
  };
  if (tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite > 0) return tokens;
  return usageOfModels(asObject(result.model_usage_since_last_result));
}

/**
 * What this call cost, never the sum so far: the models' `costUSD` of this call; without that field `total_cost_usd` of a
 * new session, or its difference to the last total this adapter knows for a resumed one (null when it knows none).
 */
export function resultCost(result: Json, resumed: { previousTotal: number | null } | null): number | null {
  const since = result.model_usage_since_last_result;
  if (isObject(since)) {
    const costs = Object.values(since).map((m) => asObject(m).costUSD).filter((c): c is number => typeof c === "number" && Number.isFinite(c));
    if (costs.length > 0 || Object.keys(since).length === 0) return costs.reduce((a, b) => a + b, 0);
  }
  const total = result.total_cost_usd;
  if (typeof total !== "number" || !Number.isFinite(total)) return null;
  if (resumed === null) return total;
  return resumed.previousTotal === null ? null : Math.max(0, total - resumed.previousTotal);
}

/** One line for a tool call the run refused – for the summary that proposes new allow rules. */
export function describeDenial(denial: unknown): string {
  if (typeof denial === "string") return oneLine(denial, 300);
  const d = asObject(denial);
  const tool = str(d.tool_name) || "tool";
  const input = asObject(d.tool_input);
  const target = str(input.command) || str(input.file_path) || str(input.path) || str(input.pattern) || str(input.url);
  return oneLine(target ? `${tool}: ${target}` : tool, 300);
}

/** The `errors` of a result as texts: an entry is a string or an object with a `message`. */
const errorTexts = (result: Json): string[] =>
  asArray(result.errors).map((e) => (typeof e === "string" ? e : str(asObject(e).message))).filter(Boolean);

/** Whether a result says that the session of `--resume` does not exist. */
export function sessionNotFound(result: Json): boolean {
  return result.startup_failure_reason === "resume_target_not_found"
    || errorTexts(result).some((e) => e.startsWith("No conversation found with session ID"));
}

/** What an error result makes of the step; null when it is none. In the order of the plan: a limit that is `rejected` is one whatever else the result says. */
export function classifyError(result: Json, limit: Json | null, nowMs: number): { failure: FailureKind; detail: string; retryAfterMs: number | null } {
  const status = typeof result.api_error_status === "number" ? result.api_error_status : null;
  const text = str(result.result).trim() || errorTexts(result).join("; ") || "the model call failed";
  const detail = clipText(status === null ? text : `${status}: ${text}`);
  if (limit?.status === "rejected") return { failure: "rate-limit", detail, retryAfterMs: limitWaitMs(limit, nowMs) };
  if (status === 401 || status === 403) return { failure: "auth", detail, retryAfterMs: null };
  if (status === 429 || status === 529) return { failure: "rate-limit", detail, retryAfterMs: null };
  if (status !== null && status >= 500) return { failure: "unavailable", detail, retryAfterMs: null };
  return { failure: "crash", detail, retryAfterMs: null };
}

/** The `tools` of an agent file's front matter, or null when it has none (the agent then has every tool). */
export function agentTools(text: string): string[] | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!front) return null;
  const lines = front[1].split(/\r?\n/);
  const at = lines.findIndex((l) => /^tools\s*:/.test(l));
  if (at < 0) return null;
  const inline = lines[at].replace(/^tools\s*:/, "").trim();
  if (inline) return inline.replace(/^\[|\]$/g, "").split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const list: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const m = /^\s*-\s*(.+?)\s*$/.exec(line);
    if (!m) break;
    list.push(m[1].replace(/^["']|["']$/g, ""));
  }
  return list;
}

const versionAtLeast = (v: { major: number; minor: number; patch: number }, min: typeof MIN_CLAUDE_VERSION): boolean =>
  v.major !== min.major ? v.major > min.major : v.minor !== min.minor ? v.minor > min.minor : v.patch >= min.patch;

/** The `permissions.allow` or `permissions.ask` entries of a settings file as texts. */
function permissionEntries(file: string, list: "allow" | "ask"): string[] {
  const entries = existsSync(file) ? readJsonc(file)?.permissions?.[list] : undefined;
  return asArray(entries).map(String);
}
const allowEntries = (file: string): string[] => permissionEntries(file, "allow");

/** The `--settings` of a builder step: the one hook that can open a protected path (`claude-permission.ts`). */
const permissionSettings = (): string => JSON.stringify({
  hooks: { PermissionRequest: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: `"${process.execPath}" "${PERMISSION_HOOK}"` }] }] },
});

/** One warning per story whose `touches` reach a path of a nested `.claude/` that the run cannot write. */
function nestedWarnings(stories: readonly PreflightStory[], ask: boolean): string[] {
  const why = ask
    ? "an `ask` rule for Edit or Write is set, so the run writes nothing under a nested `.claude/`"
    : "the run writes only `skills/`, `agents/` and `commands/` in a nested one";
  return stories.flatMap(({ id, touches }) => {
    const refused = touches.filter(ask ? nestedClaude : touchRefused);
    if (!refused.length) return [];
    return [`${id} touches ${refused.map((t) => `\`${t}\``).join(", ")} – Claude Code protects every \`.claude/\` folder and ${why}; the builder will stop with a question there – write these files by hand or take them out of the story`];
  });
}

/** The shell rules `Bash(...)` of the entries, `:*` read as ` *`; a plain `Bash` allows everything. */
function allowedShell(entries: string[]): string[] {
  const rules: string[] = [];
  for (const entry of entries) {
    if (entry === "Bash") rules.push("*");
    else {
      const m = /^Bash\((.*)\)$/s.exec(entry);
      if (m) rules.push(m[1].replace(/:\*$/, " *"));
    }
  }
  return rules;
}

/** Whether the entries allow editing files: `Edit` or `Edit(...)`, whatever is in the brackets; `Write` alone does not count. */
const allowsEdit = (entries: string[]): boolean => entries.some((e) => e === "Edit" || e.startsWith("Edit("));

// --------------------------------------------------------------------------
// The process
// --------------------------------------------------------------------------
/** Signal the group of a process; a platform or a process without one gets the process itself. */
function killGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.pid === undefined) return;
  try {
    if (process.platform === "win32") proc.kill(signal);
    else process.kill(-proc.pid, signal);
  } catch {
    try { proc.kill(signal); } catch { /* already gone */ }
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

// --------------------------------------------------------------------------
// The adapter
// --------------------------------------------------------------------------
export function createClaudeAdapter(options: ClaudeOptions = {}): HarnessAdapter {
  const bin = options.bin ?? "claude";
  const baseArgs = options.args ?? [];
  const permissionMode = options.permissionMode ?? "dontAsk";
  const versionTimeoutMs = options.versionTimeoutMs ?? 120_000;
  const closeGraceMs = options.closeGraceMs ?? 10_000;
  const now = options.now ?? Date.now;
  let openEnv: Record<string, string> = {};
  let opened = false;
  const running = new Set<ChildProcess>();
  /** The cumulative `total_cost_usd` last seen for a session: the base of the next difference. */
  const lastTotal = new Map<string, number>();

  const failed = (
    session: string | null, failure: FailureKind, detail: string, usage: StepUsage = ZERO, retryAfterMs: number | null = null,
  ): StepReply => ({ ok: false, session, failure, detail, retryAfterMs, usage });

  /** The reply for the end of a process that wrote a result line. */
  function fromResult(result: Json, limit: Json | null, request: StepRequest, session: string): StepReply {
    const resumed = request.session !== null;
    const known = typeof result.session_id === "string" && result.session_id ? result.session_id : session;
    const tokens = resultTokens(result);
    const costUsd = resultCost(result, resumed ? { previousTotal: lastTotal.get(known) ?? lastTotal.get(session) ?? null } : null);
    const total = result.total_cost_usd;
    if (typeof total === "number" && Number.isFinite(total)) lastTotal.set(known, total);
    const usage: StepUsage = { ...tokens, costUsd };

    if (sessionNotFound(result)) {
      return failed(request.session, "session-not-found", clipText(errorTexts(result).join("; ") || str(result.result) || "the session is not there"), usage);
    }
    const subtype = str(result.subtype);
    if (subtype === "error_max_budget_usd") {
      return failed(known, "budget", clipText(str(result.result).trim() || "the budget of the call is used up"), usage);
    }
    const text = str(result.result);
    const denials = asArray(result.permission_denials).map(describeDenial);
    if (subtype === "error_max_structured_output_retries") {
      return { ok: true, session: known, output: undefined, text, usage, denials };
    }
    if (result.is_error === true) {
      const c = classifyError(result, limit, now());
      return failed(known, c.failure, c.detail, usage, c.retryAfterMs);
    }
    const structured = result.structured_output;
    const output = structured !== undefined && structured !== null ? structured : extractJson(text);
    return { ok: true, session: known, output, text, usage, denials };
  }

  async function step(request: StepRequest): Promise<StepReply> {
    if (request.signal.aborted) return failed(request.session, "aborted", "the run was stopped");
    // The program refuses `--max-budget-usd 0` without a result line; a used-up budget is `budget`, not two crashes.
    if (request.budgetUsd !== null && request.budgetUsd <= 0) return failed(request.session, "budget", "the budget of the run is used up");
    const sessionId = request.session ?? randomUUID();
    const mcp = join(request.cwd, ".mcp.json");
    // Only the builder gets the permission hook, and `dontAsk` would never call it.
    const builds = request.step === "implement";
    const args = [
      ...baseArgs, "-p", "--agent", request.agent,
      "--output-format", "stream-json", "--verbose",
      "--json-schema", JSON.stringify(request.schema),
      "--permission-mode", builds && permissionMode === "dontAsk" ? "default" : permissionMode,
      ...(builds ? ["--settings", permissionSettings()] : []),
      "--disallowedTools", DISALLOWED_TOOLS.join(","),
      // Without these every step would load the personal MCP connectors of the user.
      "--strict-mcp-config", ...(existsSync(mcp) ? ["--mcp-config", mcp] : []),
      ...(request.session === null ? ["--session-id", sessionId] : ["--resume", sessionId]),
      ...(request.model ? ["--model", request.model.model] : []),
      ...(request.model?.effort ? ["--effort", request.model.effort] : []),
      ...(request.budgetUsd !== null ? ["--max-budget-usd", String(request.budgetUsd)] : []),
    ];
    const proc = spawn(bin, args, {
      cwd: request.cwd,
      env: { ...process.env, ...openEnv, ...request.env },
      // Its own process group, so ending the step takes the tools it started along – and nobody else's.
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    running.add(proc);
    const untrack = trackChild(proc.pid);

    const stream: Stream = { result: null, limit: null };
    let pending = "";
    let errput = "";
    const state: { startError: Error | null; abortedByUs: boolean; timedOut: boolean } = { startError: null, abortedByUs: false, timedOut: false };
    // Decoded by the stream: a character cut between two chunks stays whole.
    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      pending += chunk;
      const cut = pending.lastIndexOf("\n");
      if (cut < 0) return;
      for (const line of pending.slice(0, cut).split("\n")) takeLine(stream, line);
      pending = pending.slice(cut + 1);
    });
    proc.stderr?.on("data", (chunk: string) => { errput = (errput + chunk).slice(-4000); });
    proc.stdin?.on("error", () => { /* the process ended before it read the prompt: its exit says why */ });
    const closed = new Promise<void>((resolve) => { proc.once("close", () => resolve()); });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      proc.once("exit", (code, signal) => resolve({ code, signal }));
      proc.once("error", (e) => { state.startError = e; resolve({ code: null, signal: null }); });
    });
    proc.stdin?.end(request.prompt);

    let killTimer: NodeJS.Timeout | null = null;
    const terminate = (): void => {
      killGroup(proc, "SIGTERM");
      killTimer ??= setTimeout(() => killGroup(proc, "SIGKILL"), closeGraceMs);
    };
    const onAbort = (): void => { state.abortedByUs = true; terminate(); };
    const deadline = setTimeout(() => { state.timedOut = true; terminate(); }, request.timeoutMs);
    request.signal.addEventListener("abort", onAbort, { once: true });
    if (request.signal.aborted) onAbort();

    const end = await exited;
    clearTimeout(deadline);
    if (killTimer) clearTimeout(killTimer);
    request.signal.removeEventListener("abort", onAbort);
    // The leader may have left while a tool it started has not; right after its exit its group ID is still its own.
    if (state.startError === null) {
      killGroup(proc, "SIGKILL");
      await Promise.race([closed, wait(2000)]);
    }
    proc.stdout?.destroy();
    proc.stderr?.destroy();
    running.delete(proc);
    untrack();
    takeLine(stream, pending);

    if (state.startError !== null) return failed(request.session, "crash", `cannot start ${bin}: ${state.startError.message}`);
    if (state.abortedByUs) return failed(sessionId, "aborted", "the run was stopped");
    if (state.timedOut) {
      const waited = request.timeoutMs >= MINUTE ? `${Math.round(request.timeoutMs / MINUTE)} min` : `${request.timeoutMs} ms`;
      return failed(sessionId, "timeout", `no result within ${waited}`);
    }
    if (stream.result === null) {
      const how = end.signal ? `signal ${end.signal}` : `exit ${end.code}`;
      return failed(sessionId, "crash", `${bin} ended without a result (${how})${errput.trim() ? `: ${clipText(errput.trim().slice(-1500), 1500)}` : ""}`);
    }
    return fromResult(stream.result, stream.limit, request, sessionId);
  }

  return {
    name: "claude" as HarnessName,

    async preflight(root, stories = []) {
      const issues: PreflightIssue[] = [];
      const error = (message: string): void => void issues.push({ level: "error", message });
      const warning = (message: string): void => void issues.push({ level: "warning", message });
      const minimum = `${MIN_CLAUDE_VERSION.major}.${MIN_CLAUDE_VERSION.minor}.${MIN_CLAUDE_VERSION.patch}`;

      const v = spawnSync(bin, [...baseArgs, "--version"], { cwd: root, encoding: "utf8", timeout: versionTimeoutMs });
      if ((v.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
        error(`\`${bin} --version\` gave no answer within ${Math.round(versionTimeoutMs / 1000)} s – the program is there but does not start; run it by hand to see why`);
        return issues;
      }
      if (v.error || v.status !== 0) {
        error(`cannot run \`${bin} --version\`: ${v.error?.message ?? (v.stderr.trim() || `exit ${v.status}`)} – install Claude Code ${minimum} or newer`);
        return issues;
      }
      const version = parseVersion(v.stdout);
      if (!version) {
        error(`cannot read the Claude Code version from "${clipText(v.stdout.trim(), 80)}"`);
        return issues;
      }
      if (!versionAtLeast(version, MIN_CLAUDE_VERSION)) {
        error(`Claude Code ${version.major}.${version.minor}.${version.patch} is too old – the orchestrator needs ${minimum} or newer`);
        return issues;
      }

      // The agents: there, and – with a `tools` list – with `StructuredOutput` in it, or the step has no structured output.
      for (const agent of REQUIRED_AGENTS) {
        const file = join(root, ".claude", "agents", `${agent}.md`);
        if (!existsSync(file)) {
          error(`Claude Code agent \`${agent}\` is missing in ${root} (.claude/agents/${agent}.md) – run \`kataster upgrade\``);
          continue;
        }
        const tools = agentTools(readFileSync(file, "utf8"));
        if (tools !== null && !tools.includes(STRUCTURED_OUTPUT)) {
          error(`.claude/agents/${agent}.md has a tools list without ${STRUCTURED_OUTPUT} – with it the step returns no structured output; run \`kataster upgrade\``);
        }
      }

      // Trust: without it the allow rules of `.claude/settings.json` are ignored, and every command would be refused.
      if (!trusted(root)) {
        error(`start \`claude\` once in ${root} and accept the trust dialog – without it the allow rules are ignored`);
      }

      // The allow rules: the repository's and the user's settings count; `settings.local.json` does not – a worktree has none.
      const shared = [join(root, ".claude", "settings.json"), join(settingsDir(), "settings.json")];
      const entries = shared.flatMap(allowEntries);
      const localEntries = allowEntries(join(root, ".claude", "settings.local.json"));
      const rules = allowedShell(entries);
      const localRules = allowedShell(localEntries);
      // `dontAsk` refuses every write without an `Edit` rule; `acceptEdits` needs none. The path in the brackets is not judged.
      const EDIT = "Edit(/**)";
      const editMissing = permissionMode === "dontAsk" && !allowsEdit(entries);
      const editOnlyLocal = editMissing && allowsEdit(localEntries);
      const needed: [string, string][] = [["git add", "git add -- file"], ["git commit", "git commit -m message"]];
      const commands = asObject(readJsonc(join(root, ".claude", "project.json"))?.commands);
      for (const key of ["lint", "typecheck", "test"]) {
        const command = str(commands[key]).trim();
        if (command) needed.push([command, command]);
      }
      // The form a builder runs one test file in, probed with a file name in its place.
      const testFile = str(commands.testFile).trim();
      const oneFile = testFile ? retryCommand("", testFile, "src/example.test.ts") : null;
      if (oneFile) needed.push([testFile, oneFile.command]);
      const allows = (list: string[], probe: string): boolean => list.some((rule) => matchesRule(rule, probe));
      const missing = needed.filter(([, probe]) => !allows(rules, probe));
      const onlyLocal = missing.filter(([, probe]) => allows(localRules, probe));
      const nowhere = missing.filter((m) => !onlyLocal.includes(m)).map(([label]) => label);
      const localOnly = onlyLocal.map(([label]) => label);
      if (editMissing) (editOnlyLocal ? localOnly : nowhere).unshift(EDIT);
      if (nowhere.length) {
        warning(`no allow rule for ${nowhere.map((label) => `\`${label}\``).join(", ")} in .claude/settings.json or in the settings of the user – a step is refused the command or the edit (mode ${permissionMode}) and the story cannot be built`);
      }
      if (localOnly.length) {
        warning(`the allow rule for ${localOnly.map((label) => `\`${label}\``).join(", ")} is only in .claude/settings.local.json – the worktrees of the run do not have that file; move it to .claude/settings.json`);
      }
      nestedWarnings(stories, askBlocks(shared.flatMap((file) => permissionEntries(file, "ask")))).forEach(warning);
      return issues;
    },

    async open(_root, env) {
      openEnv = { ...env };
      opened = true;
    },

    async run(request) {
      if (!opened) return failed(request.session, "crash", "the Claude adapter is not open");
      try {
        return await step(request);
      } catch (e) {
        return failed(request.session, "crash", `unexpected: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async close() {
      opened = false;
      for (const proc of running) killGroup(proc, "SIGKILL");
      running.clear();
    },
  };

  /** The folder of the user's settings: `$CLAUDE_CONFIG_DIR` (or the option), else `~/.claude`. */
  function settingsDir(): string {
    return options.configDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  }

  /**
   * `hasTrustDialogAccepted` for the main folder of the Git repository of `root`, in `.claude.json` of the configuration
   * folder – that one entry and none else (measured): a trusted folder above the repository does not count, and for a
   * project in a subfolder the entry of the subfolder does not. A worktree has the main folder of its repository. Where
   * `root` is no repository, `root` itself is looked up. The path and its `realpath` are tried.
   */
  function trusted(root: string): boolean {
    const configured = options.configDir ?? process.env.CLAUDE_CONFIG_DIR;
    const file = configured ? join(configured, ".claude.json") : join(homedir(), ".claude.json");
    const projects = asObject(readJsonc(file)?.projects);
    const main = gitMainFolder(root);
    const folders = [main];
    try { folders.push(realpathSync(main)); } catch { /* a folder that is gone is no repository */ }
    return folders.some((dir) => asObject(projects[dir]).hasTrustDialogAccepted === true);
  }
}

/** The git output of `args` in `cwd` as one line, or null where git fails. */
function gitLine(cwd: string, args: string[]): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 10_000 });
  const line = r.status === 0 ? r.stdout.trim() : "";
  return line || null;
}

/**
 * The main folder of the repository of `root`: where the shared `.git` lives (a worktree has its own top folder but the
 * `.git` of its repository), else the top folder; `root` itself where it is no repository.
 */
function gitMainFolder(root: string): string {
  const top = gitLine(root, ["rev-parse", "--show-toplevel"]);
  if (top === null) return root;
  const common = gitLine(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common !== null && basename(common) === ".git" ? dirname(common) : top;
}
