import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { askBlocks, decide, touchRefused, writablePayload } from "../.claude/orchestrator/harness/claude-permission.ts";

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, "..", ".claude", "orchestrator", "harness", "claude-permission.ts");

test("writablePayload: a file below skills/, agents/ or commands/ of a nested .claude/, and nothing else", () => {
  const table = {
    "workspace/.claude/skills/x/SKILL.md": true,
    "workspace/.claude/agents/a.md": true,
    "a/b/.claude/commands/c.md": true,
    ".claude/skills/y/SKILL.md": false,
    "workspace/.claude/settings.json": false,
    "workspace/.claude/hooks/h.ts": false,
    "workspace/.claude/skills": false,
    "workspace/.claude": false,
    "workspace/.claude/skills/../settings.json": false,
    "../.claude/skills/x": false,
    "/repo/workspace/.claude/skills/x": false,
    "workspace/.claude/skills/x/.git/config": false,
    "workspace/.claude/skills/.claude/x": false,
    ".vscode/.claude/skills/x": false,
    "workspace/.vscode/x.json": false,
    "workspace/claude/skills/x": false,
    "src/a.txt": false,
  };
  for (const [rel, expected] of Object.entries(table)) assert.equal(writablePayload(rel), expected, rel);
});

test("touchRefused: a nested .claude/ outside the payload folders, also as a glob", () => {
  const table = {
    "workspace/.claude/skills/**": false,
    "workspace/.claude/agents/a.md": false,
    "workspace/.claude/**": true,
    "workspace/.claude/": true,
    "workspace/.claude/settings.json": true,
    "**/.claude/hooks/*.ts": true,
    ".claude/skills/x": false,
    ".claude/settings.json": false,
    "src/**": false,
  };
  for (const [entry, expected] of Object.entries(table)) assert.equal(touchRefused(entry), expected, entry);
});

test("askBlocks: only an ask entry about writing a file", () => {
  for (const entry of ["Edit", "Write", "Edit(/**)", "Write(docs/**)"]) assert.equal(askBlocks(["Bash(ls)", entry]), true, entry);
  for (const entry of ["Read", "Bash(git push *)", "Editor", "NotebookEdit"]) assert.equal(askBlocks([entry]), false, entry);
  assert.equal(askBlocks([]), false);
});

test("decide: allow for the payload, a refusal for another protected path, else no answer", () => {
  const on = (rel, tool = "Write", ask = []) => decide({ tool, rel, ask });
  const refusal = (rel) => `Kataster: \`${rel}\` is a protected path and an unattended run cannot write it. Do not retry and do not go around it with the shell or another tool. Return \`blocked\` now with one \`technical\` question that names every such path and what belongs there.`;
  assert.equal(on("workspace/.claude/skills/x/SKILL.md"), "allow");
  assert.equal(on("workspace/.claude/skills/x/SKILL.md", "Edit"), "allow");
  for (const rel of ["workspace/.claude/settings.json", ".claude/skills/y/SKILL.md", "workspace/.vscode/x.json", ".git/config", ".husky/pre-commit"]) assert.equal(on(rel), refusal(rel), rel);
  assert.equal(on("workspace/.claude/skills/x/SKILL.md", "Write", ["Edit(/**)"]), refusal("workspace/.claude/skills/x/SKILL.md"));
  assert.equal(on("src/a.txt"), null);
  assert.equal(on("src/a.txt", "Write", ["Write"]), null);
  assert.equal(on(null), null);
  assert.equal(on("workspace/.claude/skills/x/SKILL.md", "Bash"), null);
});

// ---- the script as Claude Code starts it -----------------------------------
function project({ settings, local, user } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-permission-"));
  const root = join(dir, "shop");
  const config = join(dir, "config");
  mkdirSync(join(root, ".claude"), { recursive: true });
  mkdirSync(join(root, "workspace"));
  mkdirSync(config);
  if (settings !== undefined) writeFileSync(join(root, ".claude", "settings.json"), settings);
  if (local !== undefined) writeFileSync(join(root, ".claude", "settings.local.json"), local);
  if (user !== undefined) writeFileSync(join(config, "settings.json"), user);
  return { root, config };
}

/** Runs the hook with `input` on stdin; the answer as an object, null for no output. It always exits 0. */
function hook(p, input, projectDir = p.root) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: p.config };
  if (projectDir === null) delete env.CLAUDE_PROJECT_DIR;
  else env.CLAUDE_PROJECT_DIR = projectDir;
  const r = spawnSync(process.execPath, [script], { input: typeof input === "string" ? input : JSON.stringify(input), env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
}
const write = (p, file, over = {}) => ({ cwd: p.root, tool_name: "Write", tool_input: { file_path: resolve(p.root, file) }, permission_mode: "default", hook_event_name: "PermissionRequest", ...over });
const PAYLOAD = "workspace/.claude/skills/x/SKILL.md";
const ALLOWED = { hookEventName: "PermissionRequest", decision: { behavior: "allow" } };

test("the script allows the payload, refuses other protected paths with the message and is silent for the rest", () => {
  const p = project({ settings: JSON.stringify({ permissions: { allow: ["Edit(/**)"], ask: ["Bash(git push *)"] } }) });
  assert.deepEqual(hook(p, write(p, PAYLOAD)), ALLOWED);
  const denied = hook(p, write(p, "workspace/.claude/settings.json"));
  assert.equal(denied.decision.behavior, "deny");
  assert.match(denied.decision.message, /^Kataster: `workspace\/\.claude\/settings\.json` is a protected path/);
  assert.equal(hook(p, write(p, ".claude/skills/y/SKILL.md")).decision.behavior, "deny");
  assert.equal(hook(p, write(p, "src/a.txt")), null);
  assert.equal(hook(p, write(p, "../elsewhere/.claude/skills/x/SKILL.md")), null, "outside the project");
});

test("the script measures from the project folder, not from where the shell has gone", () => {
  const p = project();
  const moved = write(p, PAYLOAD, { cwd: join(p.root, "workspace") });
  assert.deepEqual(hook(p, moved), ALLOWED);
  assert.deepEqual(hook(p, { ...moved, tool_input: { file_path: ".claude/skills/x/SKILL.md" } }), ALLOWED, "a relative path belongs to the shell's folder");
  assert.equal(hook(p, moved, null).decision.behavior, "deny", "without the variable `cwd` is the base");
  assert.deepEqual(hook(p, write(p, PAYLOAD), null), ALLOWED);
});

test("a link is followed: one into the top-level .claude/ is not the payload, one without a target gets no answer", () => {
  const p = project();
  symlinkSync("../.claude", join(p.root, "workspace", ".claude"));
  assert.equal(hook(p, write(p, PAYLOAD)).decision.behavior, "deny");
  const q = project();
  mkdirSync(join(q.root, "workspace", ".claude", "skills", "x"), { recursive: true });
  symlinkSync("../../../../.claude/settings.local.json", join(q.root, PAYLOAD));
  assert.equal(hook(q, write(q, PAYLOAD)), null);
});

test("an `ask` rule in any of the three settings files turns the allow off", () => {
  const ask = JSON.stringify({ permissions: { ask: ["Write(docs/**)"] } });
  for (const files of [{ settings: ask }, { local: ask }, { user: ask }]) {
    const p = project(files);
    assert.equal(hook(p, write(p, PAYLOAD)).decision.behavior, "deny", Object.keys(files)[0]);
  }
});

test("bad input or a settings file that cannot be read: no output", () => {
  const broken = project({ settings: "{ nope" });
  assert.equal(hook(broken, write(broken, PAYLOAD)), null);
  const p = project();
  assert.equal(hook(p, "not json"), null);
  assert.equal(hook(p, "{}"), null);
  assert.equal(hook(p, write(p, PAYLOAD, { cwd: join(p.root, "gone") }), null), null);
});
