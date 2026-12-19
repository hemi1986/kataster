import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { touchesProblems } from "../.claude/lib/discovery.ts";

// --------------------------------------------------------------------------
// `touches` (T15): the paths a story is expected to change – planning, not a specification
// --------------------------------------------------------------------------
const here = dirname(fileURLToPath(import.meta.url));
const exists = (...dirs) => (dir) => dirs.includes(dir);
const problems = (touches, status = "review", dirs = ["src", "src/orders", "src/orders/exists.ts"]) => touchesProblems(touches === undefined ? {} : { touches }, status, exists(...dirs));

test("touches: a path or glob whose directory exists is fine", () => {
  assert.deepEqual(problems(["src/orders/**", "src/orders/create.ts", "src/orders/exists.ts", "src/**/*.ts", "*.md", "src/ord*"]), { errors: [], warnings: [] });
});

test("touches: an absolute path, `..`, a backslash and an empty entry are errors – in every status", () => {
  for (const status of ["draft", "ready", "done"]) {
    assert.match(problems(["/etc/passwd"], status).errors[0], /'\/etc\/passwd' is absolute/);
    assert.match(problems(["C:/work/src"], status).errors[0], /is absolute/);
    assert.match(problems(["../other/**"], status).errors[0], /leaves the repository/);
    assert.match(problems(["src/../../x"], status).errors[0], /leaves the repository/);
    assert.match(problems(["src\\orders"], status).errors[0], /has a backslash/);
    assert.match(problems([""], status).errors[0], /empty entry/);
    assert.match(problems(["  "], status).errors[0], /empty entry/);
  }
  assert.match(problems("src/orders").errors[0], /must be a list/);
  assert.match(problems([3]).errors[0], /not a string/);
  // a name that only contains two dots is no `..` segment
  assert.deepEqual(problems(["src/orders/a..b.ts"]).errors, []);
});

test("touches: missing is a warning while the story is written, never for a story that is ready or further", () => {
  for (const status of ["draft", "review", "ready-for-human-review"]) {
    const { errors, warnings } = problems(undefined, status);
    assert.deepEqual(errors, []);
    assert.match(warnings[0], /no 'touches'/);
  }
  for (const status of ["ready", "in-progress", "done", "superseded"]) assert.deepEqual(problems(undefined, status), { errors: [], warnings: [] });
});

test("touches: a directory that does not exist is a warning (a new module is allowed) – and again none for a story that is ready or further", () => {
  const draft = problems(["src/billing/**", "src/orders/**"], "draft");
  assert.deepEqual(draft.errors, []);
  assert.equal(draft.warnings.length, 1);
  assert.match(draft.warnings[0], /'src\/billing\/\*\*': 'src\/billing' does not exist/);
  // The directory in front of the first wildcard counts: `src/bill*` looks at `src`, a concrete path at itself.
  assert.deepEqual(problems(["src/bill*"], "review").warnings, []);
  // A new file in a directory that is there is the usual case; one in a directory that is not is a new module.
  assert.deepEqual(problems(["src/orders/new.ts"], "review").warnings, []);
  assert.match(problems(["src/billing/new.ts"], "review").warnings[0], /'src\/billing\/new\.ts': 'src\/billing' does not exist/);
  assert.deepEqual(problems(["src/billing/**"], "ready"), { errors: [], warnings: [] });
});

test("lint-story: an error fails the gate, a missing field is a warning, an old story that is ready stays quiet", () => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-touches-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const init = spawnSync(process.execPath, [join(here, "..", "bin", "kataster.mjs"), "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(resolve(here, "..", ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  mkdirSync(join(dir, "src", "orders"), { recursive: true });
  const story = (id, status, touches) => writeFileSync(join(dir, "docs", "stories", `${id}-x.md`), `---\nid: ${id}\ntitle: Story ${id}\ntype: chore\npriority: should\nrisk: low\nstatus: ${status}\n${touches}---\n\n## Task\nTidy.\n\n## Acceptance Criteria\n- [ ] one\n`);
  mkdirSync(join(dir, "docs", "stories"), { recursive: true });
  story("ST-001", "review", "touches: [src/orders/**]\n");
  story("ST-002", "review", "");
  story("ST-003", "ready", "");
  story("ST-004", "review", "touches: [/abs/path]\n");
  const lint = (id) => {
    const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", "user-stories", "scripts", "lint-story.ts"), id], { cwd: dir, encoding: "utf8" });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const ok = lint("ST-001");
  assert.equal(ok.code, 0, ok.out);
  assert.doesNotMatch(ok.out, /touches/);
  const missing = lint("ST-002");
  assert.equal(missing.code, 0, missing.out);
  assert.match(missing.out, /no 'touches'/);
  const old = lint("ST-003");
  assert.equal(old.code, 0, old.out);
  assert.doesNotMatch(old.out, /touches/);
  const bad = lint("ST-004");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /is absolute/);
});

test("touches: an empty list (the template's) counts as a missing field – the same warning in the same statuses", () => {
  for (const status of ["draft", "review", "ready-for-human-review"]) {
    assert.deepEqual(problems([], status), problems(undefined, status));
    assert.equal(problems([], status).warnings.length, 1, status);
  }
  for (const status of ["ready", "in-progress", "done"]) assert.deepEqual(problems([], status), { errors: [], warnings: [] });
});

test("touches: a test path is a warning while the story is written – the entry would hold the story back", () => {
  const found = problems(["src/orders/**", "tests/**"], "draft", ["src", "src/orders", "tests"]);
  assert.deepEqual(found.errors, []);
  assert.deepEqual(found.warnings, ["touches 'tests/**' is a test path – leave tests out: every story changes tests, and the entry would make the story wait for every other one"]);
  assert.deepEqual(problems(["tests/**"], "ready"), { errors: [], warnings: [] });
});
