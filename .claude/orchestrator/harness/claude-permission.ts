/**
 * The `PermissionRequest` hook of the builder step of `kataster staffellauf`, and the one place that says which protected
 * paths that step may write. Claude Code protects every `.claude/` folder at any depth, and no allow rule lifts it; only
 * this hook does, per path (measured, see `claude.ts`). It opens exactly one thing: `skills/`, `agents/` and
 * `commands/` in a **nested** `.claude/` – product payload, not the configuration of the running session. Every other
 * protected path is refused with a message that tells the builder to return `blocked`.
 *
 * `claude.ts` passes it on the command line of the builder step, from the main checkout. A project `deny` wins (the hook
 * is not asked), and an `ask` rule for Edit or Write turns the allow off: the hook input does not say why it was asked.
 * Any error prints nothing – the refusal of Claude Code stands.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readJsonc } from "../../lib/jsonc.ts";

export const PROTECTED_DIRS: readonly string[] = [".git", ".claude", ".vscode", ".idea", ".husky", ".cargo", ".devcontainer", ".yarn", ".mvn"];
export const PAYLOAD_DIRS: readonly string[] = ["skills", "agents", "commands"];

const segments = (path: string): string[] => path.split("/").filter((s) => s !== "" && s !== ".");

/** True only for a file below `skills/`, `agents/` or `commands/` of a nested `.claude/`, with no other protected segment. */
export function writablePayload(rel: string): boolean {
  if (isAbsolute(rel)) return false;
  const parts = segments(rel);
  if (parts.includes("..")) return false;
  const guarded = parts.flatMap((part, i) => (PROTECTED_DIRS.includes(part) ? [i] : []));
  if (guarded.length !== 1) return false;
  const at = guarded[0];
  return parts[at] === ".claude" && at >= 1 && PAYLOAD_DIRS.includes(parts[at + 1] ?? "") && parts.length > at + 2;
}

/** For a `touches` entry: whether it reaches into a nested `.claude/` at all. */
export const nestedClaude = (entry: string): boolean => segments(entry).indexOf(".claude", 1) > 0;

/** For a `touches` entry (it may be a glob): whether it reaches into a nested `.claude/` outside the payload folders. */
export function touchRefused(entry: string): boolean {
  const parts = segments(entry);
  return parts.some((part, i) => i >= 1 && part === ".claude" && !PAYLOAD_DIRS.includes(parts[i + 1] ?? ""));
}

/** Whether an `ask` entry concerns writing a file. */
export function askBlocks(entries: readonly string[]): boolean {
  return entries.some((e) => e === "Edit" || e === "Write" || e.startsWith("Edit(") || e.startsWith("Write("));
}

const refusal = (rel: string): string =>
  `Kataster: \`${rel}\` is a protected path and an unattended run cannot write it. Do not retry and do not go around it with the shell or another tool. Return \`blocked\` now with one \`technical\` question that names every such path and what belongs there.`;

/** `"allow"`, the message of a refusal, or null: no answer, so Claude Code decides as it would without the hook. */
export function decide({ tool, rel, ask }: { tool: string; rel: string | null; ask: readonly string[] }): string | null {
  if ((tool !== "Edit" && tool !== "Write") || rel === null) return null;
  if (writablePayload(rel) && !askBlocks(ask)) return "allow";
  return segments(rel).some((part) => PROTECTED_DIRS.includes(part)) ? refusal(rel) : null;
}

/**
 * The real path of a file that may not exist yet: that of its nearest existing parent with the rest appended. A link whose
 * target is missing throws – a write would go through it to a place nobody judged.
 */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (e) {
    const parent = dirname(path);
    if (parent === path || lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw e;
    return join(realPath(parent), basename(path));
  }
}

/** `permissions.ask` of a settings file; none for a missing file, an error for one that cannot be read. */
function askEntries(file: string): string[] {
  if (!existsSync(file)) return [];
  const settings = readJsonc(file);
  if (settings === undefined) throw new Error(`cannot read ${file}`);
  const ask = settings?.permissions?.ask;
  return Array.isArray(ask) ? ask.map(String) : [];
}

/** The answer to one hook input, or null for none. */
function answer(input: string): string | null {
  const { cwd, tool_name: tool, tool_input: toolInput } = JSON.parse(input);
  const file: unknown = toolInput?.file_path;
  if (typeof cwd !== "string" || typeof tool !== "string" || typeof file !== "string") return null;
  // `cwd` follows a `cd` of the builder's shell; `CLAUDE_PROJECT_DIR` stays where the step was started (both measured).
  const project = process.env.CLAUDE_PROJECT_DIR || cwd;
  const root = realpathSync(project);
  const inside = relative(root, realPath(resolve(cwd, file)));
  const rel = inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) ? null : inside.split(sep).join("/");
  const user = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const ask = [join(project, ".claude", "settings.json"), join(project, ".claude", "settings.local.json"), join(user, "settings.json")].flatMap(askEntries);
  const decision = decide({ tool, rel, ask });
  if (decision === null) return null;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: decision },
    },
  });
}

if (import.meta.main) {
  try {
    const out = answer(readFileSync(0, "utf8"));
    if (out !== null) process.stdout.write(`${out}\n`);
  } catch {
    // Nothing printed, exit 0: the refusal of Claude Code stands.
  }
}
