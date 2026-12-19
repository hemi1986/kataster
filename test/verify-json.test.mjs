import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");
const yamlSource = resolve(root, ".claude", "node_modules", "yaml");

// A test must not be taken for a step of an orchestrator run – nor for an agent's session (E5).
const clean = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const key of ["CLAUDECODE", "OPENCODE", "KATASTER_ORCHESTRATED"]) if (!(key in extra)) delete env[key];
  return env;
};

function git(dir, ...args) {
  const r = spawnSync("git", ["-c", "user.email=verify@example.test", "-c", "user.name=Verify", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
}

const OK = "node -e \"console.log('fine')\"";

/** An installed, committed project; `commands` replaces the lint/typecheck/test commands of its profile. */
function project(commands = {}, { deps = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-verify-json-"));
  write(dir, "package.json", JSON.stringify({ name: "shop" }));
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8", env: clean() });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  if (deps) {
    mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
    cpSync(yamlSource, join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  }
  const file = join(dir, ".claude", "project.json");
  const profile = JSON.parse(readFileSync(file, "utf8"));
  profile.commands = { ...profile.commands, ...commands };
  writeFileSync(file, JSON.stringify(profile, null, 2), "utf8");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const verify = (dir, ...args) =>
  spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "verify.ts"), ...args], { cwd: dir, encoding: "utf8", env: clean() });
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const step = (doc, name) => doc.steps.find((s) => s.name === name);

test("--json: a green run is written with every step and no output", () => {
  const dir = project({ lint: OK, typecheck: OK, test: OK });
  const out = join(dir, "result", "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const doc = readJson(out);
  assert.equal(doc.ok, true);
  assert.equal(doc.commit, git(dir, "rev-parse", "--short", "HEAD"));
  assert.match(doc.at, /^\d{4}-\d\d-\d\dT/);
  for (const name of ["lint", "typecheck", "test", "events.yaml", "stories + spec linter", "scenario ↔ test traceability"]) {
    assert.equal(step(doc, name)?.ok, true, name);
  }
  assert.ok(doc.steps.filter((s) => s.ok).every((s) => !("output" in s)), "a green step has no output");
  assert.ok(existsSync(join(dir, ".claude", "state", "last-verify.json")));
  assert.match(r.stdout, /fine/, "the output is still shown");
});

test("--json: without the option the output, the exit code and the state file are what they were", () => {
  const dir = project({ lint: OK, test: "node -e \"console.log('boom'); process.exit(1)\"" });
  const plain = verify(dir);
  const plainState = readJson(join(dir, ".claude", "state", "last-verify.json"));
  const out = join(dir, "verify.json");
  const json = verify(dir, "--json", out);
  const jsonState = readJson(join(dir, ".claude", "state", "last-verify.json"));
  assert.equal(plain.status, 1);
  assert.equal(json.status, plain.status);
  assert.equal(json.stdout, plain.stdout);
  assert.deepEqual(jsonState.steps, plainState.steps);
  assert.equal(jsonState.ok, plainState.ok);
  assert.ok(!existsSync(join(dir, "result.json")));
  const again = verify(dir);
  assert.equal(again.status, 1);
  assert.ok(!JSON.stringify(readJson(join(dir, ".claude", "state", "last-verify.json"))).includes("output"), "the state file never holds output");
});

test("--json: a red test names its message in the file, without colour codes; the other steps stay green", () => {
  const dir = project({ lint: OK, test: "node -e \"console.log('\\u001b[31mAssertionError: expected 2, got 3\\u001b[0m'); process.exit(1)\"" });
  const out = join(dir, "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 1);
  const doc = readJson(out);
  assert.equal(doc.ok, false);
  const red = step(doc, "test");
  assert.equal(red.ok, false);
  assert.match(red.output, /AssertionError: expected 2, got 3/);
  assert.doesNotMatch(red.output, /\u001b/);
  assert.equal(step(doc, "lint").ok, true);
  assert.ok(!("output" in step(doc, "lint")));
  assert.deepEqual(doc.steps.filter((s) => !s.ok && !s.advisory).map((s) => s.name), ["test"]);
});

test("--json: each kind of red step carries its output – a shell command, a script, stderr too", () => {
  const dir = project({ lint: "node -e \"console.error('lint: unused variable x'); process.exit(1)\"", typecheck: OK, test: OK });
  write(dir, "docs/stories/ST-001-broken.md", "---\nnot: a story\n---\n# broken\n");
  const out = join(dir, "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 1);
  const doc = readJson(out);
  assert.match(step(doc, "lint").output, /lint: unused variable x/);
  const linter = step(doc, "stories + spec linter");
  assert.equal(linter.ok, false);
  assert.ok(linter.output.length > 0, "the linter's own message");
});

test("--json: the output is the last 20 000 characters", () => {
  const dir = project({ test: "node -e \"console.log('first line'); console.log('x'.repeat(30000)); console.log('LAST LINE'); process.exit(1)\"" });
  const out = join(dir, "verify.json");
  verify(dir, "--json", out);
  const { output } = step(readJson(out), "test");
  assert.equal(output.length, 20_000);
  assert.match(output, /LAST LINE\n$/);
  assert.doesNotMatch(output, /first line/);
});

test("--json: a step that is only a hint is marked advisory and does not turn the run red", () => {
  const dir = project({ lint: OK });
  const out = join(dir, "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /repository map \(advisory, not blocking\)/);
  const doc = readJson(out);
  assert.equal(doc.ok, true);
  const map = step(doc, "repository map");
  assert.equal(map.advisory, true);
  assert.equal(map.ok, false);
  assert.match(map.output, /repo-map\.json/);
  assert.equal(step(doc, "events.yaml").advisory, undefined);
  assert.equal(readJson(join(dir, ".claude", "state", "last-verify.json")).ok, true);
});

test("--json: a skipped step is marked", () => {
  const dir = project({ lint: OK, typecheck: OK });
  const out = join(dir, "verify.json");
  verify(dir, "--json", out);
  assert.deepEqual(step(readJson(out), "test"), { name: "test", ok: true, skipped: true });
});

test("--json: a flaky test file is green in the file and named", () => {
  const dir = project({
    test: "node scripts/suite.mjs",
    testFile: "node scripts/one.mjs {file}",
  });
  write(dir, "test/a.test.mjs", "// a test file\n");
  write(dir, "scripts/suite.mjs", [
    "import { existsSync, writeFileSync } from 'node:fs';",
    "if (existsSync('seen')) process.exit(0);",
    "writeFileSync('seen', '1');",
    "console.log('✗ FAIL test/a.test.mjs');",
    "process.exit(1);",
    "",
  ].join("\n"));
  write(dir, "scripts/one.mjs", "console.log('ran', process.argv[2]);\n");
  write(dir, ".gitignore", `${readFileSync(join(dir, ".gitignore"), "utf8")}\nseen\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "tests");
  const out = join(dir, "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const doc = readJson(out);
  assert.equal(doc.ok, true);
  assert.equal(step(doc, "test").ok, true);
  assert.ok(!("output" in step(doc, "test")));
  assert.deepEqual(doc.flaky, ["test/a.test.mjs"]);
});

test("--json: a red test that is red again on its own keeps both outputs, the end is the file's own run", () => {
  const dir = project({ test: "node scripts/suite.mjs", testFile: "node scripts/one.mjs {file}" });
  write(dir, "test/a.test.mjs", "// a test file\n");
  write(dir, "scripts/suite.mjs", "console.log('✗ FAIL test/a.test.mjs'); process.exit(1);\n");
  write(dir, "scripts/one.mjs", "console.log('still red: expected 1 got 2'); process.exit(1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "tests");
  const out = join(dir, "verify.json");
  assert.equal(verify(dir, "--json", out).status, 1);
  const { output } = step(readJson(out), "test");
  assert.match(output, /✗ FAIL test\/a\.test\.mjs/);
  assert.match(output, /still red: expected 1 got 2/);
  assert.ok(output.indexOf("FAIL test/a.test.mjs") < output.indexOf("still red"));
});

test("--json with --reuse: a green run for the same code is written as reused, without steps", () => {
  const dir = project({ lint: OK });
  const head = git(dir, "rev-parse", "--short", "HEAD");
  write(dir, ".claude/state/last-verify.json", JSON.stringify({ at: "2026-12-13T10:00:00.000Z", branch: "main", commit: head, dirty: false, ok: true, steps: [{ name: "lint", ok: true }] }));
  const out = join(dir, "verify.json");
  const r = verify(dir, "--reuse", "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /verify reused/);
  const doc = readJson(out);
  assert.deepEqual(Object.keys(doc).sort(), ["at", "commit", "ok", "reused", "steps"]);
  assert.equal(doc.ok, true);
  assert.equal(doc.reused, true);
  assert.deepEqual(doc.steps, []);
  assert.equal(doc.commit, head);
});

test("--json with --reuse: a run that cannot be reused runs every step and writes them", () => {
  const dir = project({ lint: OK });
  const out = join(dir, "verify.json");
  const r = verify(dir, "--reuse", "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /not reused \(no earlier run\)/);
  const doc = readJson(out);
  assert.equal(doc.reused, undefined);
  assert.ok(doc.steps.length > 5);
});

test("--json: a file of an earlier run is never left behind, and a missing file name is a usage error", () => {
  const dir = project({ lint: OK });
  const out = join(dir, "verify.json");
  writeFileSync(out, JSON.stringify({ ok: true, steps: [], stale: true }), "utf8");
  verify(dir, "--json", out);
  assert.equal(readJson(out).stale, undefined);

  const none = verify(dir, "--json");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /--json needs a file/);
  assert.equal(verify(dir, "--json", "--e2e").status, 2);
});

// --------------------------------------------------------------------------
// Hooks in an orchestrated step
// --------------------------------------------------------------------------
const hook = (dir, script, input, env = {}) =>
  spawnSync(process.execPath, [join(dir, ".claude", "hooks", script)], {
    cwd: dir,
    encoding: "utf8",
    input: JSON.stringify(input),
    env: clean({ CLAUDE_PROJECT_DIR: dir, ...env }),
  });

test("stop-gate.ts: red as before, silent in a step of kataster staffellauf", () => {
  const dir = project();
  write(dir, "tsconfig.json", "{}");
  write(dir, "node_modules/.bin/tsc", "#!/bin/sh\necho 'error TS0000: red'\nexit 1\n");
  chmodSync(join(dir, "node_modules/.bin/tsc"), 0o755);
  write(dir, "src/order.ts", "export const order = 1;\n");
  write(dir, ".gitignore", `${readFileSync(join(dir, ".gitignore"), "utf8")}\nnode_modules/\ntsconfig.json\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "code");
  write(dir, "src/order.ts", "export const order = 2;\n");

  const plain = hook(dir, "stop-gate.ts", {});
  assert.equal(plain.status, 2, plain.stderr);
  assert.match(plain.stderr, /error TS0000/);
  const orchestrated = hook(dir, "stop-gate.ts", {}, { KATASTER_ORCHESTRATED: "1" });
  assert.equal(orchestrated.status, 0);
  assert.equal(orchestrated.stderr, "");
  assert.equal(hook(dir, "stop-gate.ts", {}, { KATASTER_ORCHESTRATED: "0" }).status, 2, "only 1 switches it off");
});

test("session-start.ts: reports what is missing as before, nothing in a step of kataster staffellauf", () => {
  const dir = project({}, { deps: false });
  const plain = hook(dir, "session-start.ts", {});
  assert.equal(plain.status, 0);
  assert.match(plain.stdout, /Tooling dependencies are missing/);
  const orchestrated = hook(dir, "session-start.ts", {}, { KATASTER_ORCHESTRATED: "1" });
  assert.equal(orchestrated.status, 0);
  assert.equal(orchestrated.stdout, "");
});

test("metrics.ts: rewrites a mark call as before, leaves it alone in a step of kataster staffellauf", () => {
  const dir = project();
  const input = {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "node .claude/skills/metrics/scripts/story-metrics.ts mark ST-001 verify start", description: "d" },
    session_id: "s1",
  };
  const plain = hook(dir, "metrics.ts", input);
  assert.equal(plain.status, 0);
  assert.match(JSON.parse(plain.stdout).hookSpecificOutput.updatedInput.command, /mark --harness claude-code --session 's1'/);
  const orchestrated = hook(dir, "metrics.ts", input, { KATASTER_ORCHESTRATED: "1" });
  assert.equal(orchestrated.status, 0);
  assert.equal(orchestrated.stdout, "");
});

test("the other hooks stay in an orchestrated step: protect-files still blocks", () => {
  const dir = project();
  const r = hook(
    dir,
    "protect-files.ts",
    { tool_name: "Write", tool_input: { file_path: join(dir, ".claude", "state", "orchestrator", "run-1", "run.json"), content: "{}" }, cwd: dir },
    { KATASTER_ORCHESTRATED: "1" },
  );
  assert.equal(r.status, 2, r.stderr);
});

test("the OpenCode plugin gives an orchestrated step no status block and no idle gate", () => {
  const text = readFileSync(join(root, ".opencode", "plugins", "kataster", "index.ts"), "utf8");
  assert.match(text, /const orchestrated = process\.env\.KATASTER_ORCHESTRATED === "1"/);
  const created = text.slice(text.indexOf('types: ["session.created"]'), text.indexOf('run("session-start.ts"'));
  assert.match(created, /if \(orchestrated\) continue;/, "before the status block and the metrics call");
  const idle = text.slice(text.indexOf('"experimental.idle"'), text.indexOf('run("stop-gate.ts"'));
  assert.match(idle, /if \(orchestrated\) return;/, "before the gate runs");
});

/** A project whose suite fails once per checkout and passes on its own – a flaky file – committed. */
function flakyProject() {
  const dir = project({ test: "node scripts/suite.mjs", testFile: "node scripts/one.mjs {file}" });
  write(dir, "test/a.test.mjs", "// a test file\n");
  write(dir, "scripts/suite.mjs", [
    "import { existsSync, writeFileSync } from 'node:fs';",
    "if (existsSync('seen')) process.exit(0);",
    "writeFileSync('seen', '1');",
    "console.log('✗ FAIL test/a.test.mjs');",
    "process.exit(1);",
    "",
  ].join("\n"));
  write(dir, "scripts/one.mjs", "console.log('ran', process.argv[2]);\n");
  write(dir, ".gitignore", `${readFileSync(join(dir, ".gitignore"), "utf8")}\nseen\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "tests");
  return dir;
}

test("KATASTER_ORCHESTRATED=1: a flaky file is in the JSON, but verify.ts does not write the shared log", () => {
  const dir = flakyProject();
  const out = join(dir, "verify.json");
  const r = spawnSync(process.execPath, [join(dir, ".claude", "skills", "implement", "scripts", "verify.ts"), "--json", out], {
    cwd: dir, encoding: "utf8", env: { ...clean(), KATASTER_ORCHESTRATED: "1" },
  });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(readJson(out).flaky, ["test/a.test.mjs"]);
  assert.ok(!existsSync(join(dir, "docs", "stories", "metrics", "flaky.jsonl")), "the orchestrator writes the line, on the integration branch");
});

test("without KATASTER_ORCHESTRATED the shared log is still written, one line per flaky file", () => {
  const dir = flakyProject();
  assert.equal(verify(dir, "--json", join(dir, "verify.json")).status, 0);
  const lines = readFileSync(join(dir, "docs", "stories", "metrics", "flaky.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).file, "test/a.test.mjs");
});

test("verify.retryFlaky: false – a flaky file stays red, is not run again and is logged nowhere", () => {
  const dir = flakyProject();
  const file = join(dir, ".claude", "project.json");
  writeFileSync(file, JSON.stringify({ ...readJson(file), verify: { retryFlaky: false } }, null, 2), "utf8");
  const out = join(dir, "verify.json");
  const r = verify(dir, "--json", out);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /not retried: the retry is turned off \(`verify\.retryFlaky` in \.claude\/project\.json\)/);
  assert.doesNotMatch(r.stdout, /once more/);
  const doc = readJson(out);
  assert.equal(step(doc, "test").ok, false);
  assert.equal(doc.flaky, undefined);
  assert.equal(readJson(join(dir, ".claude", "state", "last-verify.json")).flaky, undefined);
  assert.ok(!existsSync(join(dir, "docs", "stories", "metrics", "flaky.jsonl")));
});

test("--json with --reuse: the flaky files of the reused run stay in the JSON", () => {
  const dir = project({ lint: OK });
  const head = git(dir, "rev-parse", "--short", "HEAD");
  write(dir, ".claude/state/last-verify.json", JSON.stringify({ at: "2026-12-13T10:00:00.000Z", branch: "main", commit: head, dirty: false, ok: true, flaky: ["test/a.test.mjs"], steps: [{ name: "lint", ok: true }] }));
  const out = join(dir, "verify.json");
  const r = verify(dir, "--reuse", "--json", out);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const doc = readJson(out);
  assert.equal(doc.reused, true);
  assert.deepEqual(doc.flaky, ["test/a.test.mjs"]);
});
