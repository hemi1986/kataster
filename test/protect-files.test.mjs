import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
const LOGGED = `${ADR}
## Editorial changes
- 2026-11-10: fixed a typo
`;

/** Runs the hook for an Edit (or a Write when `content` is given) against `current`. */
function hook(current, change, path = adrPath) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, current, "utf8");
  const input = change.content !== undefined
    ? { tool_name: "Write", tool_input: { file_path: path, content: change.content } }
    : { tool_name: "Edit", tool_input: { file_path: path, old_string: change.old, new_string: change.new } };
  const r = spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
    input: JSON.stringify({ ...input, cwd: dir }),
    encoding: "utf8",
  });
  return { code: r.status, err: r.stderr };
}

const fixPath = (text) => text.replace("`src/orders/`", "`apps/orders/`");

test("an accepted ADR blocks an unlogged edit and explains both ways", () => {
  const r = hook(ADR, { old: "`src/orders/`", new: "`apps/orders/`" });
  assert.equal(r.code, 2);
  assert.match(r.err, /## Editorial changes/);
  assert.match(r.err, /superseded by ADR-NNNN/);
});

test("the folder of superseded ADRs is no way around the guard", () => {
  const moved = join(dir, "docs", "adr", "superseded", "0002-use-a-queue.md");
  const change = { old: "`src/orders/`", new: "`apps/orders/`" };
  assert.equal(hook(ADR, change, moved).code, 2);
  assert.equal(hook(ADR.replace("status: accepted", "status: superseded by ADR-0001"), change, moved).code, 0);
});

test("an editorial edit with a new log entry is allowed", () => {
  const next = `${fixPath(ADR)}\n## Editorial changes\n- 2026-11-22: path after the move\n`;
  assert.equal(hook(ADR, { content: next }).code, 0);
  const appended = `${fixPath(LOGGED)}- 2026-11-22: path after the move\n`;
  assert.equal(hook(LOGGED, { content: appended }).code, 0);
});

test("the log cannot be rewritten and the ADR must stay accepted", () => {
  // An old entry is replaced instead of a new one added.
  assert.equal(hook(LOGGED, { old: "- 2026-11-10: fixed a typo", new: "- 2026-11-22: changed the decision" }).code, 2);
  // A logged edit that also changes the status.
  const reopened = `${fixPath(LOGGED).replace("status: accepted", "status: proposed")}- 2026-11-22: reopened\n`;
  assert.equal(hook(LOGGED, { content: reopened }).code, 2);
  // An entry without a date does not count.
  assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## Editorial changes\n- path after the move\n` }).code, 2);
});

/** Runs `body` with `adr.editorialHeading` set to `value` (any JSON value) in the profile, then restores the profile. */
function withHeading(value, body) {
  const file = join(dir, ".claude", "project.json");
  const before = readFileSync(file, "utf8");
  const profile = JSON.parse(before);
  profile.adr = { editorialHeading: value };
  writeFileSync(file, JSON.stringify(profile), "utf8");
  try {
    body();
  } finally {
    writeFileSync(file, before, "utf8");
  }
}

const GERMAN = "Redaktionelle Änderungen";
const LOGGED_DE = `${ADR}\n## ${GERMAN}\n- 2026-11-10: Tippfehler korrigiert\n`;

test("a configured heading holds the log; the English one stays valid", () => {
  withHeading(GERMAN, () => {
    // A new entry under the configured heading, and under the English one.
    assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## ${GERMAN}\n- 2026-11-22: Pfad nach dem Umzug\n` }).code, 0);
    assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## Editorial changes\n- 2026-11-22: path after the move\n` }).code, 0);
    assert.equal(hook(LOGGED_DE, { content: `${fixPath(LOGGED_DE)}- 2026-11-22: Pfad nach dem Umzug\n` }).code, 0);
    // Case and spaces around the heading do not matter.
    assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n##   ${GERMAN.toUpperCase()}  \n- 2026-11-22: Pfad\n` }).code, 0);
    // An unlogged edit is blocked and the message names the configured heading only.
    const r = hook(ADR, { old: "`src/orders/`", new: "`apps/orders/`" });
    assert.equal(r.code, 2);
    assert.match(r.err, new RegExp(`## ${GERMAN}`));
    assert.doesNotMatch(r.err, /Editorial changes/);
  });
});

test("an English log keeps its entries when the heading is set later", () => {
  withHeading(GERMAN, () => {
    // A second section with the configured heading and a new entry.
    const second = `${fixPath(LOGGED)}\n## ${GERMAN}\n- 2026-11-22: Pfad nach dem Umzug\n`;
    assert.equal(hook(LOGGED, { content: second }).code, 0);
    // The same edit without the old entry is blocked.
    const dropped = `${fixPath(ADR)}\n## ${GERMAN}\n- 2026-11-22: Pfad nach dem Umzug\n`;
    assert.equal(hook(LOGGED, { content: dropped }).code, 2);
    // Renaming the heading of the log: with a new entry it is allowed, without one it is blocked.
    const renamed = LOGGED.replace("## Editorial changes", `## ${GERMAN}`);
    assert.equal(hook(LOGGED, { content: `${renamed}- 2026-11-22: umbenannt\n` }).code, 0);
    assert.equal(hook(LOGGED, { content: renamed }).code, 2);
  });
});

test("a heading with pattern characters works, an invalid one counts as not set", () => {
  withHeading("Änderungen (redaktionell)", () => {
    assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## Änderungen (redaktionell)\n- 2026-11-22: Pfad\n` }).code, 0);
  });
  for (const invalid of ["", "   ", "## X", "a\nb", 3, null, ["x"]]) {
    withHeading(invalid, () => {
      assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## Editorial changes\n- 2026-11-22: path\n` }).code, 0, JSON.stringify(invalid));
      assert.equal(hook(ADR, { content: `${fixPath(ADR)}\n## X\n- 2026-11-22: path\n` }).code, 2, JSON.stringify(invalid));
      assert.match(hook(ADR, { old: "`src/orders/`", new: "`apps/orders/`" }).err, /## Editorial changes/);
    });
  }
});

test("superseding stays allowed, but only as a pure status change", () => {
  assert.equal(hook(ADR, { old: "status: accepted", new: "status: superseded by ADR-0002" }).code, 0);
  assert.equal(hook(ADR, { content: fixPath(ADR).replace("status: accepted", "status: superseded by ADR-0002") }).code, 2);
});

test("a proposed ADR can be edited freely", () => {
  const proposed = ADR.replace("status: accepted", "status: proposed");
  assert.equal(hook(proposed, { old: "`src/orders/`", new: "`apps/orders/`" }).code, 0);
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
