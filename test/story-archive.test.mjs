import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newAdoptRun } from "../.claude/lib/adopt-marathon.ts";
import { newRun } from "../.claude/lib/marathon.ts";
import { relink } from "../.claude/lib/story-links.ts";
import { isStoryPath, isStoryPathOf, storyIdOfPath, twinPath } from "../.claude/lib/story-path.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const cli = resolve(root, "bin", "kataster.mjs");

const write = (dir, path, content) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content, "utf8");
};
const read = (dir, path) => readFileSync(join(dir, path), "utf8");
const run = (dir, script, ...args) => {
  const r = spawnSync(process.execPath, [join(dir, ".claude", script), ...args], { cwd: dir, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const git = (dir, ...args) => {
  const r = spawnSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=T", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

const EVENTS = `version: 1
domain: demo
actors:
  - id: ACT-Customer
    name: Customer
bounded_contexts:
  - id: BC-Order
    name: Order
    purpose: Taking orders.
aggregates:
  - id: AGG-Order
    name: Order
    context: BC-Order
    status: target
commands:
  - id: CMD-PlaceOrder
    name: Place order
    actor: ACT-Customer
    aggregate: AGG-Order
    produces: [EVT-OrderPlaced]
events:
  - id: EVT-OrderPlaced
    name: Order placed
    context: BC-Order
    aggregate: AGG-Order
`;
const chore = (id, title, status, front = "") =>
  `---\nid: ${id}\ntitle: ${title}\ntype: chore\npriority: should\nstatus: ${status}\nrisk: low\n${front}---\n\n## Task\n${title}.\n\n## Acceptance Criteria\n\n- [${status === "done" ? "x" : " "}] It is tidy\n`;
const domain = (id, title, status) =>
  `---\nid: ${id}\ntitle: ${title}\ntype: domain\npriority: should\nstatus: ${status}\nrisk: low\ncontext: BC-Order\naggregate: AGG-Order\ncommand: CMD-PlaceOrder\nevents: [EVT-OrderPlaced]\n---\n\n## Story\nAs a customer, I want to place an order, so that I get the goods.\n\n## Acceptance Criteria\n\nScenario: Order is placed\n  Given a valid cart\n  When the order is placed\n  Then it is recorded\n\nScenario: Empty cart\n  Given an empty cart\n  When the order is placed\n  Then it is rejected\n`;

const DONE = "docs/stories/done/ST-001-place-an-order.md";
const FLAT = "docs/stories/ST-001-place-an-order.md";

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "kataster-archive-"));
  for (const [path, content] of Object.entries({ "package.json": "{}", "docs/domain/events.yaml": EVENTS, ...files })) write(dir, path, content);
  const init = spawnSync(process.execPath, [cli, "init", dir, "--yes", "--no-install"], { cwd: dir, encoding: "utf8" });
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);
  mkdirSync(join(dir, ".claude", "node_modules"), { recursive: true });
  cpSync(resolve(root, ".claude", "node_modules", "yaml"), join(dir, ".claude", "node_modules", "yaml"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

const LINT = "skills/user-stories/scripts/lint-story.ts";
const RENDER = "skills/user-stories/scripts/render-backlog.ts";
const STATUS = "skills/implement/scripts/story-status.ts";
const Q = "skills/domain-model/scripts/q.ts";

// --------------------------------------------------------------------------
// The readers: docs/stories/ and docs/stories/done/ are one backlog
// --------------------------------------------------------------------------
test("the path rule: both folders, nothing below or beside them", () => {
  assert.equal(storyIdOfPath("docs/stories/ST-012-x.md"), "ST-012");
  assert.equal(storyIdOfPath("docs/stories/done/st-012-x.md"), "ST-012");
  for (const path of ["docs/stories/done/README.md", "docs/stories/done/old/ST-001-x.md", "docs/stories/metrics/ST-001.json", "docs/stories/DONE.md", "docs/reviews/ST-001-code-review.md", "x/docs/stories/ST-001-x.md"]) {
    assert.equal(isStoryPath(path), false, path);
  }
  assert.ok(isStoryPathOf("docs/stories/done/ST-001.md", "ST-001"));
  assert.ok(!isStoryPathOf("docs/stories/done/ST-0011-x.md", "ST-001"));
  assert.equal(twinPath(FLAT), DONE);
  assert.equal(twinPath(DONE), FLAT);
});

test("an archived story still counts: as a dependency, for its scenarios, in `q`, for the next ID and in DONE.md", () => {
  const dir = repo({
    [DONE]: domain("ST-001", "Place an order", "done"),
    "docs/stories/done/ST-041-replaced.md": chore("ST-041", "Replaced", "superseded"),
    "docs/stories/ST-002-tidy.md": chore("ST-002", "Tidy up", "ready", "depends_on: [ST-001]\n"),
    "tests/order.test.mjs": 'test("ST-001: Order is placed", () => {});\n',
  });
  const lint = run(dir, LINT);
  assert.equal(lint.code, 0, lint.out);
  assert.doesNotMatch(lint.out, /docs\/stories\/done\//, "a finished story in the folder is no finding");
  assert.equal(run(dir, LINT, "ST-001").code, 0);

  const started = run(dir, STATUS, "ST-002", "in-progress", "--no-tracker");
  assert.equal(started.code, 0, started.out);

  const scenarios = run(dir, "skills/implement/scripts/check-scenarios.ts");
  assert.match(scenarios.out, /ST-001[\s\S]*Empty cart/, "its scenario without a test is still found");

  const shown = run(dir, Q, "ST-001");
  assert.equal(shown.code, 0, shown.out);
  assert.match(shown.out, /docs\/stories\/done\/ST-001-place-an-order\.md/);

  const next = spawnSync(process.execPath, ["--input-type=module", "-e", 'const b = await import("./.claude/lib/backlog.ts"); console.log(b.nextStoryId());'], { cwd: dir, encoding: "utf8" });
  assert.equal(next.stdout.trim(), "ST-042", next.stderr);

  assert.equal(run(dir, RENDER).code, 0);
  assert.match(read(dir, "docs/stories/DONE.md"), /\| \[ST-001\]\(done\/ST-001-place-an-order\.md\) \|/);
  assert.match(read(dir, "docs/stories/BACKLOG.md"), /\| \[ST-002\]\(ST-002-tidy\.md\) \|/);
  assert.match(read(dir, "docs/stories/BACKLOG.md"), /Done: 1 · Superseded: 1/);
});

test("the status decides, not the folder: an open story in done/ is a warning that names the script, an ID in both folders an error", () => {
  const dir = repo({ "docs/stories/done/ST-003-open.md": chore("ST-003", "Open one", "ready"), "docs/stories/ST-004-finished.md": chore("ST-004", "Finished", "done") });
  const lint = run(dir, LINT);
  assert.equal(lint.code, 0, lint.out);
  assert.match(lint.out, /docs\/stories\/done\/ST-003-open\.md: .*'ready'.*archive-stories\.ts --write/);
  assert.doesNotMatch(lint.out, /ST-004/, "a finished story that was not moved is normal");

  write(dir, "docs/stories/ST-003-open.md", chore("ST-003", "Open one", "ready"));
  const twice = run(dir, LINT);
  assert.equal(twice.code, 1);
  assert.match(twice.out, /ID 'ST-003' is used more than once/);
});

test("`done` stays final for a story that was moved and not committed, in both directions", () => {
  for (const [from, to] of [[FLAT, DONE], [DONE, FLAT]]) {
    const dir = repo({ [from]: chore("ST-001", "Place an order", "done") });
    mkdirSync(dirname(join(dir, to)), { recursive: true });
    renameSync(join(dir, from), join(dir, to));
    write(dir, to, read(dir, to).replace("status: done", "status: review"));
    const hook = spawnSync(process.execPath, [join(dir, ".claude/hooks/validate-docs.ts")], {
      cwd: dir, encoding: "utf8", input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: join(dir, to) }, cwd: dir }),
    });
    assert.equal(hook.status, 2, `${to}: ${hook.stdout}${hook.stderr}`);
    assert.match(hook.stderr, /a done story is never reopened/);
  }
});

test("without the folder nothing is different, and nothing creates it", () => {
  const dir = repo({ [FLAT]: chore("ST-001", "Place an order", "done") });
  assert.equal(run(dir, LINT).code, 0);
  assert.equal(run(dir, RENDER).code, 0);
  assert.match(read(dir, "docs/stories/DONE.md"), /\[ST-001\]\(ST-001-place-an-order\.md\)/);
  assert.ok(!existsSync(join(dir, "docs/stories/done")));
});

// --------------------------------------------------------------------------
// archive-stories.ts
// --------------------------------------------------------------------------
const ARCHIVE = "skills/user-stories/scripts/archive-stories.ts";
const linked = (text, links) => `${text}\n## Notes\n\n${links}\n`;

function backlog() {
  return repo({
    [FLAT]: linked(chore("ST-001", "Place an order", "done"), "See [ADR](../adr/0001-x.md#why), [next](ST-002-replaced.md), [open](./ST-003-open.md) and [gone](../adr/0009-gone.md)."),
    "docs/stories/ST-002-replaced.md": chore("ST-002", "Replaced", "superseded"),
    "docs/stories/ST-003-open.md": linked(chore("ST-003", "Open one", "ready", "depends_on: [ST-001]\n"), "After [the first](ST-001-place-an-order.md)."),
    "docs/stories/done/ST-004-reopened.md": linked(chore("ST-004", "Reopened", "review"), "[ADR](../../adr/0001-x.md) and [the first](../ST-001-place-an-order.md)"),
    "docs/adr/0001-x.md": "# X\n\nFrom [ST-001](../stories/ST-001-place-an-order.md), `[code](../stories/ST-001-place-an-order.md)`.\n\n[ref]: ../stories/ST-002-replaced.md \"title\"\n",
    "docs/notes.md": "Nothing to do with it: [broken](nowhere.md), [web](https://example.test/a.md).\n",
    "NOTES.md": "[first](docs/stories/ST-001-place-an-order.md)\n",
  });
}

test("archive-stories: without --write it lists and changes nothing; an unknown option is refused", () => {
  const dir = backlog();
  const r = run(dir, ARCHIVE);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /MOVE {2}docs\/stories\/ST-001-place-an-order\.md → docs\/stories\/done\/ST-001-place-an-order\.md/);
  assert.match(r.out, /3 stories, .* nothing written, --write does it/);
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(run(dir, ARCHIVE, "--wirte").code, 2);
});

test("archive-stories --write: both directions, links in and out, the backlog rendered, one commit that git follows", () => {
  const dir = backlog();
  const r = run(dir, ARCHIVE, "--write");
  assert.equal(r.code, 0, r.out);
  assert.ok(!existsSync(join(dir, FLAT)) && existsSync(join(dir, "docs/stories/done/ST-002-replaced.md")) && existsSync(join(dir, "docs/stories/ST-003-open.md")));
  assert.match(read(dir, DONE), /\[ADR\]\(\.\.\/\.\.\/adr\/0001-x\.md#why\), \[next\]\(ST-002-replaced\.md\), \[open\]\(\.\.\/ST-003-open\.md\) and \[gone\]\(\.\.\/adr\/0009-gone\.md\)/);
  assert.match(read(dir, "docs/stories/ST-003-open.md"), /\[the first\]\(done\/ST-001-place-an-order\.md\)/);
  assert.match(read(dir, "docs/stories/ST-004-reopened.md"), /\[ADR\]\(\.\.\/adr\/0001-x\.md\) and \[the first\]\(done\/ST-001-place-an-order\.md\)/);
  assert.equal(
    read(dir, "docs/adr/0001-x.md"),
    "# X\n\nFrom [ST-001](../stories/done/ST-001-place-an-order.md), `[code](../stories/ST-001-place-an-order.md)`.\n\n[ref]: ../stories/done/ST-002-replaced.md \"title\"\n",
  );
  assert.match(r.out, /lead nowhere, left alone:\n {2}docs\/stories\/ST-001-place-an-order\.md: \.\.\/adr\/0009-gone\.md\n/);
  assert.doesNotMatch(r.out, /nowhere\.md|ST-00\d-.*example\.test/, "a broken link of a file that stays is not this script's business");
  assert.match(r.out, /outside a link, left alone: docs\/adr\/0001-x\.md/);
  assert.match(read(dir, "docs/stories/DONE.md"), /\(done\/ST-002-replaced\.md\)/);
  assert.equal(read(dir, "NOTES.md"), "[first](docs/stories/ST-001-place-an-order.md)\n");
  assert.equal(run(dir, LINT).code, 0);

  assert.equal(git(dir, "log", "--format=%s"), "base", "the script commits nothing");
  const again = run(dir, ARCHIVE, "--write");
  assert.equal(again.code, 0);
  assert.match(again.out, /Nothing to move/);

  const add = /^ {2}(git add .*)$/m.exec(r.out)[1];
  const added = spawnSync("sh", ["-c", add], { cwd: dir, encoding: "utf8" });
  assert.equal(added.status, 0, added.stderr);
  git(dir, "commit", "-q", "-m", "archive");
  assert.equal(git(dir, "status", "--porcelain"), "", "the printed command takes everything the script changed");
  assert.equal(git(dir, "log", "--follow", "--format=%s", "--", DONE), "archive\nbase");
});

const MARATHON = newRun({ run: "m1", branch: "marathon/m1", base: "main", now: "2026-12-30T10:00:00.000Z" });

test("archive-stories refuses: uncommitted story changes, a file in the way, an open run, a step of the orchestrator", () => {
  const dir = repo({ [FLAT]: chore("ST-001", "Place an order", "done"), "docs/stories/ST-003-open.md": chore("ST-003", "Open one", "ready") });
  const refused = (pattern, env = {}) => {
    const r = spawnSync(process.execPath, [join(dir, ".claude", ARCHIVE), "--write"], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });
    assert.equal(r.status, 1, `${pattern}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, pattern);
    assert.ok(existsSync(join(dir, FLAT)), "nothing moved");
  };
  refused(/step of `kataster staffellauf`/, { KATASTER_ORCHESTRATED: "1" });

  write(dir, "docs/stories/ST-003-open.md", `${read(dir, "docs/stories/ST-003-open.md")}\nMore.\n`);
  refused(/uncommitted story changes: docs\/stories\/ST-003-open\.md/);
  assert.match(run(dir, ARCHIVE).out, /--write would refuse now:\n {2}- uncommitted/);
  git(dir, "checkout", "-q", "--", "docs/stories");

  write(dir, DONE, "no frontmatter\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "in the way");
  refused(/there is a file already: docs\/stories\/done\/ST-001/);
  git(dir, "rm", "-q", DONE);
  git(dir, "commit", "-q", "-m", "gone");

  write(dir, ".claude/state/orchestrator/2026-12-30/run.json", JSON.stringify({ run: "2026-12-30", status: "running" }));
  refused(/run 2026-12-30 of `kataster staffellauf` is running/);
  write(dir, ".claude/state/orchestrator/2026-12-30/run.json", JSON.stringify({ run: "2026-12-30", status: "finished" }));

  const adopt = newAdoptRun({ run: "a1", branch: "adopt/a1", base: "main", now: "2026-12-30T10:00:00.000Z" });
  write(dir, ".claude/state/adopt-marathon.json", JSON.stringify(adopt));
  refused(/the adopt run a1 is running/);
  write(dir, ".claude/state/adopt-marathon.json", JSON.stringify({ ...adopt, status: "finished", stop: { reason: "done", at: "2026-12-30T11:00:00.000Z", pr: null } }));

  write(dir, ".claude/state/marathon.json", "{ broken");
  refused(/marathon\.json is not valid JSON/);
  write(dir, ".claude/state/marathon.json", JSON.stringify(MARATHON));
  refused(/the marathon m1 is running/);
  write(dir, ".claude/state/marathon.json", JSON.stringify({ ...MARATHON, status: "finished", stop: { reason: "done", at: "2026-12-30T11:00:00.000Z", pr: null } }));
  const free = run(dir, ARCHIVE, "--write");
  assert.equal(free.code, 0, free.out);
});

test("relink: fences, encoded names, angle brackets, root links and folders", () => {
  const from = "docs/stories/ST-001-a.md";
  const to = "docs/stories/done/ST-001-a.md";
  const at = (text, over = {}) => relink(text, { from, to, moves: new Map([[from, to]]), exists: () => true, ...over });
  assert.equal(at("[a](<../my notes/a b.md>) ![i](../img/a%20(1).png \"t\")").text, "[a](<../../my notes/a b.md>) ![i](../../img/a%20(1).png \"t\")");
  assert.equal(at("[d](../adr/) [s](#here) [m](mailto:a@example.test) [self](ST-001-a.md) [r](/docs/x.md)").text, "[d](../../adr/) [s](#here) [m](mailto:a@example.test) [self](ST-001-a.md) [r](/docs/x.md)");
  assert.equal(at("```md\n[a](../b.md)\n```\r\n[a](../b.md)\r\n").text, "```md\n[a](../b.md)\n```\r\n[a](../../b.md)\r\n");
  assert.equal(at("[^1]: a footnote\n- [ ] a box").unresolved.length, 0);
  assert.deepEqual(at("[a](../../../out.md)").unresolved, ["../../../out.md"]);
  assert.equal(at("[r](/docs/stories/ST-001-a.md)", { from: "docs/x.md", to: "docs/x.md" }).text, "[r](/docs/stories/done/ST-001-a.md)");
});
