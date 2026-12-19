import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { failedTestFiles, flakySummary, retryCommand, retryEnabled, retryGreen, retryRefusal } from "../.claude/lib/flaky.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

// --------------------------------------------------------------------------
// The pure parts
// --------------------------------------------------------------------------
test("failedTestFiles: reads the failed files of the common runners, and only files that exist", () => {
  const all = () => true;
  const vitest = [
    " ✓ src/cart.test.ts (4)",
    " ❯ src/order.test.ts (3 tests | 1 failed)",
    "\u001b[31m FAIL \u001b[39m src/order.test.ts > places an order > in time",
    " Test Files  1 failed | 1 passed (2)",
  ].join("\n");
  assert.deepEqual(failedTestFiles(vitest, "/repo", all), ["src/order.test.ts"]);
  assert.deepEqual(failedTestFiles("PASS src/a.spec.js\nFAIL src/b.spec.js\n  ● b › works", "/repo", all), ["src/b.spec.js"]);
  assert.deepEqual(failedTestFiles("FAILED tests/test_order.py::test_places - AssertionError", "/repo", all), ["tests/test_order.py"]);
  assert.deepEqual(failedTestFiles("✖ waits for the lock (12ms)\ntest at test/lock.test.mjs:12:1", "/repo", all), ["test/lock.test.mjs"]);
  // An absolute path or a file URL inside the repository becomes relative; one outside is not ours.
  assert.deepEqual(failedTestFiles("not ok 3 - file:///repo/test/a.test.mjs:5:1\nFAIL /elsewhere/b.test.ts", "/repo", all), ["test/a.test.mjs"]);
  // A passing line that merely says "failed" is no failure, and a path that does not exist is not guessed at.
  assert.deepEqual(failedTestFiles(" ✓ src/pay.test.ts > shows failed payments", "/repo", all), []);
  assert.deepEqual(failedTestFiles("FAIL src/order.test.ts", "/repo", () => false), []);
  assert.deepEqual(failedTestFiles("3 failed, 12 passed", "/repo", all), []);
});

test("retryCommand: the configured command, else the test command where it takes a file", () => {
  const f = "src/order.test.ts";
  assert.deepEqual(retryCommand("npm test", "npx vitest run {file}", f), { command: "npx vitest run src/order.test.ts", derived: false });
  assert.deepEqual(retryCommand("npm test", "node --test", f), { command: "node --test src/order.test.ts", derived: false });
  assert.deepEqual(retryCommand("npm test", undefined, f), { command: "npm test -- src/order.test.ts", derived: true });
  assert.deepEqual(retryCommand("npm run test:unit -- --run", "", f), { command: "npm run test:unit -- --run src/order.test.ts", derived: true });
  assert.deepEqual(retryCommand("pnpm test", undefined, f), { command: "pnpm test src/order.test.ts", derived: true });
  assert.deepEqual(retryCommand("npx vitest run", undefined, f), { command: "npx vitest run src/order.test.ts", derived: true });
  assert.deepEqual(retryCommand("pytest -q", undefined, "tests/test_a.py"), { command: "pytest -q tests/test_a.py", derived: true });
  assert.equal(retryCommand("go test ./...", undefined, f), null);
  assert.equal(retryCommand("npm run lint && npm test", undefined, f), null, "a chain takes no file");
  assert.equal(retryCommand("npm test", undefined, "src/my order.test.ts").command, 'npm test -- "src/my order.test.ts"');
});

test("retryRefusal and retryGreen: few files, a command, and a retry that shows it ran the file", () => {
  const retry = { command: "x", derived: true };
  assert.match(retryRefusal([], retry), /no failed test file could be read/);
  assert.match(retryRefusal(["a", "b", "c", "d", "e", "f"], retry), /6 test files failed – more than 5 is not flakiness/);
  assert.match(retryRefusal(["a"], null), /set `commands\.testFile`/);
  assert.equal(retryRefusal(["a"], retry), null);
  assert.equal(retryGreen(1, "order.test.ts", "src/order.test.ts", retry), false);
  assert.equal(retryGreen(0, "No tests found, exiting with code 0", "src/order.test.ts", retry), false, "a derived retry that ran nothing is not green");
  assert.equal(retryGreen(0, "> shop@1.0.0 test\n> vitest run src/order.test.ts\n\nok", "src/order.test.ts", retry), false, "the echoed command is not the runner");
  assert.equal(retryGreen(0, "No tests found, exiting with code 0\nPattern: src/order.test.ts - 0 matches", "src/order.test.ts", retry), false);
  assert.equal(retryGreen(0, " ✓ src/order.test.ts (3)", "src/order.test.ts", retry), true);
  assert.equal(retryGreen(0, "", "src/order.test.ts", { command: "x", derived: false }), true, "a configured command is trusted");
});

test("retryEnabled and retryRefusal: only an explicit false turns the retry off, and it is checked first", () => {
  assert.equal(retryEnabled({ verify: { retryFlaky: false } }), false);
  for (const profile of [undefined, null, {}, { verify: {} }, { verify: { retryFlaky: true } }, { verify: { retryFlaky: "false" } }]) {
    assert.equal(retryEnabled(profile), true, JSON.stringify(profile));
  }
  const off = "the retry is turned off (`verify.retryFlaky` in .claude/project.json)";
  assert.equal(retryRefusal(["a"], { command: "x", derived: true }, false), off);
  assert.equal(retryRefusal([], null, false), off);
});

test("flakySummary: per file how often and when last, the most frequent first", () => {
  const log = [
    { at: "2026-12-01T10:00:00.000Z", file: "a.test.ts", branch: "x", commit: "1" },
    { at: "2026-12-03T10:00:00.000Z", file: "b.test.ts", branch: "x", commit: "2" },
    { at: "2026-12-05T10:00:00.000Z", file: "b.test.ts", branch: "y", commit: "3" },
  ];
  assert.deepEqual(flakySummary(log), [
    { file: "b.test.ts", times: 2, last: "2026-12-05T10:00:00.000Z" },
    { file: "a.test.ts", times: 1, last: "2026-12-01T10:00:00.000Z" },
  ]);
  assert.deepEqual(flakySummary(log, Date.parse("2026-12-04")), [{ file: "b.test.ts", times: 1, last: "2026-12-05T10:00:00.000Z" }]);
});

// --------------------------------------------------------------------------
// verify.ts
// --------------------------------------------------------------------------
function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.email=verify@example.test", "-c", "user.name=Verify", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}
function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}

/**
 * A project whose suite fails for `test/lock.test.mjs` on its first run only. The runner prints what a real one
 * would: `FAIL <file>` in the suite, `PASS <file>` for a file run on its own (`mode` red: it fails there too;
 * `mode` silent: it passes without naming the file).
 */
function project(commands, mode = "flaky") {
  const dir = mkdtempSync(join(tmpdir(), "kataster-flaky-"));
  write(dir, "package.json", JSON.stringify({ name: "shop", scripts: { test: "node scripts/run-tests.mjs" } }));
  write(dir, "test/lock.test.mjs", "// the test\n");
  write(
    dir,
    "scripts/run-tests.mjs",
    [
      'import { existsSync, writeFileSync } from "node:fs";',
      "const file = process.argv[2];",
      `const mode = ${JSON.stringify(mode)};`,
      "if (file) {",
      '  if (mode === "red") { console.log(`FAIL ${file}`); process.exit(1); }',
      '  console.log(mode === "silent" ? "ok" : `PASS ${file}`);',
      "  process.exit(0);",
      "}",
      'if (existsSync(".git/ran-once")) { console.log("PASS test/lock.test.mjs"); process.exit(0); }',
      'writeFileSync(".git/ran-once", "");',
      'console.log("FAIL test/lock.test.mjs > waits for the lock");',
      "process.exit(1);",
    ].join("\n"),
  );
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  const profile = join(dir, ".claude", "project.json");
  const p = JSON.parse(readFileSync(profile, "utf8"));
  p.commands = { ...p.commands, lint: "", typecheck: "", e2e: "", ...commands };
  writeFileSync(profile, JSON.stringify(p, null, 2));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}
const verify = (dir) => spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "verify.ts")], { cwd: dir, encoding: "utf8" });
const state = (dir) => JSON.parse(readFileSync(join(dir, ".claude", "state", "last-verify.json"), "utf8"));
const step = (dir) => state(dir).steps.find((s) => s.name === "test" || s.name === "npm run test");
const log = (dir) => join(dir, "docs", "stories", "metrics", "flaky.jsonl");

test("verify: a file that fails in the suite and is green on its own is reported as flaky – the suite does not run again", () => {
  const dir = project({ test: "node scripts/run-tests.mjs", testFile: "node scripts/run-tests.mjs {file}" });
  const r = verify(dir);
  const out = `${r.stdout}${r.stderr}`;
  assert.match(out, /━━ test: 1 failed file\(s\) once more, each on its own ━━\n\$ node scripts\/run-tests\.mjs test\/lock\.test\.mjs/);
  assert.match(out, /⚠ flaky: test\/lock\.test\.mjs – failed in the suite, green on its own/);
  assert.equal(step(dir).ok, true);
  assert.deepEqual(state(dir).flaky, ["test/lock.test.mjs"]);
  if (state(dir).ok) assert.match(out, /✓ verify passed – flaky: test\/lock\.test\.mjs/);
  const lines = readFileSync(log(dir), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].file, "test/lock.test.mjs");
  assert.equal(lines[0].branch, "main");
  assert.equal(state(dir).dirty, false, "the log is bookkeeping, like the collected metrics");

  // The report lists it.
  const report = spawnSync(process.execPath, [join(dir, ".claude", "skills", "metrics", "scripts", "story-metrics.ts"), "report"], { cwd: dir, encoding: "utf8" });
  assert.match(`${report.stdout}${report.stderr}`, /## Flaky tests[\s\S]*\| test\/lock\.test\.mjs\s+\|\s+1 \|/);

  // A green suite writes nothing.
  verify(dir);
  assert.equal(state(dir).flaky, undefined);
  assert.equal(readFileSync(log(dir), "utf8").trim().split("\n").length, 1);
});

test("verify: a file that is red again on its own keeps the step red", () => {
  const dir = project({ test: "node scripts/run-tests.mjs", testFile: "node scripts/run-tests.mjs {file}" }, "red");
  const r = verify(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ test failed – red again on its own: test\/lock\.test\.mjs/);
  assert.equal(step(dir).ok, false);
  assert.equal(existsSync(log(dir)), false);
});

test("verify: without a command for one file nothing is retried, and the step is red as before", () => {
  const dir = project({ test: "node scripts/run-tests.mjs" });
  const r = verify(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ test failed – not retried: no command runs one test file – set `commands\.testFile`/);
  assert.equal(step(dir).ok, false);
});

test("verify: a retry derived from the test command counts only when its output names the file", () => {
  let dir = project({ test: "npm test" });
  let r = verify(dir);
  assert.match(r.stdout, /\$ npm test -- test\/lock\.test\.mjs/);
  assert.equal(step(dir).ok, true, r.stdout);
  assert.deepEqual(state(dir).flaky, ["test/lock.test.mjs"]);

  dir = project({ test: "npm test" }, "silent");
  r = verify(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /red again on its own: test\/lock\.test\.mjs/);
});
