import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kataster-done-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(resolve(root, ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  return dir;
}

const story = (id, title, status) =>
  `---\nid: ${id}\ntitle: ${title}\ntype: chore\nstatus: ${status}\n---\n\n## Story\n${title}.\n`;

const run = (dir, script, args = []) =>
  spawnSync(process.execPath, [join(dir, ".claude", "skills", script), ...args], { cwd: dir, encoding: "utf8" });

test("BACKLOG.md lists the open stories only; DONE.md lists the done and superseded ones", () => {
  const dir = repo();
  mkdirSync(join(dir, "docs", "stories"), { recursive: true });
  for (const [id, title, status] of [
    ["ST-001", "Open one", "ready"],
    ["ST-002", "Finished one", "done"],
    ["ST-003", "Replaced one", "superseded"],
    ["ST-004", "Draft one", "draft"],
  ]) writeFileSync(join(dir, "docs", "stories", `${id}-x.md`), story(id, title, status), "utf8");
  const r = run(dir, "user-stories/scripts/render-backlog.ts");
  assert.equal(r.status, 0, r.stderr);

  const backlog = readFileSync(join(dir, "docs", "stories", "BACKLOG.md"), "utf8");
  assert.match(backlog, /Open one/);
  assert.match(backlog, /Draft one/);
  assert.doesNotMatch(backlog, /Finished one|Replaced one/);
  assert.doesNotMatch(backlog, /## Done|## Superseded/);
  assert.match(backlog, /4 stories/, "the counts still cover every status");
  assert.match(backlog, /Done: 1/);
  assert.match(backlog, /Superseded: 1/);
  assert.match(backlog, /\[DONE\.md\]\(DONE\.md\)/);

  const done = readFileSync(join(dir, "docs", "stories", "DONE.md"), "utf8");
  assert.match(done, /^# Done and superseded/);
  assert.match(done, /## Done[\s\S]*Finished one/);
  assert.match(done, /## Superseded[\s\S]*Replaced one/);
  assert.doesNotMatch(done, /Open one|Draft one/);
  assert.match(done, /\[BACKLOG\.md\]\(BACKLOG\.md\)/);
});

test("without a finished story BACKLOG.md names no DONE.md and DONE.md says so; neither file is a story", () => {
  const dir = repo();
  mkdirSync(join(dir, "docs", "stories"), { recursive: true });
  writeFileSync(join(dir, "docs", "stories", "ST-001-x.md"), story("ST-001", "Open one", "ready"), "utf8");
  assert.equal(run(dir, "user-stories/scripts/render-backlog.ts").status, 0);
  assert.doesNotMatch(readFileSync(join(dir, "docs", "stories", "BACKLOG.md"), "utf8"), /DONE\.md/);
  assert.match(readFileSync(join(dir, "docs", "stories", "DONE.md"), "utf8"), /No story is done or superseded yet/);
  const lint = run(dir, "user-stories/scripts/lint-story.ts");
  assert.doesNotMatch(`${lint.stdout}${lint.stderr}`, /DONE\.md|BACKLOG\.md/, "a generated file is no story");
});

test("DONE.md is protected like BACKLOG.md and a formatter is told to leave it alone", () => {
  const dir = repo();
  for (const name of ["BACKLOG.md", "DONE.md"]) {
    const file = join(dir, "docs", "stories", name);
    const r = spawnSync(process.execPath, [join(dir, ".claude", "hooks", "protect-files.ts")], {
      input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: file, content: "x" }, cwd: dir }),
      encoding: "utf8",
    });
    assert.notEqual(r.status, 0, `${name} must be blocked`);
    assert.match(`${r.stdout}${r.stderr}`, /is generated/);
  }
  assert.ok(existsSync(join(root, "src", "tool-ignores.mjs")));
  assert.match(readFileSync(join(root, "src", "tool-ignores.mjs"), "utf8"), /docs\/stories\/DONE\.md/);
});
