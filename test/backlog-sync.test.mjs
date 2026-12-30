import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "../.claude/lib/discovery.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "..", "bin", "kataster.mjs");
const toolNodeModules = resolve(here, "..", ".claude", "node_modules");

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-sync-"));
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  return dir;
}

function run(command, args, cwd, env = {}) {
  const r = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function runNode(cwd, script, env = {}) {
  return run(process.execPath, [join(".claude", "skills", "backlog", "scripts", script)], cwd, env);
}

const read = (dir, path) => readFileSync(join(dir, path), "utf8");

const STORY_FILE = "docs/stories/ST-001-place-an-order.md";

/** Edits the fake tracker's state, as someone working in the tracker would. */
function editTracker(dir, edit) {
  const stateFile = join(dir, "gh-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  edit(state.issues[0]);
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

/** What Prettier with singleQuote does, plus block lists, a comment and trailing whitespace. */
const reformat = (text) =>
  text
    .replace('key: "1"', "key: '1'")
    .replace("labels: [mvp]", "labels:\n  - mvp")
    .replace("priority: must", "# agreed with the shop owner\npriority: must")
    .replace("so that I get the goods.", "so that I get the goods.   ");

/** A small `gh` stand-in: issues, labels and the five commands the sync uses. */
function fakeGh(dir) {
  const bin = join(dir, "fake-bin");
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "gh");
  writeFileSync(file, `#!${process.execPath}
const fs = require("node:fs");
const stateFile = process.env.FAKE_GH_STATE;
const load = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return { next: 1, labels: [], issues: [] }; } };
const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const args = process.argv.slice(2);
const s = load();
const take = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const takes = (name) => { const out = []; args.forEach((a, i) => { if (a === name) out.push(args[i + 1]); }); return out; };
const out = (v) => { fs.writeFileSync(1, JSON.stringify(v)); process.exit(0); };
const cmd = args[0] + " " + args[1];
if (cmd === "label list") out(s.labels.map((name) => ({ name })));
if (cmd === "label create") { const name = args[2]; if (!s.labels.includes(name)) s.labels.push(name); save(s); process.exit(0); }
if (cmd === "issue list") out(s.issues.slice(0, Number(take("--limit") ?? 30)));
if (cmd === "issue view") { const i = s.issues.find((x) => x.number === Number(args[2])); if (!i) process.exit(1); out(i); }
if (cmd === "issue create") {
  const n = s.next++;
  const issue = { number: n, title: take("--title"), body: fs.readFileSync(0, "utf8"), state: "OPEN",
    labels: takes("--label").map((name) => ({ name })), url: "https://github.com/acme/demo/issues/" + n };
  s.issues.push(issue); save(s); process.stdout.write(issue.url + "\\n"); process.exit(0);
}
if (cmd === "issue edit") {
  const i = s.issues.find((x) => x.number === Number(args[2])); if (!i) process.exit(1);
  if (args.includes("--title")) i.title = take("--title");
  if (args.includes("--body-file")) i.body = fs.readFileSync(0, "utf8");
  for (const l of takes("--add-label")) if (!i.labels.some((x) => x.name === l)) i.labels.push({ name: l });
  for (const l of takes("--remove-label")) i.labels = i.labels.filter((x) => x.name !== l);
  save(s); process.exit(0);
}
if (cmd === "issue close") { const i = s.issues.find((x) => x.number === Number(args[2])); if (i) i.state = "CLOSED"; save(s); process.exit(0); }
if (cmd === "issue reopen") { const i = s.issues.find((x) => x.number === Number(args[2])); if (i) i.state = "OPEN"; save(s); process.exit(0); }
console.error("fake gh: unsupported " + args.join(" ")); process.exit(1);
`, "utf8");
  chmodSync(file, 0o755);
  return bin;
}

const story = `---
id: ST-001
title: Place an order
type: story
context: BC-Order
priority: must
size: M
risk: low
events: [EVT-OrderPlaced]
depends_on: []
labels: [mvp]
status: draft
---

## Story
As a customer, I want to place an order, so that I get the goods.

## Acceptance Criteria

Scenario: Order is placed
  Given a valid cart
  When the order is placed
  Then it is recorded

Scenario: Empty cart
  Given an empty cart
  When the order is placed
  Then it is rejected
`;

const events = `version: 1
domain: demo
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Taking orders.
events:
  - id: EVT-OrderPlaced
    name: Order placed
    context: BC-Order
`;

function backlogRepo(files, options) {
  const dir = repo({ "package.json": "{}", "docs/domain/events.yaml": events, ...files });
  const init = run(process.execPath, [cli, "init", dir, "--yes", "--no-install", ...options], process.cwd());
  assert.equal(init.code, 0, init.out);
  symlinkSync(toolNodeModules, join(dir, ".claude", "node_modules"), "dir");
  return dir;
}

function githubRepo() {
  const dir = backlogRepo({ [STORY_FILE]: story }, ["--backlog", "github", "--github-repo", "acme/demo"]);
  const env = { PATH: `${fakeGh(dir)}:${process.env.PATH}`, FAKE_GH_STATE: join(dir, "gh-state.json") };
  return { dir, env };
}

test("GitHub sync creates, updates and pulls a story", () => {
  const { dir, env } = githubRepo();

  const push = runNode(dir, "backlog-push.ts", env);
  assert.equal(push.code, 0, push.out);
  assert.match(push.out, /created\s+ST-001 → #1/);
  assert.match(read(dir, "docs/stories/ST-001-place-an-order.md"), /external:\n  provider: github\n  key: "1"/);

  const status = runNode(dir, "backlog-status.ts", env);
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /synced\s+ST-001 ↔ #1/);

  // Remote changed: the pull brings the tracker's title and status label into the mirror.
  const stateFile = join(dir, "gh-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  state.issues[0].title = "ST-001: Place an order (remote)";
  state.issues[0].labels = state.issues[0].labels.filter((label) => !label.name.startsWith("kataster-status-"));
  state.issues[0].labels.push({ name: "kataster-status-ready" });
  writeFileSync(stateFile, JSON.stringify(state, null, 2));

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /updated\s+ST-001 ← #1/);
  const mirrored = read(dir, "docs/stories/ST-001-place-an-order.md");
  assert.match(mirrored, /title: Place an order \(remote\)/);
  assert.match(mirrored, /status: ready/);
});

/** Adds issues that belong to no story, as a repository with a long history has them. */
function addIssues(dir, count, body) {
  const stateFile = join(dir, "gh-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  for (let i = 0; i < count; i++) {
    const number = state.next++;
    state.issues.unshift({ number, title: `Issue ${number}`, body, state: "CLOSED", labels: [], url: `https://github.com/acme/demo/issues/${number}` });
  }
  writeFileSync(stateFile, JSON.stringify(state));
}

test("status and pull read an issue list of more than 1 MB and more than 1000 issues", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  addIssues(dir, 1200, "x".repeat(2000));

  const status = runNode(dir, "backlog-status.ts", env);
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /synced\s+ST-001 ↔ #1/);
  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.doesNotMatch(pull.out, /orphan/);
});

test("an issue list that is cut off is an error, not a list of orphans", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  addIssues(dir, 10_000, "");

  for (const script of ["backlog-status.ts", "backlog-pull.ts"]) {
    const r = runNode(dir, script, env);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /more than 10000 issues/);
    assert.doesNotMatch(r.out, /orphan/);
  }
});

test("push removes a label that was removed locally", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);

  const file = join(dir, "docs/stories/ST-001-place-an-order.md");
  writeFileSync(file, read(dir, "docs/stories/ST-001-place-an-order.md").replace("labels: [mvp]", "labels: [other]"), "utf8");
  const push = runNode(dir, "backlog-push.ts", env);
  assert.equal(push.code, 0, push.out);
  const state = JSON.parse(readFileSync(join(dir, "gh-state.json"), "utf8"));
  const labels = state.issues[0].labels.map((label) => label.name);
  assert.ok(labels.includes("other"), `missing 'other' in ${labels.join(", ")}`);
  assert.ok(!labels.includes("mvp"), `stale 'mvp' in ${labels.join(", ")}`);
});

test("a fresh clone rebuilds the sync state without a conflict", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  rmSync(join(dir, ".claude", "state", "backlog-sync.json"));
  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /state rebuilt/);
  assert.ok(!existsSync(join(dir, ".kataster", "backup", "backlog")), "unexpected backup");
});

test("a conflict backs up the local story and lets the tracker win", () => {  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);

  const stateFile = join(dir, "gh-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  state.issues[0].title = "ST-001: Remote title";
  writeFileSync(stateFile, JSON.stringify(state, null, 2));

  const localFile = join(dir, "docs/stories/ST-001-place-an-order.md");
  writeFileSync(localFile, read(dir, "docs/stories/ST-001-place-an-order.md").replace("title: Place an order", "title: Local title"), "utf8");

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /conflict\s+ST-001/);
  assert.match(read(dir, "docs/stories/ST-001-place-an-order.md"), /title: Remote title/);
  assert.ok(existsSync(join(dir, ".kataster", "backup", "backlog")), "backup directory missing");
});

test("push → pull is a no-op for a domain story", () => {
  const { dir, env } = githubRepo();
  const file = join(dir, "docs/stories/ST-001-place-an-order.md");
  writeFileSync(file, read(dir, "docs/stories/ST-001-place-an-order.md")
    .replace("type: story", "type: domain\naggregate: AGG-Order\ncommand: CMD-PlaceOrder\nui: true"), "utf8");
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const pushed = parseFrontmatter(file);
  const pushedText = readFileSync(file, "utf8");

  // Change only the tracker title so the pull has to rewrite the mirror.
  const stateFile = join(dir, "gh-state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  state.issues[0].title = "ST-001: Place an order now";
  writeFileSync(stateFile, JSON.stringify(state, null, 2));

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.equal(readFileSync(file, "utf8"), pushedText.replace("title: Place an order\n", "title: Place an order now\n"));
  const pulled = parseFrontmatter(file);
  assert.deepEqual(Object.keys(pulled.meta), Object.keys(pushed.meta));
  assert.deepEqual(pulled.meta, { ...pushed.meta, title: "Place an order now" });
  assert.equal(pulled.body, pushed.body);
});

test("a formatter rewriting the frontmatter is not a local change", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const file = join(dir, "docs/stories/ST-001-place-an-order.md");
  // What Prettier with singleQuote does, plus block lists and trailing whitespace.
  const formatted = read(dir, "docs/stories/ST-001-place-an-order.md")
    .replace('key: "1"', "key: '1'")
    .replace("labels: [mvp]", "labels:\n  - mvp")
    .replace("so that I get the goods.", "so that I get the goods.   ");
  writeFileSync(file, formatted, "utf8");

  const status = runNode(dir, "backlog-status.ts", env);
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /synced\s+ST-001 ↔ #1/);

  writeFileSync(file, formatted.replace("priority: must", "priority: could"), "utf8");
  assert.match(runNode(dir, "backlog-status.ts", env).out, /local\s+ST-001/);
});

test("a sync state with a byte hash from before 0.6.1 still matches", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const stateFile = join(dir, ".claude", "state", "backlog-sync.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  const bytes = read(dir, "docs/stories/ST-001-place-an-order.md");
  state.stories["ST-001"].localHash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
  assert.match(runNode(dir, "backlog-status.ts", env).out, /synced\s+ST-001 ↔ #1/);
});

test("backlog scripts print usage for --help and reject unknown arguments without running", () => {
  const { dir, env } = githubRepo();
  for (const script of ["backlog-push.ts", "backlog-pull.ts", "backlog-status.ts", "jira-plan.ts", "jira-record.ts", "jira-import.ts"]) {
    const help = run(process.execPath, [join(".claude", "skills", "backlog", "scripts", script), "--help"], dir, env);
    assert.equal(help.code, 0, `${script}: ${help.out}`);
    assert.match(help.out, new RegExp(`^Usage: node \\.claude/skills/backlog/scripts/${script.replace(".", "\\.")}`));
  }
  const typo = run(process.execPath, [join(".claude", "skills", "backlog", "scripts", "backlog-push.ts"), "--dryrun"], dir, env);
  assert.equal(typo.code, 2, typo.out);
  assert.match(typo.out, /Unknown argument: --dryrun/);
  assert.ok(!existsSync(join(dir, "gh-state.json")), "no tracker call was made");
  assert.doesNotMatch(read(dir, "docs/stories/ST-001-place-an-order.md"), /external:/);
});

test("a pull with nothing to pull leaves the story file byte for byte", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const before = read(dir, STORY_FILE);

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /unchanged 1 story$/m);
  assert.doesNotMatch(pull.out, /updated/);
  assert.equal(read(dir, STORY_FILE), before);
});

test("a pull changes only the key that changed", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const formatted = reformat(read(dir, STORY_FILE));
  writeFileSync(join(dir, STORY_FILE), formatted, "utf8");
  editTracker(dir, (issue) => (issue.title = "ST-001: Place an order now"));

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /updated\s+ST-001 ← #1/);
  assert.equal(read(dir, STORY_FILE), formatted.replace("title: Place an order\n", "title: Place an order now\n"));
});

test("a pull keeps the CRLF line endings of a story it changes", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const crlf = read(dir, STORY_FILE).replaceAll("\n", "\r\n");
  writeFileSync(join(dir, STORY_FILE), crlf, "utf8");
  editTracker(dir, (issue) => (issue.title = "ST-001: Place an order now"));

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.equal(read(dir, STORY_FILE), crlf.replace("title: Place an order\r\n", "title: Place an order now\r\n"));
});

test("labels in another order are not a change", () => {
  const { dir, env } = githubRepo();
  writeFileSync(join(dir, STORY_FILE), story.replace("labels: [mvp]", "labels: [mvp, checkout]"), "utf8");
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  editTracker(dir, (issue) => {
    issue.labels.reverse();
    issue.title = "ST-001: Place an order now";
  });

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /updated\s+ST-001/);
  assert.match(read(dir, STORY_FILE), /^labels: \[mvp, checkout\]$/m);
});

test("an imported issue is written in the hand-written style", () => {
  const { dir, env } = githubRepo();
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  rmSync(join(dir, STORY_FILE));
  rmSync(join(dir, ".claude", "state", "backlog-sync.json"));

  const pull = runNode(dir, "backlog-pull.ts", env);
  assert.equal(pull.code, 0, pull.out);
  assert.match(pull.out, /imported\s+ST-001 ← #1/);
  const imported = read(dir, STORY_FILE);
  assert.match(imported, /^events: \[EVT-OrderPlaced\]$/m);
  assert.match(imported, /^labels: \[mvp\]$/m);
  assert.match(imported, /key: "\d+"/);
  assert.match(imported, /url: "https:/);
});

test("importing the same Jira issues twice leaves the story files byte for byte", () => {
  const issues = [{
    key: "SHOP-1",
    summary: "ST-001: Place an order",
    description: "## Story\nAs a customer, I want to place an order, so that I get the goods.",
    status: "Draft",
    labels: ["kataster", "kataster-context-bc-order", "mvp"],
    browse_url: "https://acme.atlassian.net/browse/SHOP-1",
  }];
  const dir = backlogRepo({ "issues.json": JSON.stringify(issues) }, ["--backlog", "jira", "--jira-project", "SHOP"]);
  const script = join(".claude", "skills", "backlog", "scripts", "jira-import.ts");
  const first = run(process.execPath, [script, "--from", "issues.json"], dir);
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /imported\s+ST-001 ← SHOP-1/);

  const formatted = read(dir, STORY_FILE).replace("labels: [mvp]", "labels:\n  - mvp").replace('"SHOP-1"', "'SHOP-1'");
  writeFileSync(join(dir, STORY_FILE), formatted, "utf8");
  const second = run(process.execPath, [script, "--from", "issues.json"], dir);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /unchanged 1 story$/m);
  assert.doesNotMatch(second.out, /updated/);
  assert.equal(read(dir, STORY_FILE), formatted);
});

test("a story moved to docs/stories/done/ stays in sync; one whose link was rewritten is named for the push", () => {
  const { dir, env } = githubRepo();
  const second = story.replace("ST-001", "ST-002").replace("Place an order", "Cancel an order");
  const write = (file, text) => writeFileSync(join(dir, file), text, "utf8");
  write("docs/stories/ST-002-cancel-an-order.md", `${second}\n## Notes\n[terms](../../CONTEXT.md)\n`);
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  for (const file of [STORY_FILE, "docs/stories/ST-002-cancel-an-order.md"]) write(file, read(dir, file).replace("status: draft", "status: superseded"));
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  const before = read(dir, STORY_FILE);

  const moved = run(process.execPath, [join(dir, ".claude/skills/user-stories/scripts/archive-stories.ts"), "--write"], dir, env);
  assert.equal(moved.code, 0, moved.out);
  assert.match(moved.out, /\/backlog push ST-002$/m);

  const status = runNode(dir, "backlog-status.ts", env);
  assert.match(status.out, /synced\s+ST-001 ↔ #1/);
  assert.match(status.out, /local\s+ST-002: local changes are not pushed/);
  assert.equal(runNode(dir, "backlog-push.ts", env).code, 0);
  assert.match(runNode(dir, "backlog-status.ts", env).out, /synced\s+ST-002 ↔ #2/);
  assert.equal(runNode(dir, "backlog-pull.ts", env).code, 0);
  assert.equal(read(dir, "docs/stories/done/ST-001-place-an-order.md"), before);
  assert.ok(!existsSync(join(dir, STORY_FILE)), "a pull does not bring the story back to the old folder");
});
