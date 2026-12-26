import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const yamlSource = resolve(here, "..", ".claude", "node_modules", "yaml");

function installed() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-protect-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  return dir;
}

const dir = installed();
const adrPath = join(dir, "docs", "adr", "0001-use-events.md");

const ADR = `---
status: accepted
date: 2026-11-01
---

# Use events

Orders are stored as events in \`src/orders/\`, because the audit needs the history.
`;
/** Runs the hook for an Edit (or a Write when `content` is given) against `current`. */
function hook(current, change) {
  mkdirSync(dirname(adrPath), { recursive: true });
  writeFileSync(adrPath, current, "utf8");
  const input = change.content !== undefined
    ? { tool_name: "Write", tool_input: { file_path: adrPath, content: change.content } }
    : { tool_name: "Edit", tool_input: { file_path: adrPath, old_string: change.old, new_string: change.new } };
  const r = spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ ...input, cwd: dir }),
    encoding: "utf8",
  });
  return { code: r.status, err: r.stderr };
}

test("an ADR can be edited in place, whatever its status", () => {
  for (const status of ["accepted", "proposed", "superseded by ADR-0002"]) {
    const current = ADR.replace("status: accepted", `status: ${status}`);
    assert.equal(hook(current, { old: "because the audit needs the history", new: "because support replays them" }).code, 0, status);
    assert.equal(hook(current, { content: ADR.replace("Use events", "Use a table") }).code, 0, status);
  }
});

test("the files of an adopt marathon are written by its scripts, never by hand", () => {
  const edit = (path) => spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(dir, path), content: "{}" }, cwd: dir }),
    encoding: "utf8",
  });
  for (const path of [
    ".claude/state/adopt-marathon.json",
    ".claude/state/adopt-marathon/2026-12-07.json",
    ".claude/state/adopt-marathon-lease.json",
    ".claude/state/adopt-marathon-reports/order.json",
  ]) {
    const r = edit(path);
    assert.equal(r.status, 2, path);
    assert.match(r.stderr, /changes only through `node \.claude\/skills\/adopt\/scripts\/adopt-state\.ts`/);
  }
  const store = edit("docs/domain/adoption/questions-2026-12-07.json");
  assert.equal(store.status, 2);
  assert.match(store.stderr, /only `adopt-questions\.ts` writes it/);
  // The answers are typed into the document, and a slice report is written as before.
  assert.equal(edit("docs/domain/adoption/questions-2026-12-07.md").status, 0);
  assert.equal(edit("docs/domain/adoption/2026-12-07-order.md").status, 0);
});

test("the state of an orchestrator run is written by `kataster staffellauf`, never by hand", () => {
  const edit = (path) => spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: join(dir, path), content: "{}" }, cwd: dir }),
    encoding: "utf8",
  });
  for (const path of [
    ".claude/state/orchestrator/2026-12-15/run.json",
    ".claude/state/orchestrator/2026-12-15/log.jsonl",
    ".claude/state/orchestrator/2026-12-15/steps/st-001-01-implement.json",
    ".claude/state/orchestrator/driver.json",
  ]) {
    const r = edit(path);
    assert.equal(r.status, 2, path);
    assert.match(r.stderr, /only `kataster staffellauf` writes it/);
  }
  assert.equal(edit(".claude/state/other.json").status, 0);
});

test("the run directory of another checkout is protected too: a builder works in a worktree and reaches the main one by path", () => {
  const edit = (file_path) => spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ tool_name: "Write", tool_input: { file_path, content: "{}" }, cwd: dir }),
    encoding: "utf8",
  });
  const other = join(dirname(dir), "another-checkout");
  for (const path of [join(other, ".claude/state/orchestrator/2026-12-15/run.json"), "../another-checkout/.claude/state/orchestrator/driver.json"]) {
    const r = edit(path);
    assert.equal(r.status, 2, path);
    assert.match(r.stderr, /only `kataster staffellauf` writes it/);
  }
  assert.equal(edit(join(other, ".claude/state/orchestrator-notes/x")).status, 0);
  assert.equal(edit("/.claude/state/orchestrator-notes/x").status, 0);
});

test("the result of the last verify run is written by verify.ts, never by hand", () => {
  const edit = (path, tool = "Write") => spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ tool_name: tool, tool_input: { file_path: join(dir, path), content: "{}", old_string: "a", new_string: "b", edits: [] }, cwd: dir }),
    encoding: "utf8",
  });
  for (const tool of ["Write", "Edit", "MultiEdit"]) {
    const r = edit(".claude/state/last-verify.json", tool);
    assert.equal(r.status, 2, tool);
    assert.match(r.stderr, /only `node \.claude\/skills\/implement\/scripts\/verify\.ts` writes it; a hand edit would fake a green gate/);
  }
  assert.equal(edit(".claude/state/other.json").status, 0);
});

/** The `execute.before` hook of the OpenCode plugin of the installed project; `@opencode/plugin` is a stand-in. */
async function opencodeBefore() {
  const stub = join(dir, "node_modules", "@opencode", "plugin");
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(stub, "package.json"), '{ "name": "@opencode/plugin", "type": "module", "main": "index.js" }');
  writeFileSync(join(stub, "index.js"), "export const Plugin = { define: (plugin) => plugin };\n");
  const { default: plugin } = await import(pathToFileURL(join(dir, ".opencode", "plugins", "kataster", "index.ts")).href);
  const hooks = {};
  const never = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
  await plugin.setup({ location: { directory: dir }, tool: { hook: async (name, fn) => (hooks[name] = fn) }, event: { subscribe: () => never }, session: { hook: async () => {} } });
  return (tool, input) => hooks["execute.before"]({ tool, input, sessionID: "ses_1", agent: "story-builder" });
}

test("the OpenCode plugin runs the same hook – also for every file of a `patch`, which names them in its text", async () => {
  const before = await opencodeBefore();
  const run = join(dirname(dir), "another-checkout", ".claude/state/orchestrator/2026-12-15/run.json");
  const patch = (...paths) => ({ patchText: ["*** Begin Patch", ...paths.map((p) => `*** Update File: ${p}`), "*** End Patch"].join("\n") });
  await assert.rejects(before("write", { filePath: run, content: "{}" }), /only `kataster staffellauf` writes it/);
  await assert.rejects(before("patch", patch("src/order.ts", run)), /only `kataster staffellauf` writes it/);
  await before("patch", patch("src/order.ts"));
  // An accepted ADR cannot be judged without the old and new text: a patch of one passes, as before.
  writeFileSync(adrPath, ADR, "utf8");
  await before("patch", patch(adrPath));
});

test("a project opened through a symlink is guarded for files that do not exist yet", () => {
  const link = join(mkdtempSync(join(tmpdir(), "kataster-link-")), "project");
  symlinkSync(dir, link, "dir");
  const run = (name, file_path, ...args) => spawnSync(process.execPath, [join(link, ".claude", "hooks", name), ...args], {
    input: JSON.stringify({ tool_name: "Write", tool_input: { file_path, content: "{}" }, cwd: link }),
    encoding: "utf8",
  }).status;

  for (const path of [".claude/state/marathon-reports/st-900.json", "docs/stories/metrics/ST-900.json"]) {
    assert.equal(run("protect-files.ts", join(link, path)), 2, path);
    assert.equal(run("protect-files.ts", path), 2, `${path}, relative`);
  }
  assert.equal(run("protect-files.ts", join(link, "src/new/deep/file.ts")), 0);

  assert.equal(run("path-guard.ts", join(link, "docs/reviews/new/ST-900.md"), "docs/reviews/"), 0);
  assert.equal(run("path-guard.ts", join(link, "src/new/file.ts"), "docs/reviews/"), 2);
  assert.equal(run("path-guard.ts", join(link, "docs/adr/0900-new.md"), "--deny", "docs/adr/"), 2);
  assert.equal(run("path-guard.ts", join(dirname(link), "outside.md"), "--deny", "docs/adr/"), 2);
});
