/**
 * OpenCode adapter for the Kataster workflow.
 *
 * The actual logic lives in `.claude/hooks/*.ts` (plain Node, shared with Claude Code).
 * This plugin only translates OpenCode's hook events into the JSON those scripts read
 * on stdin and their exit codes back into OpenCode behaviour:
 *
 *   SessionStart   -> event `session.created`          -> instructions entry
 *   PreToolUse     -> tool hook `execute.before`        -> throw = block
 *   PostToolUse    -> tool hook `execute.after`         -> append text to the result
 *   Stop           -> session hook `experimental.idle`  -> synthetic message once
 *
 * Story metrics (`metrics.ts`, the same script Claude Code runs):
 *   PreToolUse     -> `execute.before` on shell           -> a `story-metrics.ts mark` call gets the session id,
 *                                                            `worker.ts`/`marathon-state.ts`/`adopt-state.ts`/
 *                                                            `adopt-questions.ts`/`adopt-draft.ts` calls get `--caller`
 *
 * Marathon guard (`marathon-guard.ts`): every tool that is not read-only, while a story or adopt marathon is running –
 * a session the run superseded is blocked, and so is scheduling work for later (automations).
 *   wait events    -> events `permission.asked/replied`, `form.created/replied/cancelled` -> .claude/state/metrics
 *   SessionStart   -> event `session.created`             -> finalises earlier sessions' metrics
 *
 * In a step of `kataster staffellauf` (the orchestrator starts the server with `KATASTER_ORCHESTRATED=1`) the plugin gives no
 * status block and has no idle gate, and the hooks `metrics.ts`, `session-start.ts` and `stop-gate.ts` end at once –
 * the orchestrator runs the gates and sets the metric markers itself. The tool hooks (protect-files, bash-guard,
 * validate-docs, code-check) stay. The variable is read from the server's environment, not from a session's.
 *
 * OpenCode also has no path-scoped rules: on every read or write, matching `.claude/rules/*.md` files are
 * attached as keyed instruction entries (`path-rules.ts`), so both harnesses see the same rules.
 *
 * The per-agent path guard is not wired here: it is expressed as `edit` permissions in
 * `.opencode/agents/*.md`, which is the native OpenCode equivalent.
 *
 * Child sessions (subagents, and the `story-worker` of `/implement --worker`) get the same tool hooks as a main
 * session: protect-files, bash-guard, the metrics identity, validate-docs, code-check, project checks and the
 * path-scoped rules all key on the calling session. They get no status block and no idle gate – exactly what Claude
 * Code does, where SessionStart and Stop fire for the main session only. For a worker that is wanted: its gate is
 * `verify.ts` (a superset of the quick gate, and `worker.ts report` refuses `ready-for-review` without a green run on
 * the branch head), and a synthetic message after its last turn would start another round and hand the orchestrator
 * a second report. That a worker starts no subagent is a permission of the agent (`subagent: deny`), not plugin logic.
 */
import { Plugin } from "@opencode/plugin";
import { spawn } from "node:child_process";
import { join } from "node:path";

type HookResult = { code: number; stdout: string; stderr: string };

/** Tools that only read – the marathon guard has nothing to stop there. */
const READ_ONLY_TOOLS = new Set(["read", "glob", "grep", "list", "lsp", "skill", "todoread", "todowrite", "webfetch", "websearch"]);

/** Claude tool names the hook scripts switch on. */
const TOOL_NAME: Record<string, string> = {
  write: "Write",
  edit: "Edit",
  patch: "MultiEdit",
  shell: "Bash",
};

function pick(input: unknown, ...names: string[]): unknown {
  const obj = input as Record<string, unknown> | undefined;
  for (const name of names) if (obj?.[name] !== undefined) return obj[name];
  return undefined;
}

/** Map an OpenCode tool input onto the `tool_input` shape the Claude hooks expect. */
function claudeInput(tool: string, input: unknown): Record<string, unknown> {
  if (tool === "shell") return { command: pick(input, "command") ?? "" };

  const file_path = pick(input, "filePath", "file_path", "path", "file");
  if (tool === "write") return { file_path, content: pick(input, "content") };
  if (tool === "edit")
    return {
      file_path,
      old_string: pick(input, "oldString", "old_string"),
      new_string: pick(input, "newString", "new_string"),
      replace_all: pick(input, "replaceAll", "replace_all"),
    };
  // `patch` carries no old/new strings; the path alone is enough for the guards.
  return { file_path };
}

function additionalContext(stdout: string): string | undefined {
  try {
    return JSON.parse(stdout)?.hookSpecificOutput?.additionalContext;
  } catch {
    return undefined;
  }
}

/** The rewritten command from a PreToolUse hook's `updatedInput`, if any. */
function updatedCommand(stdout: string): string | undefined {
  try {
    const command = JSON.parse(stdout)?.hookSpecificOutput?.updatedInput?.command;
    return typeof command === "string" ? command : undefined;
  } catch {
    return undefined;
  }
}

/** Files a tool call touches. `patch` carries a patch text instead of one path. */
function toolPaths(tool: string, input: unknown): string[] {
  if (tool === "patch") {
    const text = String(pick(input, "patchText", "patch_text", "patch") ?? "");
    const out: string[] = [];
    for (const line of text.split("\n")) {
      const match = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line) ?? /^\*\*\* Move to: (.+)$/.exec(line);
      if (match) out.push(match[1].trim());
    }
    return [...new Set(out)];
  }
  const path = pick(input, "filePath", "file_path", "path", "file");
  return typeof path === "string" && path ? [path] : [];
}

/** Path-scoped rules returned by `.claude/hooks/path-rules.ts`. */
function parseRules(stdout: string): { key: string; value: string }[] {
  try {
    const data = JSON.parse(stdout.trim()) as { rules?: unknown };
    if (!Array.isArray(data.rules)) return [];
    return data.rules.filter(
      (rule): rule is { key: string; value: string } =>
        rule !== null &&
        typeof rule === "object" &&
        typeof (rule as { key?: unknown }).key === "string" &&
        typeof (rule as { value?: unknown }).value === "string",
    );
  } catch {
    return [];
  }
}

/** Append feedback to a successful tool result so the model sees it. */
function appendText(result: unknown, text: string): unknown {
  const res = result as { content?: unknown } | undefined;
  const content = res?.content;
  if (typeof content === "string") return { ...res, content: `${content}\n\n${text}` };
  const list = Array.isArray(content) ? content : [];
  return { ...res, content: [...list, { type: "text", text }] };
}

export default Plugin.define({
  id: "kataster",
  async setup(ctx) {
    const root = ctx.location.directory;
    /** A step of `kataster staffellauf`: no status block, no idle gate (see the header). */
    const orchestrated = process.env.KATASTER_ORCHESTRATED === "1";

    /** Run one hook script with a Claude-shaped payload on stdin. Never throws. */
    function run(script: string, payload: unknown, timeout = 120_000): Promise<HookResult> {
      return new Promise((resolve) => {
        // The plugin itself runs inside OpenCode's bundled Bun; the hooks are plain
        // Node scripts (type stripping), so run them with the project's Node.
        const child = spawn(process.env.KATASTER_NODE ?? "node", [join(root, ".claude", "hooks", script)], {
          cwd: root,
          env: { ...process.env, CLAUDE_PROJECT_DIR: root },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
        const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
        child.on("error", (error) => {
          clearTimeout(timer);
          resolve({ code: 1, stdout, stderr: `${stderr}${String(error)}` });
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? 0, stdout, stderr });
        });
        child.stdin.end(JSON.stringify(payload));
      });
    }

    // ---- Path-scoped rules ------------------------------------------------
    // Claude Code reads `.claude/rules/` itself. OpenCode has no path-scoped rules, so the same files are
    // attached to the session when a matching file is read or written. One entry per rule, so a rule is
    // injected once per session and a later write to the same area does not repeat it.
    const rulesSeen = new Map<string, Set<string>>();
    async function injectRules(sessionID: string, tool: string, input: unknown): Promise<void> {
      const paths = toolPaths(tool, input);
      if (!paths.length) return;
      try {
        const res = await run("path-rules.ts", { paths, cwd: root }, 15_000);
        const entries = parseRules(res.stdout);
        if (!entries.length) return;
        const seen = rulesSeen.get(sessionID) ?? new Set<string>();
        rulesSeen.set(sessionID, seen);
        for (const entry of entries) {
          if (seen.has(entry.key)) continue;
          seen.add(entry.key);
          await ctx.session.instructions.entry.put({
            sessionID: sessionID as never,
            key: `kataster-rule:${entry.key}`,
            value: entry.value,
          });
        }
      } catch (error) {
        // rules are guidance – never let them break a tool result
        console.error(`[kataster] path-rules failed: ${String(error)}`);
      }
    }

    // ---- SessionStart ------------------------------------------------------
    // The hook prints what is missing and where the engineering work stands.
    // An instruction entry adds it as context without starting a model turn.
    // Child sessions (subagents) get no status block and no idle gate.
    const controller = new AbortController();
    const childSessions = new Set<string>();
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["session.created"],
        signal: controller.signal,
      })) {
        const data = (event as {
          data?: { sessionID?: string; parentID?: string; location?: { directory?: string } };
        }).data;
        if (!data?.sessionID || data.location?.directory !== root) continue;
        if (orchestrated) continue;
        if (data.parentID) {
          childSessions.add(data.sessionID);
          continue;
        }
        // Metrics of sessions that ended earlier – in the background, it never delays the status block.
        void run("metrics.ts", { hook_event_name: "SessionStart", harness: "opencode", session_id: data.sessionID }, 30_000);
        const res = await run("session-start.ts", {}, 15_000);
        const text = res.stdout.trim();
        if (!text) continue;
        await ctx.session.instructions.entry.put({
          sessionID: data.sessionID as never,
          key: "kataster-status",
          value: text,
        });
      }
    })().catch((error) => {
      // a broken status check never blocks a session
      console.error(`[kataster] session-start failed: ${String(error)}`);
    });

    // ---- Metrics: waiting for the user ------------------------------------
    // OpenCode keeps permission prompts and questions (forms) only as live events; they are logged as they happen.
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["permission.asked", "permission.replied", "form.created", "form.replied", "form.cancelled"] as never,
        signal: controller.signal,
      })) {
        const e = event as { type?: string; data?: unknown };
        await run("metrics.ts", { hook_event_name: "KatasterEvent", harness: "opencode", type: e.type, data: e.data }, 15_000);
      }
    })().catch((error) => {
      console.error(`[kataster] metrics events failed: ${String(error)}`);
    });

    // ---- PreToolUse: protect-files + bash-guard ----------------------------
    await ctx.tool.hook("execute.before", async (event) => {
      const toolName = TOOL_NAME[event.tool];

      // A marathon run: a superseded session can do nothing any more, and nobody schedules work for later
      // (automations, also from a Code Mode script). Every tool that is not read-only is checked.
      if (!READ_ONLY_TOOLS.has(event.tool)) {
        const guard = await run(
          "marathon-guard.ts",
          {
            tool_name: toolName ?? event.tool,
            tool_input: toolName ? claudeInput(event.tool, event.input) : event.input,
            cwd: root,
            session_id: event.sessionID,
            harness: "opencode",
          },
          15_000,
        );
        if (guard.code === 2) throw new Error(guard.stderr.trim() || "Blocked by marathon-guard.");
      }

      if (!toolName) return;

      const payload = {
        tool_name: toolName,
        tool_input: claudeInput(event.tool, event.input),
        cwd: root,
        session_id: event.sessionID,
        agent: event.agent,
      };

      if (toolName === "Bash") {
        const res = await run("bash-guard.ts", payload, 15_000);
        if (res.code === 2) throw new Error(res.stderr.trim() || "Blocked by bash-guard.");
        // A metrics marker learns which session (or child session = subagent) set it.
        const command = String(payload.tool_input.command ?? "");
        if (command.includes("story-metrics.ts") || command.includes("worker.ts") || command.includes("marathon-state.ts") || /adopt-(?:state|questions|draft)\.ts/.test(command)) {
          const mark = await run("metrics.ts", { ...payload, hook_event_name: "PreToolUse", harness: "opencode", agent_type: event.agent }, 15_000);
          const next = updatedCommand(mark.stdout);
          if (next) event.input = { ...(event.input as Record<string, unknown>), command: next } as never;
        }
        return;
      }

      // A `patch` names its files in the patch text: the hook is asked about each of them, under a name of its own.
      const checks = event.tool === "patch"
        ? toolPaths(event.tool, event.input).map((file_path) => ({ ...payload, tool_name: "Patch", tool_input: { file_path } }))
        : [payload];
      for (const check of checks) {
        const res = await run("protect-files.ts", check, 15_000);
        if (res.code === 2) throw new Error(res.stderr.trim() || "Blocked by protect-files.");
      }
    });

    // ---- PostToolUse: validate-docs + code-check + project checks ----------
    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;

      // Path-scoped rules become session context, not tool output.
      await injectRules(event.sessionID, event.tool, event.input);

      const toolName = TOOL_NAME[event.tool];
      if (toolName !== "Write" && toolName !== "Edit" && toolName !== "MultiEdit") return;

      const payload = {
        tool_name: toolName,
        tool_input: claudeInput(event.tool, event.input),
        cwd: root,
        session_id: event.sessionID,
        agent: event.agent,
      };

      const notes: string[] = [];

      const docs = await run("validate-docs.ts", payload, 60_000);
      if (docs.code === 2) notes.push(docs.stderr.trim());
      else {
        const extra = additionalContext(docs.stdout);
        if (extra) notes.push(extra);
      }

      const code = await run("code-check.ts", payload, 120_000);
      if (code.code === 2) notes.push(code.stderr.trim());

      const project = await run("project-check.ts", payload, 120_000);
      if (project.code === 2) notes.push(project.stderr.trim());
      else {
        const extra = additionalContext(project.stdout);
        if (extra) notes.push(extra);
      }

      if (notes.length) event.result = appendText(event.result, notes.join("\n\n")) as never;
    });

    // ---- Stop: the quick gate, once per user turn -------------------------
    // `experimental.idle` runs when the session has no pending input. The first
    // red result is fed back as a synthetic message; a new user prompt re-arms it.
    const sentBack = new Set<string>();
    await ctx.session.hook("prompt", (event) => {
      sentBack.delete(event.sessionID);
    });
    await ctx.session.hook("experimental.idle", async (event) => {
      // No gate for child sessions – see the header: a worker ends on verify.ts and one report.
      if (childSessions.has(event.sessionID)) return;
      // Nor in a step of `kataster staffellauf`: its gates are the orchestrator's.
      if (orchestrated) return;
      if (sentBack.has(event.sessionID)) return;
      const res = await run("stop-gate.ts", { stop_hook_active: false, session_id: event.sessionID }, 600_000);
      if (res.code !== 2) return;
      sentBack.add(event.sessionID);
      await ctx.session.synthetic({
        sessionID: event.sessionID,
        text: res.stderr.trim(),
      });
    });

    return () => controller.abort();
  },
});
