import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { schemaErrors } from "../.claude/lib/json-schema.ts";
import { harnessFiles, leaks, redactor } from "../.claude/lib/redact.ts";
import { commitCalls, commitsOf, repoLookup } from "../.claude/lib/run-commits.ts";
import { check, clipCommand, RunExportError, writeRun } from "../.claude/lib/run-export.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const fixtures = join(here, "fixtures", "export");
const schema = JSON.parse(readFileSync(resolve(here, "..", ".claude", "skills", "metrics", "schema", "run-export.schema.json"), "utf8"));
const version = JSON.parse(readFileSync(resolve(here, "..", "package.json"), "utf8")).version;

// Strings that look like secrets – built here, so the repository holds none. The fixtures carry `{{name}}` instead.
const SECRETS = {
  "github-token": `ghp_${"a1B2".repeat(9)}`,
  "aws-key": ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
  bearer: ["abcDEF123456", "ghiJKL7890"].join(""),
};
const withSecrets = (text) => text.replace(/\{\{([a-z-]+)\}\}/g, (_m, name) => SECRETS[name]);

/** One installation for the whole file – the export reads sessions, it writes nothing into the repository. */
const repo = (() => {
  const dir = mkdtempSync(join(tmpdir(), "kataster-export-"));
  writeFileSync(join(dir, "package.json"), "{}", "utf8");
  const result = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return dir;
})();
const work = () => mkdtempSync(join(tmpdir(), "kataster-export-run-"));

/** Copies the Claude Code fixture (main transcript + subagent) and returns the transcript path. */
function claudeTranscript(dir, sub = "transcripts") {
  const target = join(dir, sub);
  cpSync(join(fixtures, "claude"), target, { recursive: true });
  const transcript = join(target, "sess-export.jsonl");
  writeFileSync(transcript, withSecrets(readFileSync(transcript, "utf8")), "utf8");
  return transcript;
}

/** Builds the OpenCode database from the SQL fixture. */
function openCodeDb(dir) {
  const path = join(dir, "opencode.db");
  const db = new DatabaseSync(path);
  // one transaction – a commit per row costs seconds
  db.exec(`BEGIN;\n${withSecrets(readFileSync(join(fixtures, "opencode-v2.sql"), "utf8"))}\nCOMMIT;`);
  db.close();
  return path;
}

/** `kataster export-run …` in the installed repository, with an environment that names no secret of its own. */
function exportRun(dir, args, { cwd = repo, env = {} } = {}) {
  const r = spawnSync(process.execPath, [cli, "export-run", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, KATASTER_METRICS_STATE: join(dir, "state"), KATASTER_OPENCODE_DB: join(dir, "no-opencode.db"), ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function exported(dir, args, options) {
  const out = join(dir, "out", "run.json");
  const r = exportRun(dir, [...args, "--out", out], options);
  assert.equal(r.code, 0, r.out);
  const text = readFileSync(out, "utf8");
  return { doc: JSON.parse(text), text, out: r.out };
}

const tokens = (input, output, reasoning, cacheRead, cacheWrite, cacheWrite1h) => ({ input, output, reasoning, cacheRead, cacheWrite, cacheWrite1h });
const types = (doc) => doc.events.map((e) => e.type);
const only = (doc, type) => doc.events.filter((e) => e.type === type);


/** A git repository with fixed commit times – its own HOME, so no configuration of the machine reaches it. */
function git(dir, args, date) {
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Alex", GIT_AUTHOR_EMAIL: "alex@example.com", GIT_COMMITTER_NAME: "Alex", GIT_COMMITTER_EMAIL: "alex@example.com", ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", env });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
}

/** A Claude Code transcript with one tool call per entry – call n runs from 10:0n:10 to 10:0n:20, the session ends 10:09:00. */
function callTranscript(dir, calls, name = "sess-calls") {
  const base = { sessionId: name, cwd: "/home/alex/work/shop", version: "2.1.332", gitBranch: "main" };
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const lines = [{ ...base, type: "user", timestamp: "2026-11-20T10:00:00.000Z", uuid: "c-0", message: { role: "user", content: "Commit the discount." }, origin: { kind: "human" } }];
  calls.forEach((call, n) => {
    const at = (seconds) => `2026-11-20T10:0${n}:${seconds}.000Z`;
    lines.push({ ...base, type: "assistant", timestamp: at("10"), uuid: `c-${n}a`, message: { id: `msg_c${n}`, model: "claude-opus-5-5", role: "assistant", type: "message", content: [{ type: "tool_use", id: `t_c${n}`, name: call.tool ?? "Bash", input: call.input }], usage } });
    lines.push({ ...base, type: "user", timestamp: at("20"), uuid: `c-${n}b`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t_c${n}`, content: call.output ?? "", ...(call.error ? { is_error: true } : {}) }] }, ...(call.result ? { toolUseResult: call.result } : {}) });
  });
  lines.push({ ...base, type: "assistant", timestamp: "2026-11-20T10:09:00.000Z", uuid: "c-end", message: { id: "msg_end", model: "claude-opus-5-5", role: "assistant", type: "message", content: [{ type: "text", text: "Done." }], usage } });
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`, "utf8");
  return file;
}

/** `feature` holds the commit the session made at 10:00:19; `main` its squash from 10:03:00 with the same subject. */
function discountRepo(dir) {
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, ["init", "-q", "-b", "main", "."]);
  writeFileSync(join(repo, "old name.txt"), "a\nb\n");
  writeFileSync(join(repo, "gone.txt"), "x\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "Initial"], "2026-11-20T09:00:00Z");
  git(repo, ["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "old name.txt"), "a\nb\nc\n");
  git(repo, ["mv", "old name.txt", "new name.txt"]);
  git(repo, ["rm", "-q", "gone.txt"]);
  writeFileSync(join(repo, "img.bin"), Buffer.from([0, 1, 98, 105, 110]));
  writeFileSync(join(repo, "src", "order.ts"), `const DISCOUNT = 0.1;\n// ask alex@example.com, token ${SECRETS["github-token"]}\n`);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "Add discount", "-m", "Ten percent on the order total."], "2026-11-20T10:00:19Z");
  const branch = git(repo, ["rev-parse", "--short", "HEAD"]);
  git(repo, ["checkout", "-q", "main"]);
  git(repo, ["merge", "-q", "--squash", "feature"]);
  git(repo, ["commit", "-q", "-m", "Add discount"], "2026-11-20T10:03:00Z");
  const squash = git(repo, ["rev-parse", "--short", "HEAD"]);
  git(repo, ["branch", "-q", "-D", "feature"]); // the branch commit lives on in the reflog only
  return { repo, branch, squash };
}

/** What holds for every export: the schema, the order, and tokens that add up. */
function assertWellFormed(doc) {
  assert.deepEqual(schemaErrors(doc, schema), []);
  assert.deepEqual(doc.events.map((e) => e.seq), doc.events.map((_e, i) => i));
  assert.deepEqual(doc.events.map((e) => e.at), doc.events.map((e) => e.at).toSorted(), "events are ordered by start");
  const sum = doc.events.filter((e) => e.tokens).reduce((t, e) => Object.fromEntries(Object.keys(t).map((k) => [k, t[k] + e.tokens[k]])), tokens(0, 0, 0, 0, 0, 0));
  assert.deepEqual(sum, doc.run.tokens, "the tokens of the steps add up to the run's");
  const steps = doc.events.filter((e) => e.tokens).map((e) => e.step);
  assert.deepEqual(steps, steps.map((_s, i) => i + 1), "every step carries its tokens once, on its first event");
  assert.equal(doc.run.durationMs, doc.run.workMs + doc.run.userWaitMs);
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------
test("claude: a session without any story becomes an ordered, schema-valid event list", () => {
  const dir = work();
  const { doc, text, out } = exported(dir, ["--session", claudeTranscript(dir)]);
  assertWellFormed(doc);
  assert.match(out, /Run exported to .*run\.json/);

  assert.equal(doc.format, "kataster.run");
  assert.equal(doc.version, 2);
  assert.deepEqual(doc.generator, { name: "kataster", version });
  assert.deepEqual(doc.run, {
    harness: "claude-code",
    harnessVersion: "2.1.332",
    models: ["claude-opus-5-5", "claude-haiku-5-5"],
    start: "2026-11-20T10:00:00.000Z",
    end: "2026-11-20T10:05:08.000Z",
    durationMs: 308_000,
    // 60 s for the answer to the question, 180 s from the end of the turn to "Thanks"
    workMs: 68_000,
    userWaitMs: 240_000,
    // one response is three lines (thinking, text, tool call) and counted once; thinking stays inside output
    tokens: tokens(35, 362, 40, 23_300, 500, 500),
  });
  assert.deepEqual(doc.streams.map((s) => [s.id, s.parent, s.agentType, s.model]), [
    ["main", null, "main", "claude-opus-5-5"],
    ["sub-1", "main", "code-reviewer", "claude-haiku-5-5"],
  ]);
  assert.deepEqual(doc.streams[1].tokens, tokens(7, 30, 0, 700, 0, 0));

  // the injected reminder, the meta line and the subagent's task prompt are no user prompts
  assert.deepEqual(types(doc), [
    "prompt", "thinking", "text", "tool", "tool", "file-change", "file-change", "subagent-start",
    "tool", "text", "subagent-end", "tool", "tool", "wait", "text", "wait", "prompt", "text",
  ]);
  assert.deepEqual(only(doc, "prompt").map((e) => e.text), ["Add a 10 % discount to the order total. Ask <email> if unsure.", "Thanks"]);
  assert.ok(!text.includes("Today is a good day"), "an injected reminder is not part of the prompt");
  assert.ok(!text.includes("not exported") && !only(doc, "thinking").some((e) => "text" in e), "thinking has no text");

  // one response = one step: thinking, text and the Read call share step 1, its tokens sit on the first of them
  const [thinking, said, read, shell] = doc.events.slice(1, 5);
  assert.deepEqual([thinking.step, said.step, read.step, shell.step], [1, 1, 1, 2]);
  assert.deepEqual(thinking.tokens, tokens(10, 100, 40, 1000, 500, 500));
  assert.equal(thinking.model, "claude-opus-5-5");
  assert.equal(said.tokens, undefined);
  assert.deepEqual([read.tool, read.kind, read.status, read.durationMs], ["Read", "read", "ok", 1000]);

  // a tool call: the command, how long it ran, and its output cut to the budget
  assert.deepEqual([shell.tool, shell.kind, shell.status, shell.at, shell.durationMs], ["Bash", "shell", "ok", "2026-11-20T10:00:10.000Z", 10_000]);
  assert.match(shell.command, /npm test --prefix <workdir>$/);
  assert.deepEqual(shell.input, { description: "Run the tests" });
  assert.equal(shell.output.truncated, true);
  assert.equal(shell.output.lines, 69);
  assert.ok(shell.output.text.length < shell.output.chars && shell.output.text.length <= 2000 + 3);
  assert.match(shell.output.text, /^> shop@1\.0\.0 test\n[\s\S]*\n…\n[\s\S]*ℹ fail 0\n$/, "the beginning and the end stay");

  // an edit is a file change with a unified diff – not a tool call as well
  const [edit, create] = only(doc, "file-change");
  assert.deepEqual([edit.tool, edit.path, edit.operation, edit.additions, edit.deletions, edit.truncated], ["Edit", "src/order.ts", "edit", 2, 1, false]);
  assert.equal(
    edit.diff,
    "--- a/src/order.ts\n+++ b/src/order.ts\n@@ -1,1 +1,2 @@\n-export const total = (items) => items.reduce((n, i) => n + i.price, 0);\n+const DISCOUNT = 0.1;\n+export const total = (items) => items.reduce((n, i) => n + i.price, 0) * (1 - DISCOUNT);",
  );
  assert.deepEqual([create.tool, create.path, create.operation, create.additions, create.deletions], ["Write", "test/discount.test.ts", "create", 3, 0]);
  assert.ok(create.diff.startsWith("--- /dev/null\n+++ b/test/discount.test.ts\n@@ -0,0 +1,3 @@\n+import { total }"));
  assert.equal(create.partial, undefined);

  // a subagent: started by the main stream, its own events in its own stream, ended with what it reported
  const [start] = only(doc, "subagent-start");
  const [end] = only(doc, "subagent-end");
  assert.deepEqual([start.stream, start.agent, start.agentType, start.description, start.durationMs], ["main", "sub-1", "code-reviewer", "Review the discount", 20_000]);
  assert.equal(start.prompt, "Review src/order.ts in <workdir>.");
  assert.deepEqual([end.stream, end.agent, end.status, end.at, end.durationMs], ["main", "sub-1", "ok", "2026-11-20T10:00:55.000Z", 0]);
  assert.equal(end.result.text, "No findings. Checked by <user>'s reviewer.");
  assert.deepEqual(doc.events.filter((e) => e.stream === "sub-1").map((e) => [e.type, e.tool ?? null]), [["tool", "Grep"], ["text", null]]);

  // a failed call – its result line is dated before the line of the call, as Claude Code does for a fast tool
  assert.deepEqual(only(doc, "tool").filter((e) => e.status !== "ok").map((e) => [e.command, e.status, e.durationMs, e.output.text]), [["git push", "error", 0, "Error: remote rejected"]]);
  assert.deepEqual(only(doc, "wait").map((e) => [e.reason, e.at, e.durationMs]), [
    ["question", "2026-11-20T10:01:00.000Z", 60_000],
    ["prompt", "2026-11-20T10:02:06.000Z", 180_000],
  ]);

  // nothing of the harness's own bookkeeping leaves the machine
  for (const internal of ["sess-export", "toolu_agent1", "t_read", "msg_1", "u-01", "gitBranch"]) assert.ok(!text.includes(internal), internal);
});

test("claude: a permission prompt from Kataster's event log is waiting time, and the budgets are options", () => {
  const dir = work();
  mkdirSync(join(dir, "state"), { recursive: true });
  // asked while the tests ran; no reply was logged, so it ends with the next line of the transcript (10:00:20)
  const asked = { ts: "2026-11-20T10:00:11.000Z", harness: "claude-code", session: "sess-export", agent: "main", kind: "permission.asked", id: "p1" };
  writeFileSync(join(dir, "state", "events.jsonl"), `${JSON.stringify(asked)}\n`, "utf8");
  const { doc } = exported(dir, ["--session", claudeTranscript(dir), "--max-output", "150", "--max-diff", "4"]);
  assertWellFormed(doc);
  assert.deepEqual(only(doc, "wait").map((e) => [e.reason, e.durationMs]), [["permission", 9000], ["question", 60_000], ["prompt", 180_000]]);
  assert.equal(doc.run.userWaitMs, 249_000);

  const shell = only(doc, "tool").find((e) => e.kind === "shell");
  assert.ok(shell.output.truncated && shell.output.text.length <= 150 + 3);
  const [edit] = only(doc, "file-change");
  assert.deepEqual([edit.truncated, edit.diff.split("\n").length, edit.additions, edit.deletions], [true, 4, 2, 1], "the counts describe the whole diff");
});

// ---------------------------------------------------------------------------
// OpenCode
// ---------------------------------------------------------------------------
test("opencode: the same session from the database has the same shape", () => {
  const dir = work();
  const db = openCodeDb(dir);
  const { doc, text } = exported(dir, ["--session", "ses_root", "--harness", "opencode", "--db", db]);
  assertWellFormed(doc);

  assert.deepEqual(doc.run, {
    harness: "opencode",
    harnessVersion: "2.4.1",
    models: ["deepseek-v4.1-flash"],
    start: "2026-11-20T10:00:00.000Z",
    end: "2026-11-20T10:02:05.000Z",
    durationMs: 125_000,
    // 18 s for the question, 60 s idle until "Thanks"
    workMs: 47_000,
    userWaitMs: 78_000,
    // OpenCode reports reasoning beside output – normalised, it is inside
    tokens: tokens(156, 122, 35, 11_300, 200, 0),
  });
  assert.deepEqual(doc.streams.map((s) => [s.id, s.parent, s.agentType]), [["main", null, "main"], ["sub-1", "main", "code-reviewer"]]);
  assert.deepEqual(types(doc), [
    "prompt", "thinking", "text", "tool", "tool", "file-change", "file-change", "tool", "subagent-start",
    "tool", "text", "subagent-end", "tool", "wait", "text", "wait", "prompt", "text",
  ]);
  assert.ok(!text.includes("not exported"), "the reasoning text is never read");

  // exact times from the parts; all parts of one message are one step
  const [thinking, said, read, shell] = doc.events.slice(1, 5);
  assert.deepEqual([thinking.step, said.step, read.step, shell.step], [1, 1, 1, 1]);
  assert.deepEqual([thinking.at, thinking.durationMs], ["2026-11-20T10:00:02.000Z", 2000]);
  assert.deepEqual(thinking.tokens, tokens(100, 80, 30, 1000, 200, 0));
  assert.deepEqual([shell.tool, shell.kind, shell.status, shell.durationMs, shell.output.truncated], ["shell", "shell", "ok", 5000, true]);
  assert.equal(shell.command, "API_TOKEN=<secret:assignment> NODE_ENV=<redacted> npm test");

  const [edit, write] = only(doc, "file-change");
  assert.deepEqual([edit.tool, edit.path, edit.operation, edit.additions, edit.deletions], ["edit", "src/order.ts", "edit", 2, 1]);
  assert.ok(edit.diff.startsWith("--- a/src/order.ts\n+++ b/src/order.ts\n@@ -1,1 +1,2 @@\n-export const total"), "the harness's own patch header is replaced");
  // a write keeps no previous content: the new content as additions, marked
  assert.deepEqual([write.tool, write.path, write.operation, write.partial, write.additions, write.deletions], ["write", "test/discount.test.ts", "write", true, 3, 0]);
  assert.ok(write.diff.startsWith("--- a/test/discount.test.ts\n+++ b/test/discount.test.ts\n@@ -0,0 +1,3 @@\n+import"));

  const [start] = only(doc, "subagent-start");
  const [end] = only(doc, "subagent-end");
  assert.deepEqual([start.agent, start.agentType, start.durationMs, start.prompt], ["sub-1", "code-reviewer", 16_000, "Review src/order.ts in <workdir>."]);
  assert.deepEqual([end.agent, end.status, end.at, end.result.text], ["sub-1", "ok", "2026-11-20T10:00:38.000Z", "No findings. Checked by <user>'s reviewer."]);
  assert.deepEqual(only(doc, "tool").filter((e) => e.status === "error").map((e) => [e.command, e.output.text]), [["git push", "remote rejected"]]);
  assert.deepEqual(only(doc, "wait").map((e) => [e.reason, e.durationMs]), [["question", 18_000], ["prompt", 60_000]]);
  for (const internal of ["ses_root", "ses_child", "call_read", "m02"]) assert.ok(!text.includes(internal), internal);

  // the database from the environment, and the id of the child session: the same run
  const again = exported(work(), ["--session", "ses_child"], { env: { KATASTER_OPENCODE_DB: db } });
  assert.deepEqual(again.doc, doc);
});

test("opencode: a session of 2.2/2.3 keeps its parts in the messages – the export reads them there", () => {
  const dir = work();
  const { doc } = exported(dir, ["--session", "ses_inline", "--db", openCodeDb(dir)]);
  assertWellFormed(doc);
  assert.equal(doc.run.harnessVersion, "2.3.2");
  // a text has no time of its own there: it fills the gap between its neighbours
  assert.deepEqual(doc.events.map((e) => [e.type, e.at.slice(17, 19), e.durationMs, e.step ?? null]), [
    ["prompt", "00", 0, null],
    ["thinking", "02", 1000, 1],
    ["text", "03", 2000, 1],
    ["tool", "05", 1000, 1],
    ["tool", "07", 4000, 1],
    ["wait", "07", 4000, null],
    ["text", "11", 1000, 1],
  ]);
  assert.deepEqual(only(doc, "tool").map((e) => [e.kind, e.command ?? null, e.output.text]), [["shell", "git -C <workdir> status --short", " M src/order.ts"], ["question", null, "Yes"]]);
  assert.deepEqual([doc.run.durationMs, doc.run.userWaitMs, doc.run.tokens.output], [12_000, 4000, 16]);
});

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------
test("redaction: secrets, environment values, absolute paths, user names and e-mail addresses are gone", () => {
  const dir = work();
  const claude = exported(dir, ["--session", claudeTranscript(dir), "--redact", "acme", "--max-output", "100000"]);
  const openCode = exported(work(), ["--session", "ses_root", "--db", openCodeDb(dir), "--redact", "acme", "--max-output", "100000"]);

  for (const { text, doc, out } of [claude, openCode]) {
    for (const secret of [...Object.values(SECRETS), "hunter2", "tok_live_12345"]) assert.ok(!text.includes(secret), `secret left: ${secret.slice(0, 6)}…`);
    for (const personal of ["/home/alex", "alex", "example.com", "/Users/sam", "/tmp/", "acme", "NODE_ENV=test"]) assert.ok(!text.includes(personal), `left: ${personal}`);

    const output = only(doc, "tool").find((e) => e.kind === "shell").output.text;
    for (const line of [
      "Authorization: Bearer <secret:authorization>",
      "AWS_ACCESS_KEY_ID=<secret:aws-access-key>",
      "fetch https://<secret:url-credentials>@github.com/<redacted>/shop.git",
      "db password: <secret:assignment>",
      "npm notice run by <user> <<email>>, log in <tmp>/npm-123/log.txt, cache in /Users/<user>/Library/npm",
      "✔ order line 31 (test/order.test.ts)",
    ]) assert.ok(output.includes(`${line}\n`), line);
    // the redaction ran on the whole output before anything was cut
    assert.equal(only(doc, "tool").find((e) => e.kind === "shell").output.truncated, false);
    assert.equal(only(doc, "text")[0].text, "I'll read src/order.ts first.");
    assert.match(out, /redacted: secrets 5, environment values 1, paths \d+, user names \d+, e-mail addresses 2, your own texts 1/);
  }
  // a path in a tool's input is redacted like any other text
  assert.deepEqual(only(claude.doc, "tool")[0].input, { file_path: "src/order.ts" });
  assert.deepEqual(only(openCode.doc, "tool")[0].input, { path: "src/order.ts" });
});

test("redactor: what goes, what stays, and a second pass changes nothing", () => {
  const privateKey = ["-----BEGIN RSA PRIVATE", " KEY-----\nMIIEvQIBADANBg\n-----END RSA PRIVATE", " KEY-----"].join("");
  const r = redactor({
    directories: ["/home/kim/projects/shop", "/home/kim/projects/shop/.worktrees/st-1"],
    home: "/home/kim",
    tmp: "/var/tmp/kim-tmp",
    users: ["kim"],
    extra: ["Contoso"],
    env: { MY_API_KEY: "s3cr3t-value-123", EDITOR_KEYMAP: "standard", PATH: "/usr/bin" },
  });
  const cases = [
    // paths: the working directories become relative – the longest first – and only known roots are touched
    ["cat /home/kim/projects/shop/.worktrees/st-1/src/a.ts /home/kim/projects/shop/README.md", "cat src/a.ts README.md"],
    ["cd /home/kim/projects/shop && ls /home/kim/projects/shop/", "cd <workdir> && ls <workdir>/"],
    ["in /home/kim/projects/shop. And /home/kim/projects/shop-old/x", "in <workdir>. And ~/projects/shop-old/x"],
    ["/home/kim/.npmrc, /home/lee/.ssh/id_ed25519 and C:\\Users\\Lee\\repo", "~/.npmrc, /home/<user>/.ssh/id_ed25519 and C:\\Users\\<user>\\repo"],
    ["/var/tmp/kim-tmp/x.log /tmp/y.log /var/folders/ab/cd123/T/z", "<tmp>/x.log <tmp>/y.log <tmp>/z"],
    ["GET /api/orders/42 with #!/usr/bin/env node from /etc/hosts", "GET /api/orders/42 with #!/usr/bin/env node from /etc/hosts"],
    // user names: whole words only
    ["kim and Kim's key, github.com/kim84/shop, but kimono and akim stay; kim@corp.example.org", "<user> and <user>'s key, github.com/<user>/shop, but kimono and akim stay; <email>"],
    ["yaml@2.9.1 and @types/node are no e-mail addresses", "yaml@2.9.1 and @types/node are no e-mail addresses"],
    // environment: every assignment loses its value, the name stays; a secret value of this process goes everywhere
    ["export DATABASE_URL=\"postgres://db/shop\" DEBUG=1; x=1; a==b", "export DATABASE_URL=<redacted> DEBUG=<redacted>; x=1; a==b"],
    ["{\"command\": \"STAGE=\\\"prod eu\\\" deploy\"}", "{\"command\": \"STAGE=<redacted> deploy\"}"],
    ["JAVA_OPTS=-Dstore.pass=\"open sesame\" run; READ=[\"cat *\",\"head *\"] next", "JAVA_OPTS=<redacted> run; READ=<redacted> next"],
    ["curl -H x-key:s3cr3t-value-123 and a standard layout", "curl -H x-key:<env:MY_API_KEY> and a standard layout"],
    // secrets
    [`key ${privateKey} end`, "key <secret:private-key> end"],
    [`sk-ant-${"x1".repeat(12)} and sk-proj-${"y2".repeat(12)}`, "<secret:anthropic-key> and <secret:openai-key>"],
    [`xoxb-${"1234567890"}-abc and eyJ${"hbGciOiJI"}.eyJ${"zdWIiOiIx"}.${"SflKxwRJSM"}`, "<secret:slack-token> and <secret:jwt>"],
    ["client_secret: 'abc123def' and \"apiKey\": \"abcdefgh\"", "client_secret: <secret:assignment> and \"apiKey\": <secret:assignment>"],
    // … but code that only talks about tokens is left alone
    ["const token = nextToken(user); password: string; tokens: 12345678; Basic troubleshooting", "const token = nextToken(user); password: string; tokens: 12345678; Basic troubleshooting"],
    ["Contoso and CONTOSO ordered", "<redacted> and <redacted> ordered"],
  ];
  for (const [input, expected] of cases) {
    const once = r.text(input);
    assert.equal(once, expected);
    assert.equal(r.text(once), once, `a second pass changes: ${input}`);
    assert.deepEqual(leaks(once), [], `a redacted text reads as a leak: ${once}`);
  }
  // the run's own ids, wherever a tool printed them
  const ids = redactor({ directories: [], home: null, tmp: null, users: [], extra: [], env: {}, ids: ["ses_0123456789ab", "main", "a0b1c2d3e4f5"] });
  assert.equal(ids.text("key opencode|ses_0123456789ab|main, agent-a0b1c2d3e4f5.jsonl"), "key opencode|<session>|main, agent-<session>.jsonl");
  // keys are text too; numbers and the structure stay
  assert.deepEqual(r.deep({ "/home/kim/projects/shop/a.ts": ["kim", 3, { ok: true, by: null }] }), { "a.ts": ["<user>", 3, { ok: true, by: null }] });
  // a generic account name names nobody – replacing it would only damage the text
  assert.equal(redactor({ directories: ["/home/node/app"], home: "/home/node", tmp: null, users: ["node"], extra: [], env: {} }).text("node /home/node/app/x.js"), "node x.js");
});

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------
test("a known secret pattern left after the redaction aborts the export – nothing is written, the secret is not repeated", () => {
  const dir = work();
  const { doc } = exported(dir, ["--session", claudeTranscript(dir)]);
  const target = join(dir, "published", "run.json");

  // the document as the exporter made it passes the gate and is written
  writeRun(target, structuredClone(doc));
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), doc);

  // a secret that got past the redaction: found wherever it sits, reported by pattern and place
  const secret = SECRETS["github-token"];
  const planted = [
    [(d) => { d.events[4].output.text += `\ntoken ${secret}`; }, /github-token in events\[4\]\.output\.text/],
    [(d) => { d.events[3].input[secret] = "x"; }, /github-token in events\[3\]\.input \(a key\)/],
    [(d) => { d.events[0].text = `Authorization: Bearer ${SECRETS.bearer}`; }, /authorization in events\[0\]\.text/],
    [(d) => { d.streams[1].agentType = SECRETS["aws-key"]; }, /aws-access-key in streams\[1\]\.agentType/],
  ];
  for (const [plant, where] of planted) {
    const leaking = structuredClone(doc);
    plant(leaking);
    const fresh = join(dir, "published", `leak-${planted.findIndex((p) => p[1] === where)}.json`);
    assert.throws(
      () => writeRun(fresh, leaking),
      (e) => {
        assert.ok(e instanceof RunExportError);
        assert.match(e.message, /^Export aborted: 1 known secret pattern\(s\) left after the redaction – nothing was written\./);
        assert.match(e.message, where);
        for (const value of Object.values(SECRETS)) assert.ok(!e.message.includes(value), "the message repeats the secret");
        return true;
      },
    );
    assert.equal(existsSync(fresh), false, "a leaking document was written");
  }

  // a secret value of the exporting environment counts as well
  const fromEnv = structuredClone(doc);
  fromEnv.events[2].text = "deploy with tr0ub4dor-and-3";
  check(fromEnv);
  assert.throws(() => check(fromEnv, { DEPLOY_PASSWORD: "tr0ub4dor-and-3" }), /environment variable DEPLOY_PASSWORD in events\[2\]\.text/);

  // … and a document that does not fit the schema is not written either
  const broken = structuredClone(doc);
  delete broken.events[4].status;
  broken.events[5].type = "video-cut";
  assert.throws(() => writeRun(join(dir, "published", "broken.json"), broken), (e) => e instanceof RunExportError && /events\/4: required field 'status' is missing/.test(e.message) && /events\/5: matches none of the 10 alternatives/.test(e.message));
  assert.equal(existsSync(join(dir, "published", "broken.json")), false);
});

test("no pre-approved permission rule covers the exporter – an agent is asked before it reads a session", () => {
  const command = "node .claude/skills/metrics/export/export-run.ts --session x --out /anywhere/run.json";
  const matches = (pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(command);
  const claude = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8")).permissions.allow;
  const bash = claude.map((rule) => /^Bash\((.+)\)$/.exec(rule)?.[1]).filter(Boolean);
  assert.ok(bash.includes("node .claude/skills/metrics/scripts/*"), "the metric scripts are pre-approved");
  assert.deepEqual(bash.filter(matches), []);
  const openCode = [...readFileSync(join(repo, ".opencode", "opencode.jsonc"), "utf8").matchAll(/"resource":\s*"([^"]+)",\s*"effect":\s*"allow"/g)].map((m) => m[1]);
  assert.ok(openCode.includes("node .claude/skills/metrics/scripts/*"));
  assert.deepEqual(openCode.filter(matches), []);
  assert.ok(existsSync(join(repo, ".claude", "skills", "metrics", "export", "export-run.ts")));
});

// ---------------------------------------------------------------------------
// Finding the session
// ---------------------------------------------------------------------------
test("the session is found by id; a missing one, a legacy one and a wrong call say why", () => {
  const dir = work();
  // Claude Code keeps its transcripts below <config>/projects/<project>/ – the id is enough
  claudeTranscript(dir, join("claude-home", "projects", "-home-alex-work-shop"));
  const env = { CLAUDE_CONFIG_DIR: join(dir, "claude-home") };
  const byId = exported(dir, ["--session", "sess-export"], { env });
  assert.equal(byId.doc.run.harness, "claude-code");
  assert.equal(byId.doc.events.length, 18);
  // a relative --out belongs to the directory the command was called in – here a subdirectory of the installation
  const sub = join(repo, "docs");
  const relative = exportRun(dir, ["--session", "sess-export", "--out", "run-export-test.json"], { cwd: sub, env });
  assert.equal(relative.code, 0, relative.out);
  assert.ok(existsSync(join(sub, "run-export-test.json")));

  const db = openCodeDb(dir);
  const missing = exportRun(dir, ["--session", "nope", "--out", join(dir, "x.json")], { env: { ...env, KATASTER_OPENCODE_DB: db } });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /Session 'nope' not found\.\n {2}- Claude Code: no transcript nope\.jsonl below .*\n {2}- OpenCode: OpenCode session nope not found in /);
  const legacy = exportRun(dir, ["--session", "ses_old", "--harness", "opencode", "--db", db, "--out", join(dir, "x.json")]);
  assert.equal(legacy.code, 1);
  assert.match(legacy.out, /ses_old is kept in the legacy storage of OpenCode 1\.x/);
  assert.equal(existsSync(join(dir, "x.json")), false);

  for (const [args, message] of [
    [["--session", "sess-export"], /--out is missing\./],
    [["--out", "x.json"], /--session is missing\./],
    [["--session", "sess-export", "--out", "x.json", "--harness", "cursor"], /--harness must be claude-code or opencode/],
    [["--session", "sess-export", "--out", "x.json", "--max-output", "0"], /--max-output needs a positive number/],
    [["--session", "sess-export", "--out", "x.json", "--render"], /Unknown argument: --render/],
  ]) {
    const r = exportRun(dir, args, { env });
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, message);
    assert.match(r.out, /Usage:/);
  }
  assert.match(exportRun(dir, ["--help"]).out, /--redact <text>/);

  // the command runs the installed exporter – outside an installation it says what is missing
  const outside = exportRun(dir, ["--session", "sess-export", "--out", "x.json"], { cwd: dir, env });
  assert.equal(outside.code, 1);
  assert.match(outside.out, /No Kataster installation with the run export found here/);
});

// ---------------------------------------------------------------------------
// Commits, long commands, session ids, private harness files (version 2)
// ---------------------------------------------------------------------------
const UID = "3f0c2a1b-9d4e-4f6a-8b7c-0123456789ab";
const ADD_AND_COMMIT = 'git add -A && git commit -m "Add discount"';

test("commit: with --repo and the hash git printed, the event carries the real diff", () => {
  const dir = work();
  const { repo: gitDir, branch } = discountRepo(dir);
  const transcript = callTranscript(dir, [{ input: { command: ADD_AND_COMMIT }, output: `[feature ${branch}] Add discount\n 4 files changed, 3 insertions(+), 1 deletion(-)\n` }]);
  const { doc, text, out } = exported(dir, ["--session", transcript, "--repo", gitDir]);
  assertWellFormed(doc);
  assert.deepEqual(types(doc), ["prompt", "tool", "commit", "text"]);
  const [tool] = only(doc, "tool");
  const [commit] = only(doc, "commit");
  assert.equal(commit.step, tool.step);
  assert.ok(tool.tokens && !commit.tokens && !commit.model);
  assert.equal(commit.at, "2026-11-20T10:00:20.000Z");
  assert.equal(commit.durationMs, 0);
  assert.equal(commit.match, "hash");
  assert.equal(commit.hash, branch);
  assert.equal(commit.subject, "Add discount");
  assert.equal(commit.message, "Add discount\n\nTen percent on the order total.");
  assert.deepEqual(commit.stats, { files: 4, additions: 3, deletions: 1 });
  assert.deepEqual(commit.files.map((f) => [f.status, f.path, f.additions, f.deletions]), [
    ["deleted", "gone.txt", 0, 1],
    ["added", "img.bin", 0, 0],
    ["renamed", "new name.txt", 1, 0],
    ["added", "src/order.ts", 2, 0],
  ]);
  assert.deepEqual(commit.files.map((f) => f.previousPath), [undefined, undefined, "old name.txt", undefined]);
  const bin = commit.files[1];
  assert.equal(bin.binary, true);
  assert.equal(bin.diff, "");
  const source = commit.files[3];
  assert.ok(source.diff.startsWith("--- /dev/null\n+++ b/src/order.ts\n@@ -0,0 +1,2 @@"), source.diff);
  assert.ok(!text.includes(SECRETS["github-token"]) && !text.includes("alex@example.com"));
  assert.ok(source.diff.includes("<secret:github-token>") && source.diff.includes("<email>"));
  assert.match(out, /commits: 1 · 1 with diff, 0 not found in the repository/);

  const short = exported(dir, ["--session", transcript, "--repo", gitDir, "--max-diff", "2"]).doc;
  for (const file of only(short, "commit")[0].files) {
    const lines = file.diff === "" ? 0 : file.diff.split("\n").length;
    assert.equal(file.truncated, file.diff !== "" && lines >= 2 && file.additions + file.deletions + 3 > 2);
    assert.ok(lines <= 2);
  }
  assert.deepEqual(only(short, "commit")[0].files.map((f) => [f.additions, f.deletions]), commit.files.map((f) => [f.additions, f.deletions]));
});

test("commit -q: no hash in the output – matched by subject and time, the branch commit before its squash", () => {
  const dir = work();
  const { repo: gitDir, branch } = discountRepo(dir);
  const transcript = callTranscript(dir, [{ input: { command: 'git commit -q -m "Add discount"' }, output: "" }]);
  const { doc } = exported(dir, ["--session", transcript, "--repo", gitDir]);
  assertWellFormed(doc);
  const [commit] = only(doc, "commit");
  assert.equal(commit.match, "subject");
  assert.equal(commit.hash, branch);
  assert.equal(commit.files.length, 4);
});

test("commit: without --repo, and with a repository that does not hold it", () => {
  const dir = work();
  const transcript = callTranscript(dir, [{ input: { command: ADD_AND_COMMIT }, output: "[feature 1a2b3c4] Add discount\n 4 files changed, 3 insertions(+), 1 deletion(-)\n" }]);
  const plain = exported(dir, ["--session", transcript]);
  assertWellFormed(plain.doc);
  const [commit] = only(plain.doc, "commit");
  assert.equal(commit.match, "no-repo");
  assert.equal(commit.hash, "1a2b3c4");
  assert.deepEqual(commit.stats, { files: 4, additions: 3, deletions: 1 });
  assert.equal(commit.message, "Add discount");
  assert.equal(commit.files, undefined);
  assert.match(plain.out, /no --repo/);

  const empty = join(dir, "empty");
  mkdirSync(empty);
  git(empty, ["init", "-q", "-b", "main", "."]);
  const quiet = callTranscript(dir, [{ input: { command: 'git commit -q -m "Add discount"' }, output: "" }], "sess-quiet");
  const missing = exported(dir, ["--session", quiet, "--repo", empty]);
  assert.equal(only(missing.doc, "commit")[0].match, "not-found");
  assert.equal(only(missing.doc, "commit")[0].files, undefined);

  const notGit = join(dir, "not-git");
  mkdirSync(notGit);
  const bad = exportRun(dir, ["--session", transcript, "--repo", notGit, "--out", join(dir, "x.json")]);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /--repo is not a git repository/);
});

test("a shell call that only talks about a commit, or fails, is no commit", () => {
  const dir = work();
  const transcript = callTranscript(dir, [
    { input: { command: 'echo "git commit -m nope"' }, output: "git commit -m nope\n" },
    { input: { command: 'git commit -m "A"' }, output: "error: pre-commit hook failed", error: true },
    { input: { command: 'git commit -m "A"' }, output: "On branch main\nnothing to commit, working tree clean\n" },
    { input: { command: "git commit --dry-run -m x" }, output: "On branch main\n" },
  ]);
  const { doc } = exported(dir, ["--session", transcript]);
  assertWellFormed(doc);
  assert.equal(only(doc, "commit").length, 0);
  assert.equal(only(doc, "tool").length, 4);
});

test("commitCalls and commitsOf: what a command line and its output say about a commit", () => {
  const heredoc = (extra = "") => `git commit -m "$(cat <<'EOF'\nAdd run export commits\n\nBody with \`code\` and $(x).\nEOF\n)"${extra}`;
  assert.deepEqual(commitCalls('git commit -m "Fix the thing"'), [{ subject: "Fix the thing", message: "Fix the thing" }]);
  assert.equal(commitCalls("git add -A && git commit -q -m 'Add discount' -m \"Body line one\"")[0].message, "Add discount\n\nBody line one");
  assert.equal(commitCalls('cd /x && git -C /repo -c user.name=x commit -am "Subject here"')[0].subject, "Subject here");
  assert.deepEqual(commitCalls(heredoc()), [{ subject: "Add run export commits", message: "Add run export commits\n\nBody with `code` and $(x)." }]);
  assert.equal(commitCalls(`git commit -m "$(cat <<'EOF'\nDon't break (part 1\n\nmore\nEOF\n)" && git push`)[0].subject, "Don't break (part 1");
  assert.equal(commitCalls(`bash -c 'git commit -qm "From bash -c"'`)[0].subject, "From bash -c");
  assert.equal(commitCalls('git commit --message="Equals form" --quiet; git commit -m second').length, 2);
  for (const unknown of ["git commit --amend --no-edit -q", "git commit -F msg.txt", 'git commit -m "$MSG"']) assert.deepEqual(commitCalls(unknown), [{}], unknown);
  for (const none of ['echo "git commit -m nope"', "cat <<'EOF'\ngit commit -m x\nEOF", "git commit --dry-run -m x", "git commit-tree abc", "git log --oneline | head"]) assert.deepEqual(commitCalls(none), [], none);

  assert.deepEqual(commitsOf('git commit -m "A" && git commit -q -m "B"', "[main 1234567] A\n 1 file changed, 1 insertion(+)\n"), [
    { subject: "A", message: "A", hash: "1234567", stats: { files: 1, additions: 1, deletions: 0 } },
    { subject: "B", message: "B" },
  ]);
  assert.deepEqual(commitsOf('git commit -m "A"', "On branch main\nnothing to commit, working tree clean\n"), []);
  assert.deepEqual(commitsOf("git commit --amend --no-edit", "[main 89abcde] Amended subject\n Date: x\n 2 files changed, 3 insertions(+), 1 deletion(-)\n"), [
    { subject: "Amended subject", hash: "89abcde", stats: { files: 2, additions: 3, deletions: 1 } },
  ]);
});

test("repoLookup: the commit of the call, else the earliest, and none twice", () => {
  const dir = work();
  const { repo: gitDir, branch, squash } = discountRepo(dir);
  const at = (hms) => Date.parse(`2026-11-20T${hms}Z`);
  const window = [at("10:00:00"), at("10:05:00")];
  const call = [at("10:00:10"), at("10:00:20")];
  const lookup = repoLookup(gitDir);
  const first = lookup({ subject: "Add discount", call, window });
  assert.deepEqual([first.by, first.hash], ["subject", branch]);
  assert.equal(lookup({ subject: "Add discount", call, window }).hash, squash);
  assert.equal(lookup({ subject: "Add discount", call, window }), null);
  // no candidate within the call: the earliest one
  assert.equal(repoLookup(gitDir)({ subject: "Add discount", call: [0, 1], window }).hash, branch);
  const again = repoLookup(gitDir);
  assert.equal(again({ hash: "deadbee", subject: "Nope", call, window }), null);
  assert.equal(again({ hash: branch, subject: "anything", call, window }).by, "hash");
  const root = again({ subject: "Initial", call, window: [at("08:59:00"), at("10:05:00")] });
  assert.deepEqual(root.files.map((f) => f.status), ["added", "added"]);
  const plain = join(dir, "plain");
  mkdirSync(plain);
  assert.equal(repoLookup(plain), null);
});

test("a long command is cut – a heredoc body first, the first line stays", () => {
  const dir = work();
  const body = Array.from({ length: 60 }, (_v, i) => `print("line ${i}")`).join("\n");
  const long = `cat > src/a.py <<'PY'\n${body}\nPY\npython3 src/a.py && echo done`;
  const transcript = callTranscript(dir, [{ input: { command: long } }, { input: { command: "npm test" } }]);
  const { doc } = exported(dir, ["--session", transcript, "--max-command", "300"]);
  assertWellFormed(doc);
  const [a, b] = only(doc, "tool");
  assert.equal(a.commandTruncated, true);
  assert.equal(a.commandChars, long.length);
  assert.ok(a.command.startsWith("cat > src/a.py <<'PY'\n"));
  assert.ok(a.command.includes("\n…\n"));
  assert.ok(a.command.endsWith("\nPY\npython3 src/a.py && echo done"));
  assert.equal(b.commandTruncated, undefined);
  assert.equal(b.commandChars, undefined);
  const nine = callTranscript(dir, [{ input: { command: `echo ${"x".repeat(895)}` } }], "sess-nine");
  assert.equal(only(exported(dir, ["--session", nine]).doc, "tool")[0].commandTruncated, undefined);
  const zero = exportRun(dir, ["--session", transcript, "--max-command", "0", "--out", join(dir, "x.json")]);
  assert.equal(zero.code, 2);

  // clipCommand directly
  const script = clipCommand(long, 300);
  assert.equal(script.truncated, true);
  const lines = script.text.split("\n");
  assert.equal(lines[0], "cat > src/a.py <<'PY'");
  assert.equal(lines.filter((l) => l === "…").length, 1);
  assert.deepEqual(lines.slice(-2), ["PY", "python3 src/a.py && echo done"]);
  const inline = clipCommand(`python3 -c "\n${body}\n" && echo ok`, 200);
  assert.equal(inline.text.split("\n")[0], 'python3 -c "');
  assert.ok(inline.text.endsWith('\n" && echo ok'));
  const oneLine = clipCommand(`echo ${"y".repeat(533)}`, 120);
  assert.ok(oneLine.truncated && oneLine.text.includes(" … ") && !oneLine.text.includes("\n") && oneLine.chars === 538);
  const wide = clipCommand(`${"z".repeat(500)}\nsecond`, 100);
  assert.ok(wide.text.endsWith("\n…") && wide.text.split("\n")[0].length <= 105);
  assert.deepEqual(clipCommand("npm test", 100), { text: "npm test", truncated: false, chars: 8 });
});

test("a foreign session id in a file's content is redacted", () => {
  const dir = work();
  const transcript = callTranscript(dir, [{ tool: "Read", input: { file_path: "/home/alex/work/shop/docs/notes.md" }, output: `---\noriginSessionId: ${UID}\n---\norder 9b2d6c1e-1111-4222-8333-444455556666` }]);
  const { doc, out } = exported(dir, ["--session", transcript]);
  assertWellFormed(doc);
  const text = only(doc, "tool")[0].output.text;
  assert.ok(text.includes("originSessionId: <session>") && !text.includes(UID));
  assert.ok(text.includes("9b2d6c1e-1111-4222-8333-444455556666"));
  assert.match(out, /session ids \d+/);

  const r = redactor({ directories: [], home: null, tmp: null, users: [], extra: [], env: {}, sessions: ["11111111-2222-4333-8444-555555555555"] });
  const cases = [
    [`originSessionId: ${UID}`, "originSessionId: <session>"],
    [`{"originSessionId":"${UID}","other":"${UID}"}`, `{"originSessionId":"<session>","other":"${UID}"}`],
    [`{\\"sessionId\\": \\"${UID}\\"}`, '{\\"sessionId\\": \\"<session>\\"}'],
    [`claude --resume ${UID} and --session-id=${UID} and --session ${UID}`, "claude --resume <session> and --session-id=<session> and --session <session>"],
    [`SESSION_ID=${UID} run`, "SESSION_ID=<session> run"],
    [`~/.claude/projects/-home-x/${UID}.jsonl and ${UID}/subagents/agent-a.jsonl`, "~/.claude/projects/-home-x/<session>.jsonl and <session>/subagents/agent-a.jsonl"],
    ["opencode run -s ses_6f8a1b2c3d4e5f6a7b8c9d0e and ses_root stays", "opencode run -s <session> and ses_root stays"],
    [`order id ${UID} in a test fixture stays`, `order id ${UID} in a test fixture stays`],
    ["sessions: 12, session timeout: 30, resume later", "sessions: 12, session timeout: 30, resume later"],
    ["known 11111111-2222-4333-8444-555555555555 goes", "known <session> goes"],
  ];
  for (const [input, expected] of cases) {
    const once = r.text(input);
    assert.equal(once, expected);
    assert.equal(r.text(once), once, `a second pass changes: ${input}`);
    assert.deepEqual(leaks(once), [], `a redacted text reads as a leak: ${once}`);
  }
  // the gate: a session id that got through is reported
  const leaking = structuredClone(doc);
  leaking.events[0].text = `resume --session ${UID}`;
  assert.throws(() => check(leaking), /session-key in events\[0\]\.text/);
});

test("calls on the harness's private files keep their place, not their content", () => {
  const dir = work();
  const memory = "/home/alex/.claude/projects/-home-alex-work-shop/memory/MEMORY.md";
  const transcript = callTranscript(dir, [
    { tool: "Read", input: { file_path: memory }, output: "- prefers tabs" },
    { tool: "Edit", input: { file_path: memory }, output: "ok", result: { filePath: memory, structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }] } },
    { input: { command: "cat ~/.claude/CLAUDE.md" }, output: "private rules" },
    { tool: "Read", input: { file_path: "/home/alex/work/shop/.claude/settings.json" }, output: "{}" },
  ]);
  const { doc, text, out } = exported(dir, ["--session", transcript]);
  assertWellFormed(doc);
  const [read, change, shell, project] = doc.events.filter((e) => e.type !== "prompt" && e.type !== "text");
  assert.equal(read.type, "tool");
  assert.deepEqual(read.input, { file_path: "<harness-file>" });
  assert.equal(read.output, undefined);
  assert.equal(read.withheld, "harness-file");
  assert.equal(change.type, "file-change");
  assert.equal(change.path, "<harness-file>");
  assert.equal(change.diff, undefined);
  assert.equal(shell.command, "<harness-file>");
  assert.ok(shell.output === undefined && shell.input === undefined);
  assert.equal(project.output.text, "{}");
  assert.ok(!text.includes("prefers tabs") && !text.includes("private rules") && !text.includes("MEMORY.md"));
  assert.match(out, /withheld: 3 event\(s\)/);

  const all = exported(dir, ["--session", transcript, "--include-harness-files"]);
  assertWellFormed(all.doc);
  assert.ok(all.text.includes("prefers tabs") && all.text.includes("private rules"));
  assert.ok(only(all.doc, "file-change")[0].diff.includes("+b"));
  assert.ok(!all.text.includes('"withheld"'));
  assert.ok(!all.out.includes("withheld:"));
  const path = only(all.doc, "tool")[0].input.file_path;
  assert.ok(path.endsWith("memory/MEMORY.md") && !path.includes("alex"), path);

  const h = harnessFiles(["/data/claude-config"]);
  const table = [
    ["/home/alex/.claude/projects/-home-alex-work-shop/memory/MEMORY.md", true, true],
    ["cat ~/.claude/CLAUDE.md", false, true],
    ["~/.claude.json", true, true],
    ["C:\\Users\\Lee\\.claude\\projects\\x.jsonl", true, true],
    ["sqlite3 $HOME/.local/share/opencode/opencode.db .tables", false, true],
    ["/data/claude-config/projects/a/b.jsonl", true, true],
    ["/home/alex/work/shop/.claude/settings.json", false, false],
    ["node .claude/skills/metrics/scripts/story-metrics.ts mark", false, false],
    ["/home/alex/.claude-backup/x", false, false],
  ];
  for (const [input, is, mentions] of table) {
    assert.equal(h.is(input), is, `is: ${input}`);
    assert.equal(h.mentions(input), mentions, `mentions: ${input}`);
  }
});

test("the usage names the options of the second version", () => {
  const help = exportRun(work(), ["--help"]).out;
  for (const option of ["--repo", "--max-command", "--include-harness-files"]) assert.ok(help.includes(option), option);
});
